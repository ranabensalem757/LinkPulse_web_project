'use strict';
// PERSISTANCE — cache mémoire + écriture atomique (.tmp puis rename).
// Le cache est l'unique source de vérité : le disque n'est jamais relu pendant
// l'exécution, donc pas de « lecture → await → écriture » qui écraserait les
// modifications faites entre-temps.
const fs = require('fs');
const path = require('path');
const { FICHIERS } = require('./config');
const { enregistrerStat } = require('./stats');

function ecrireAtomique(fichier, contenu) {
  const tmp = `${fichier}.tmp`;
  fs.writeFileSync(tmp, contenu);
  fs.renameSync(tmp, fichier);
}

function lireJson(fichier, parDefaut) {
  if (!fs.existsSync(fichier)) return parDefaut();
  try {
    return JSON.parse(fs.readFileSync(fichier, 'utf-8'));
  } catch {
    // Fichier corrompu : on le met de côté au lieu de l'écraser silencieusement.
    const copie = `${fichier}.corrompu-${Date.now()}`;
    try { fs.renameSync(fichier, copie); } catch { /* ignore */ }
    console.error(`⚠️  ${path.basename(fichier)} illisible, sauvegardé dans ${path.basename(copie)}.`);
    return parDefaut();
  }
}

// Écritures regroupées (300 ms) pour les fichiers modifiés souvent
const ecrituresEnAttente = new Map(); // fichier -> { timer, getter }
function planifierEcriture(fichier, getter) {
  if (ecrituresEnAttente.has(fichier)) return;
  const timer = setTimeout(() => {
    ecrituresEnAttente.delete(fichier);
    ecrireAtomique(fichier, JSON.stringify(getter(), null, 2));
  }, 300);
  timer.unref();
  ecrituresEnAttente.set(fichier, { timer, getter });
}
function viderEcritures() {
  for (const [fichier, { timer, getter }] of ecrituresEnAttente) {
    clearTimeout(timer);
    ecrireAtomique(fichier, JSON.stringify(getter(), null, 2));
  }
  ecrituresEnAttente.clear();
}

/** Petit magasin clé → objet, persistant (sessions, codes de réinitialisation). */
function creerMagasinObjet(fichier, { indente = false } = {}) {
  let cache = null;
  const lire = () => {
    if (!cache) {
      const brut = lireJson(fichier, () => ({}));
      cache = brut && typeof brut === 'object' && !Array.isArray(brut) ? brut : {};
    }
    return cache;
  };
  const sauver = () => ecrireAtomique(fichier, JSON.stringify(lire(), null, indente ? 2 : 0));
  return { lire, sauver };
}

// ---- Clients ---------------------------------------------------------------
let clientsCache = null;
function lireClients() {
  if (!clientsCache) {
    const brut = lireJson(FICHIERS.clients, () => []);
    clientsCache = Array.isArray(brut) ? brut : [];
  }
  return clientsCache;
}
function sauverClients() {
  ecrireAtomique(FICHIERS.clients, JSON.stringify(lireClients(), null, 2));
}
const trouverClientParEmail = email => lireClients().find(c => String(c.email).toLowerCase() === email);
const trouverClientParId = id => lireClients().find(c => c.id === id);

// ---- Données de supervision ------------------------------------------------
let donneesCache = null;
const donneesVides = () => ({ sites: [], checks: {}, incidents: [], events: [], diagnostics: {}, hourly: {} });

function lireDonnees() {
  if (donneesCache) return donneesCache;
  let brut = lireJson(FICHIERS.donnees, donneesVides);
  if (!brut || Array.isArray(brut) || typeof brut !== 'object') brut = donneesVides();
  for (const [cle, valeur] of Object.entries(donneesVides())) {
    if (!brut[cle]) brut[cle] = valeur;
  }
  // Migration : reconstruit les agrégats horaires à partir des anciens contrôles bruts.
  for (const site of brut.sites) {
    if (!brut.hourly[site.id] && (brut.checks[site.id] || []).length) {
      for (const c of brut.checks[site.id]) enregistrerStat(brut, site.id, c);
    }
  }
  donneesCache = brut;
  return donneesCache;
}
function sauverDonnees() {
  planifierEcriture(FICHIERS.donnees, () => donneesCache);
}

module.exports = {
  ecrireAtomique,
  viderEcritures,
  creerMagasinObjet,
  lireClients,
  sauverClients,
  trouverClientParEmail,
  trouverClientParId,
  lireDonnees,
  sauverDonnees
};
