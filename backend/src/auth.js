'use strict';
// AUTHENTIFICATION : mots de passe, sessions (cookie httpOnly), codes de réinitialisation
const crypto = require('crypto');
const { promisify } = require('util');
const {
  FICHIERS, COOKIE_SESSION, COOKIE_SECURE, SESSION_TTL_MS
} = require('./config');
const { creerMagasinObjet } = require('./stockage');

const scrypt = promisify(crypto.scrypt);
const sha256 = valeur => crypto.createHash('sha256').update(valeur).digest('hex');

// ============================================================================
// MOTS DE PASSE — scrypt asynchrone (ne bloque pas la boucle d'événements)
// ============================================================================
const HASH_VERSION = 'scrypt2';

async function hashPassword(plaintext) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = (await scrypt(plaintext, salt, 64)).toString('hex');
  return `${HASH_VERSION}$${salt}$${hash}`;
}

function egalSecurise(aHex, bHex) {
  const a = Buffer.from(aHex, 'hex');
  const b = Buffer.from(bHex, 'hex');
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

/** Formats acceptés : scrypt2$salt$hash, scrypt$salt$hash (ancien) et SHA-256 hexadécimal (très ancien). */
async function verifyPassword(plaintext, stored) {
  if (!stored || !plaintext) return false;
  try {
    if (stored.startsWith('scrypt2$') || stored.startsWith('scrypt$')) {
      const parts = stored.split('$');
      if (parts.length !== 3) return false;
      const hash = (await scrypt(plaintext, parts[1], 64)).toString('hex');
      return egalSecurise(hash, parts[2]);
    }
    if (/^[0-9a-f]{64}$/i.test(stored)) {
      return egalSecurise(sha256(plaintext), stored.toLowerCase());
    }
  } catch { /* hash mal formé */ }
  return false;
}
const needsMigration = stored => Boolean(stored) && !stored.startsWith('scrypt2$');

/** Dépense le même temps CPU qu'une vraie vérification (évite de deviner si un e-mail existe). */
async function fausseVerification(plaintext) {
  try { await scrypt(String(plaintext), 'linkpulse-dummy-salt', 64); } catch { /* ignore */ }
}

// ============================================================================
// SESSIONS — jetons aléatoires, stockés hachés (SHA-256) et persistés sur disque
// ============================================================================
const sessions = creerMagasinObjet(FICHIERS.sessions);

function purgerSessionsExpirees() {
  const toutes = sessions.lire();
  let change = false;
  for (const [h, s] of Object.entries(toutes)) {
    if (Date.now() - s.createdAt > SESSION_TTL_MS) { delete toutes[h]; change = true; }
  }
  if (change) sessions.sauver();
}

function createSession(userId, email) {
  const jeton = crypto.randomBytes(32).toString('hex');
  sessions.lire()[sha256(jeton)] = { userId, email, createdAt: Date.now() };
  sessions.sauver();
  return jeton;
}

function getSession(jeton) {
  if (!jeton) return null;
  const toutes = sessions.lire();
  const h = sha256(jeton);
  const s = toutes[h];
  if (!s) return null;
  if (Date.now() - s.createdAt > SESSION_TTL_MS) {
    delete toutes[h];
    sessions.sauver();
    return null;
  }
  return s;
}

function deleteSession(jeton) {
  const toutes = sessions.lire();
  const h = sha256(jeton);
  if (toutes[h]) { delete toutes[h]; sessions.sauver(); }
}

function supprimerSessionsUtilisateur(userId) {
  const toutes = sessions.lire();
  let change = false;
  for (const [h, s] of Object.entries(toutes)) {
    if (s.userId === userId) { delete toutes[h]; change = true; }
  }
  if (change) sessions.sauver();
}

// ---- Cookie de session ------------------------------------------------------
function lireCookie(req, nom) {
  for (const morceau of String(req.headers.cookie || '').split(';')) {
    const i = morceau.indexOf('=');
    if (i > 0 && morceau.slice(0, i).trim() === nom) return decodeURIComponent(morceau.slice(i + 1).trim());
  }
  return null;
}

const optionsCookie = () => ({
  httpOnly: true,       // illisible depuis JavaScript (protège contre le vol par XSS)
  sameSite: 'strict',   // jamais envoyé par un autre site (protège contre le CSRF)
  secure: COOKIE_SECURE,
  path: '/api',
  maxAge: SESSION_TTL_MS
});

function ouvrirSession(res, client) {
  const jeton = createSession(client.id, client.email);
  res.cookie(COOKIE_SESSION, jeton, optionsCookie());
}

function fermerSession(req, res) {
  const { jeton } = extraireJeton(req);
  if (jeton) deleteSession(jeton);
  const { maxAge, ...options } = optionsCookie();
  res.clearCookie(COOKIE_SESSION, options);
}

/** Cookie (navigateur) ou en-tête Bearer (scripts, outils d'API). */
function extraireJeton(req) {
  const entete = req.headers.authorization || '';
  if (entete.startsWith('Bearer ')) return { jeton: entete.slice(7), viaCookie: false };
  return { jeton: lireCookie(req, COOKIE_SESSION), viaCookie: true };
}

const METHODES_SURES = new Set(['GET', 'HEAD', 'OPTIONS']);

function requireAuth(req, res, next) {
  const { jeton, viaCookie } = extraireJeton(req);
  const session = getSession(jeton);
  if (!session) {
    return res.status(401).json({ succes: false, message: 'Non authentifié. Veuillez vous connecter.' });
  }
  // Défense en profondeur contre le CSRF : une requête qui modifie des données avec le
  // cookie doit porter un en-tête qu'un formulaire d'un autre site ne peut pas ajouter.
  if (viaCookie && !METHODES_SURES.has(req.method) && !req.headers['x-requested-with']) {
    return res.status(403).json({ succes: false, message: 'Requête refusée (en-tête X-Requested-With manquant).' });
  }
  req.session = session;
  next();
}

// ============================================================================
// CODES DE RÉINITIALISATION — persistés (un redémarrage ne les annule plus)
// { [email]: { codeHash, expireAt, attempts, sentAt } }
// ============================================================================
const resets = creerMagasinObjet(FICHIERS.resets);

const codesReset = {
  lire: email => resets.lire()[email] || null,
  enregistrer(email, valeur) { resets.lire()[email] = valeur; resets.sauver(); },
  supprimer(email) {
    const tous = resets.lire();
    if (tous[email]) { delete tous[email]; resets.sauver(); }
  },
  purger() {
    const tous = resets.lire();
    let change = false;
    for (const [email, d] of Object.entries(tous)) {
      if (Date.now() > d.expireAt) { delete tous[email]; change = true; }
    }
    if (change) resets.sauver();
  }
};

module.exports = {
  sha256,
  hashPassword,
  verifyPassword,
  needsMigration,
  fausseVerification,
  egalSecurise,
  purgerSessionsExpirees,
  supprimerSessionsUtilisateur,
  ouvrirSession,
  fermerSession,
  requireAuth,
  codesReset
};
