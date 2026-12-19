'use strict';
// Routes d'authentification : /api/inscription, /connexion, /logout, /me, réinitialisation
const crypto = require('crypto');
const express = require('express');
const {
  MIN_PASSWORD, MAX_PASSWORD, RESET_CODE_TTL_MS, RESET_CODE_MAX_ATTEMPTS, RESET_CODE_COOLDOWN_MS, EST_TEST
} = require('../config');
const { transaction } = require('../db');
const {
  trouverClientParEmail, trouverClientParId, ajouterClient, changerMotDePasse, supprimerSessionsUtilisateur, codesReset
} = require('../stockage');
const {
  sha256, hashPassword, verifyPassword, needsMigration, fausseVerification, egalSecurise,
  ouvrirSession, fermerSession, requireAuth
} = require('../auth');
const { envoyerCodeReset } = require('../mail');
const { erreur, asyncRoute, limiteAuth, limiteReset } = require('../http');

const router = express.Router();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const normaliserEmail = e => (typeof e === 'string' ? e.trim().toLowerCase() : '');
const emailValide = e => e.length > 0 && e.length <= 254 && EMAIL_RE.test(e);
const profil = c => ({ id: c.id, email: c.email, name: c.name });

function verifierLongueur(res, motDePasse, libelle = 'Le mot de passe') {
  if (motDePasse.length < MIN_PASSWORD) { erreur(res, 400, `${libelle} doit contenir au moins ${MIN_PASSWORD} caractères.`); return false; }
  if (motDePasse.length > MAX_PASSWORD) { erreur(res, 400, `${libelle} ne doit pas dépasser ${MAX_PASSWORD} caractères.`); return false; }
  return true;
}

router.post('/inscription', limiteAuth, asyncRoute('inscription', async (req, res) => {
  const { password } = req.body ?? {};
  const email = normaliserEmail(req.body?.email);
  if (!email || typeof password !== 'string' || !password) return erreur(res, 400, 'Email et mot de passe obligatoires.');
  if (!emailValide(email)) return erreur(res, 400, 'Adresse e-mail invalide.');
  if (!verifierLongueur(res, password)) return;
  const dejaPris = 'Cet email possède déjà un compte.';
  if (trouverClientParEmail(email)) return erreur(res, 409, dejaPris);

  const nouveauClient = {
    id: crypto.randomUUID(),
    email,
    name: email.split('@')[0],
    provider: 'LinkPulse',
    password: await hashPassword(password),
    dateInscription: new Date().toISOString()
  };
  // Le hachage prend du temps : une inscription simultanée a pu prendre cet e-mail entre-temps.
  if (!ajouterClient(nouveauClient)) return erreur(res, 409, dejaPris);

  ouvrirSession(res, nouveauClient);
  res.status(201).json({ succes: true, client: profil(nouveauClient) });
}));

router.post('/connexion', limiteAuth, asyncRoute('connexion', async (req, res) => {
  const { password } = req.body ?? {};
  const email = normaliserEmail(req.body?.email);
  if (!email || typeof password !== 'string' || !password || password.length > MAX_PASSWORD) {
    return erreur(res, 400, 'Champs manquants.');
  }

  const client = trouverClientParEmail(email);
  // Même message et même durée de calcul que le compte existe ou non.
  if (!client || !client.password) {
    await fausseVerification(password);
    return erreur(res, 401, 'E-mail ou mot de passe incorrect.');
  }
  if (!(await verifyPassword(password, client.password))) {
    return erreur(res, 401, 'E-mail ou mot de passe incorrect.');
  }

  if (needsMigration(client.password)) {
    changerMotDePasse(client.id, await hashPassword(password));
  }

  ouvrirSession(res, client);
  res.json({ succes: true, client: profil(client) });
}));

// L'ancienne route /api/oauth créait une session pour n'importe quel e-mail, SANS preuve
// d'identité. Désactivée tant qu'un vrai flux OAuth 2.0 n'est pas implémenté.
router.post('/oauth', (req, res) => erreur(res, 501, 'Connexion SSO non disponible pour le moment.'));

router.post('/logout', (req, res) => {
  fermerSession(req, res);
  res.json({ succes: true });
});

router.post('/send-reset-code', limiteReset, asyncRoute('send-reset-code', async (req, res) => {
  const email = normaliserEmail(req.body?.email);
  if (!email) return erreur(res, 400, 'Veuillez saisir votre adresse e-mail.');
  if (!emailValide(email)) return erreur(res, 400, 'Adresse e-mail invalide.');

  // Réponse identique que le compte existe ou non (pas d'énumération des comptes).
  const reponse = { succes: true, message: `Si un compte existe pour ${email}, un code à 6 chiffres vient d'être envoyé (valable 10 minutes).` };

  const client = trouverClientParEmail(email);
  const existant = codesReset.lire(email);
  const enAttente = existant && Date.now() - existant.sentAt < RESET_CODE_COOLDOWN_MS;

  if (client && !enAttente) {
    const code = String(crypto.randomInt(100000, 1000000));
    codesReset.enregistrer(email, { codeHash: sha256(code), expireAt: Date.now() + RESET_CODE_TTL_MS, attempts: 0, sentAt: Date.now() });
    const envoi = envoyerCodeReset(client, code).catch(e => console.error('send-reset-code (e-mail):', e));
    if (EST_TEST) await envoi;
  }
  res.json(reponse);
}));

router.post('/verify-reset-code', limiteReset, asyncRoute('verify-reset-code', async (req, res) => {
  const email = normaliserEmail(req.body?.email);
  const { code, newPassword } = req.body ?? {};
  if (!email || typeof code !== 'string' || typeof newPassword !== 'string' || !code || !newPassword) {
    return erreur(res, 400, 'Tous les champs sont obligatoires.');
  }
  if (!verifierLongueur(res, newPassword, 'Le nouveau mot de passe')) return;

  const invalide = 'Code invalide ou expiré. Veuillez en demander un nouveau.';
  const demande = codesReset.lire(email);
  if (!demande) return erreur(res, 400, invalide);
  if (Date.now() > demande.expireAt) {
    codesReset.supprimer(email);
    return erreur(res, 400, invalide);
  }
  if (demande.attempts >= RESET_CODE_MAX_ATTEMPTS) {
    codesReset.supprimer(email);
    return erreur(res, 429, 'Trop de tentatives. Veuillez demander un nouveau code.');
  }

  if (!egalSecurise(sha256(code.trim()), demande.codeHash)) {
    codesReset.enregistrer(email, { ...demande, attempts: demande.attempts + 1 });
    const restant = RESET_CODE_MAX_ATTEMPTS - demande.attempts - 1;
    return erreur(res, 400, `Code invalide. ${restant} tentative(s) restante(s).`);
  }

  const client = trouverClientParEmail(email);
  codesReset.supprimer(email);
  if (!client) return erreur(res, 400, invalide);

  const hash = await hashPassword(newPassword);
  transaction(() => {
    changerMotDePasse(client.id, hash);
    supprimerSessionsUtilisateur(client.id); // un mot de passe réinitialisé déconnecte tous les appareils
  });

  res.json({ succes: true, message: 'Mot de passe modifié ! Vous pouvez maintenant vous connecter.' });
}));

router.get('/me', requireAuth, (req, res) => {
  const client = trouverClientParId(req.session.userId);
  if (!client) return erreur(res, 404, 'Utilisateur introuvable.');
  res.json({ succes: true, client: profil(client) });
});

module.exports = router;
