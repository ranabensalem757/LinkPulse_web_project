'use strict';
// PERSISTANCE — seul module (avec stats.js pour les mesures) qui lit et écrit les tables.
// Chaque fonction renvoie une COPIE des données : modifier un objet ne change rien en base
// tant que la fonction d'écriture correspondante (majSite, majIncident…) n'est pas appelée.
const { MAX_CHECKS_BRUTS_PAR_SITE, MAX_EVENTS_PAR_UTILISATEUR } = require('./config');
const { executer, lireUn, lireTous } = require('./db');

/** Correspondance propriété JavaScript ↔ colonne SQL, et requêtes qui en découlent. */
function decrireTable(nom, colonnes, booleens = []) {
  const props = Object.keys(colonnes);
  const valeurs = (objet, cles) => cles.map(p => objet[p]);
  const insertion = `INTO ${nom} (${Object.values(colonnes).join(', ')}) VALUES (${props.map(() => '?').join(', ')})`;
  return {
    select: `SELECT ${props.map(p => `${colonnes[p]} AS ${p}`).join(', ')} FROM ${nom}`,
    inserer: objet => executer(`INSERT ${insertion}`, ...valeurs(objet, props)),
    remplacer: objet => executer(`INSERT OR REPLACE ${insertion}`, ...valeurs(objet, props)),
    modifier: (objet, cles) => executer(
      `UPDATE ${nom} SET ${cles.map(p => `${colonnes[p]} = ?`).join(', ')} WHERE id = ?`, ...valeurs(objet, cles), objet.id),
    versObjet(ligne) {
      if (!ligne) return null;
      const objet = { ...ligne };
      for (const p of booleens) if (objet[p] !== null) objet[p] = Boolean(objet[p]);
      return objet;
    }
  };
}

const CLIENTS = decrireTable('users', {
  id: 'id', email: 'email', name: 'name', provider: 'provider', password: 'password', dateInscription: 'created_at'
});
const SITES = decrireTable('sites', {
  id: 'id', userId: 'user_id', name: 'name', url: 'url', status: 'status', responseTimeMs: 'response_time_ms',
  availability30d: 'availability_30d', lastCheckedAt: 'last_checked_at', lastHttpStatus: 'last_http_status',
  checkIntervalSeconds: 'check_interval_seconds', consecutiveFailures: 'consecutive_failures',
  isEnabled: 'is_enabled', region: 'region', tlsAlerteEnvoyeePour: 'tls_alert_sent_for'
}, ['isEnabled']);
const CHECKS = decrireTable('checks', {
  id: 'id', siteId: 'site_id', checkedAt: 'checked_at', success: 'success', httpStatus: 'http_status',
  responseTimeMs: 'response_time_ms', probe: 'probe', result: 'result', tlsExpiry: 'tls_expiry'
}, ['success']);
const INCIDENTS = decrireTable('incidents', {
  id: 'id', siteId: 'site_id', userId: 'user_id', siteName: 'site_name', siteUrl: 'site_url', type: 'type',
  severity: 'severity', status: 'status', errorCode: 'error_code', region: 'region', startedAt: 'started_at',
  lastSeenAt: 'last_seen_at', endedAt: 'ended_at', durationMinutes: 'duration_minutes', summary: 'summary'
});
const PREUVES = decrireTable('incident_evidence', {
  id: 'id', incidentId: 'incident_id', eventTime: 'event_time', evidenceType: 'evidence_type', summary: 'summary',
  httpStatus: 'http_status', responseTimeMs: 'response_time_ms', probe: 'probe'
});
const EVENEMENTS = decrireTable('events', {
  id: 'id', timestamp: 'timestamp', type: 'type', message: 'message', siteName: 'site_name', severity: 'severity', userId: 'user_id'
});
const DIAGNOSTICS = decrireTable('diagnostics', {
  siteId: 'site_id', userId: 'user_id', siteName: 'site_name', siteUrl: 'site_url', ranAt: 'ran_at',
  dnsResolved: 'dns_resolved', dnsLatencyMs: 'dns_latency_ms', httpStatus: 'http_status',
  httpResponseTimeMs: 'http_response_time_ms', tlsValid: 'tls_valid', tlsExpiry: 'tls_expiry', probe: 'probe',
  errorCategory: 'error_category', summary: 'summary'
}, ['dnsResolved', 'tlsValid']);

