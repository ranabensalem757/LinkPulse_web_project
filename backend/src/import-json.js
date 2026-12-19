'use strict';
// REPRISE DES ANCIENS FICHIERS JSON — exécutée au démarrage, une seule fois.
// Tout est copié dans une seule transaction : si quelque chose échoue, la base reste vide,
// les fichiers restent intacts et le serveur ne démarre pas (aucune donnée perdue en silence).
const fs = require('fs');
const path = require('path');
const { ANCIENS_FICHIERS, INTERVALLE_DEFAUT_S } = require('./config');
const { executer, transaction } = require('./db');
const stockage = require('./stockage');
const { enregistrerStat } = require('./stats');

function lireAncien(fichier, parDefaut) {
  if (!fs.existsSync(fichier)) return parDefaut;
  let contenu;
  try {
    contenu = JSON.parse(fs.readFileSync(fichier, 'utf-8'));
  } catch (e) {
    throw new Error(`${path.basename(fichier)} est illisible (${e.message}). Rien n'a été importé : réparez ou déplacez ce fichier, puis relancez.`);
  }
  const bonType = contenu && typeof contenu === 'object' && Array.isArray(contenu) === Array.isArray(parDefaut);
  return bonType ? contenu : parDefaut;
}

// Les anciennes listes vont du plus récent au plus ancien ; la base numérote dans l'ordre d'arrivée.
const duPlusAncien = liste => [...(liste || [])].reverse();

function copierTout({ clients, donnees, sessions, resets }) {
  const bilan = { comptes: 0, sites: 0, controles: 0, incidents: 0, evenements: 0, ignores: 0 };
  const comptes = new Set(), emails = new Set(), sites = new Set();

  for (const c of clients) {
    const email = String(c?.email ?? '').trim().toLowerCase();
    // En cas de doublon, l'ancienne version ne connectait que le premier compte : on garde celui-là.
    if (!c?.id || !email || comptes.has(c.id) || !stockage.ajouterClient({ ...c, email, name: c.name || email.split('@')[0] })) {
      bilan.ignores++;
      continue;
    }
    comptes.add(c.id); emails.add(email); bilan.comptes++;
  }

  for (const [jetonHache, s] of Object.entries(sessions)) {
    if (comptes.has(s.userId)) stockage.ajouterSession(jetonHache, s.userId, s.createdAt);
  }
  for (const [email, d] of Object.entries(resets)) {
    if (emails.has(email)) stockage.codesReset.enregistrer(email, d);
  }

  for (const s of duPlusAncien(donnees.sites)) {
    if (!comptes.has(s.userId)) { bilan.ignores++; continue; }
    stockage.ajouterSite({
      ...s,
      status: s.status || 'unknown',
      checkIntervalSeconds: s.checkIntervalSeconds || INTERVALLE_DEFAUT_S,
      consecutiveFailures: s.consecutiveFailures || 0,
      isEnabled: Boolean(s.isEnabled)
    });
    sites.add(s.id); bilan.sites++;

    const controles = duPlusAncien(donnees.checks?.[s.id]);
    for (const c of controles) {
      stockage.ajouterCheck({ ...c, siteId: s.id, success: Boolean(c.success) });
      bilan.controles++;
    }
    const heures = donnees.hourly?.[s.id];
    if (heures) {
      for (const [heure, b] of Object.entries(heures)) {
        executer('INSERT INTO hourly_stats (site_id, hour, total, ok, latency_sum, latency_count) VALUES (?, ?, ?, ?, ?, ?)',
          s.id, heure, b.t, b.ok, b.ms, b.n);
      }
    } else {
      // Fichier très ancien, sans agrégats : on les recalcule à partir des contrôles.
      for (const c of controles) enregistrerStat(s.id, c);
    }
    const diag = donnees.diagnostics?.[s.id];
    if (diag) stockage.enregistrerDiagnostic({ ...diag, siteId: s.id, userId: s.userId });
  }

  for (const i of duPlusAncien(donnees.incidents)) {
    if (!sites.has(i.siteId) || !comptes.has(i.userId)) { bilan.ignores++; continue; }
    stockage.ajouterIncident(i);
    for (const preuve of i.evidence || []) stockage.ajouterPreuve(i.id, preuve);
    bilan.incidents++;
  }
  for (const e of duPlusAncien(donnees.events)) {
    if (!comptes.has(e.userId)) { bilan.ignores++; continue; }
    stockage.ajouterEvenement(e);
    bilan.evenements++;
  }
  return bilan;
}

/** Renvoie le bilan de l'import, ou null s'il n'y avait rien à importer. */
function importerAnciensFichiers() {
  const presents = Object.values(ANCIENS_FICHIERS).filter(f => fs.existsSync(f));
  if (!presents.length) return null;
  if (stockage.compterClients() > 0) {
    console.warn(`⚠️  Anciens fichiers JSON ignorés (la base contient déjà des comptes) : ${presents.map(f => path.basename(f)).join(', ')}.`);
    return null;
  }

  const anciens = {
    clients: lireAncien(ANCIENS_FICHIERS.clients, []),
    donnees: lireAncien(ANCIENS_FICHIERS.donnees, {}),
    sessions: lireAncien(ANCIENS_FICHIERS.sessions, {}),
    resets: lireAncien(ANCIENS_FICHIERS.resets, {})
  };
  const bilan = transaction(() => copierTout(anciens));

  // Les originaux sont gardés, renommés (ignorés par Git).
  const suffixe = `.backup-${Date.now()}`;
  for (const f of presents) {
    try { fs.renameSync(f, f + suffixe); }
    catch (e) { console.warn(`⚠️  ${path.basename(f)} importé mais non renommé : ${e.message}`); }
  }
  console.log(`📦 Import JSON → SQLite : ${bilan.comptes} compte(s), ${bilan.sites} site(s), ${bilan.controles} contrôle(s), ${bilan.incidents} incident(s), ${bilan.evenements} événement(s). Originaux gardés en *${suffixe}.`);
  if (bilan.ignores) console.warn(`⚠️  ${bilan.ignores} élément(s) ignoré(s) : propriétaire ou site introuvable, ou e-mail en double (toujours présents dans les fichiers *${suffixe}).`);
  return bilan;
}

module.exports = { importerAnciensFichiers };