// ---- Clients ----------------------------------------------------------------
const compterClients = () => lireUn('SELECT COUNT(*) AS n FROM users').n;
const trouverClientParEmail = email => CLIENTS.versObjet(lireUn(`${CLIENTS.select} WHERE email = ?`, email));
const trouverClientParId = id => CLIENTS.versObjet(lireUn(`${CLIENTS.select} WHERE id = ?`, id));
const changerMotDePasse = (id, hash) => executer('UPDATE users SET password = ? WHERE id = ?', hash, id);

/** Renvoie false si l'e-mail est déjà pris (garanti par la contrainte UNIQUE). */
function ajouterClient(c) {
  return executer(
    `INSERT INTO users (id, email, name, provider, password, created_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(email) DO NOTHING`,
    c.id, c.email, c.name, c.provider, c.password, c.dateInscription) === 1;
}

// ---- Sessions (jetons hachés) -------------------------------------------------
const ajouterSession = (jetonHache, userId, createdAt) =>
  executer('INSERT INTO sessions (token_hash, user_id, created_at) VALUES (?, ?, ?)', jetonHache, userId, createdAt);
const trouverSession = jetonHache =>
  lireUn('SELECT user_id AS userId, created_at AS createdAt FROM sessions WHERE token_hash = ?', jetonHache) || null;
const supprimerSession = jetonHache => executer('DELETE FROM sessions WHERE token_hash = ?', jetonHache);
const supprimerSessionsUtilisateur = userId => executer('DELETE FROM sessions WHERE user_id = ?', userId);
const supprimerSessionsAvant = limite => executer('DELETE FROM sessions WHERE created_at < ?', limite);

// ---- Codes de réinitialisation (hachés) ----------------------------------------
const codesReset = {
  lire: email => lireUn(
    'SELECT code_hash AS codeHash, expires_at AS expireAt, attempts, sent_at AS sentAt FROM reset_codes WHERE email = ?', email) || null,
  enregistrer: (email, d) => executer(
    'INSERT OR REPLACE INTO reset_codes (email, code_hash, expires_at, attempts, sent_at) VALUES (?, ?, ?, ?, ?)',
    email, d.codeHash, d.expireAt, d.attempts, d.sentAt),
  supprimer: email => executer('DELETE FROM reset_codes WHERE email = ?', email),
  purger: () => executer('DELETE FROM reset_codes WHERE expires_at < ?', Date.now())
};

// ---- Sites --------------------------------------------------------------------
function versSite(ligne) {
  const site = SITES.versObjet(ligne);
  if (site && site.tlsAlerteEnvoyeePour === null) delete site.tlsAlerteEnvoyeePour;
  return site;
}
const CHAMPS_SITE_MODIFIABLES = [
  'name', 'status', 'responseTimeMs', 'availability30d', 'lastCheckedAt', 'lastHttpStatus',
  'checkIntervalSeconds', 'consecutiveFailures', 'isEnabled', 'tlsAlerteEnvoyeePour'
];
const listerSites = userId => lireTous(`${SITES.select} WHERE user_id = ? ORDER BY seq DESC`, userId).map(versSite);
const listerSitesActifs = () => lireTous(`${SITES.select} WHERE is_enabled = 1 ORDER BY seq DESC`).map(versSite);
const trouverSite = (id, userId) => versSite(lireUn(`${SITES.select} WHERE id = ? AND user_id = ?`, id, userId));
const trouverSiteParId = id => versSite(lireUn(`${SITES.select} WHERE id = ?`, id));
const compterSites = userId => lireUn('SELECT COUNT(*) AS n FROM sites WHERE user_id = ?', userId).n;
const ajouterSite = site => SITES.inserer(site);
const majSite = site => SITES.modifier(site, CHAMPS_SITE_MODIFIABLES);
/** Contrôles, statistiques, incidents et diagnostic du site partent avec lui (ON DELETE CASCADE). */
const supprimerSite = (id, userId) => executer('DELETE FROM sites WHERE id = ? AND user_id = ?', id, userId) === 1;

// ---- Contrôles bruts ------------------------------------------------------------
const listerChecks = siteId => lireTous(`${CHECKS.select} WHERE site_id = ? ORDER BY seq DESC`, siteId).map(CHECKS.versObjet);
function ajouterCheck(check) {
  CHECKS.inserer(check);
  executer(
    `DELETE FROM checks WHERE site_id = ? AND seq NOT IN
       (SELECT seq FROM checks WHERE site_id = ? ORDER BY seq DESC LIMIT ?)`,
    check.siteId, check.siteId, MAX_CHECKS_BRUTS_PAR_SITE);
}

// ---- Incidents ------------------------------------------------------------------
/** Sans les preuves (voir trouverIncident pour le détail). */
const listerIncidents = userId => lireTous(`${INCIDENTS.select} WHERE user_id = ? ORDER BY seq DESC`, userId).map(INCIDENTS.versObjet);
const trouverIncidentEnCours = siteId => INCIDENTS.versObjet(
  lireUn(`${INCIDENTS.select} WHERE site_id = ? AND status = 'ongoing' ORDER BY seq DESC LIMIT 1`, siteId));
function trouverIncident(id, userId) {
  const incident = INCIDENTS.versObjet(lireUn(`${INCIDENTS.select} WHERE id = ? AND user_id = ?`, id, userId));
  if (!incident) return null;
  incident.evidence = lireTous(`${PREUVES.select} WHERE incident_id = ? ORDER BY seq`, id)
    .map(({ incidentId, ...preuve }) => preuve);
  return incident;
}
const ajouterIncident = incident => INCIDENTS.inserer(incident);
const majIncident = incident => INCIDENTS.modifier(incident, ['status', 'lastSeenAt', 'endedAt', 'durationMinutes']);
const ajouterPreuve = (incidentId, preuve) => PREUVES.inserer({ ...preuve, incidentId });

/** Supprime les incidents RÉSOLUS trop vieux ou au-delà du maximum ; jamais ceux en cours. */
function supprimerIncidentsResolus({ avant, maxParUtilisateur, userId = null }) {
  const expires = executer(
    `DELETE FROM incidents WHERE status = 'resolved' AND user_id = COALESCE(?, user_id)
       AND COALESCE(ended_at, started_at) < ?`, userId, avant);
  const enTrop = executer(
    `DELETE FROM incidents WHERE seq IN (
       SELECT seq FROM (
         SELECT seq, ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY seq DESC) AS rang
         FROM incidents WHERE status = 'resolved' AND user_id = COALESCE(?, user_id)
       ) WHERE rang > ?)`, userId, maxParUtilisateur);
  return expires + enTrop;
}

// ---- Journal d'événements ---------------------------------------------------------
const listerEvenements = (userId, limite = MAX_EVENTS_PAR_UTILISATEUR) =>
  lireTous(`${EVENEMENTS.select} WHERE user_id = ? ORDER BY seq DESC LIMIT ?`, userId, limite).map(EVENEMENTS.versObjet);
function ajouterEvenement(evt) {
  EVENEMENTS.inserer(evt);
  executer(
    `DELETE FROM events WHERE user_id = ? AND seq NOT IN
       (SELECT seq FROM events WHERE user_id = ? ORDER BY seq DESC LIMIT ?)`,
    evt.userId, evt.userId, MAX_EVENTS_PAR_UTILISATEUR);
}

// ---- Dernier diagnostic par site -----------------------------------------------------
const trouverDiagnostic = siteId => DIAGNOSTICS.versObjet(lireUn(`${DIAGNOSTICS.select} WHERE site_id = ?`, siteId));
const enregistrerDiagnostic = diag => DIAGNOSTICS.remplacer(diag);

module.exports = {
  compterClients, trouverClientParEmail, trouverClientParId, ajouterClient, changerMotDePasse,
  ajouterSession, trouverSession, supprimerSession, supprimerSessionsUtilisateur, supprimerSessionsAvant,
  codesReset,
  listerSites, listerSitesActifs, trouverSite, trouverSiteParId, compterSites, ajouterSite, majSite, supprimerSite,
  listerChecks, ajouterCheck,
  listerIncidents, trouverIncident, trouverIncidentEnCours, ajouterIncident, majIncident, ajouterPreuve, supprimerIncidentsResolus,
  listerEvenements, ajouterEvenement,
  trouverDiagnostic, enregistrerDiagnostic
};
