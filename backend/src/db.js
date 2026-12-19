'use strict';
// BASE SQLITE — ouverture, schéma versionné et transactions (module intégré `node:sqlite`)
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { FICHIER_BASE } = require('./config');

// Une entrée = une version du schéma (PRAGMA user_version). Pour faire évoluer la base,
// AJOUTER une entrée à la fin ; ne jamais modifier une entrée déjà publiée.
// `seq` donne l'ordre d'insertion : les listes sont triées du plus récent au plus ancien.
const MIGRATIONS = [`
  CREATE TABLE users (
    id         TEXT PRIMARY KEY,
    email      TEXT NOT NULL UNIQUE,
    name       TEXT NOT NULL,
    provider   TEXT,
    password   TEXT,
    created_at TEXT
  );

  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX idx_sessions_user ON sessions(user_id);

  CREATE TABLE reset_codes (
    email      TEXT PRIMARY KEY REFERENCES users(email) ON DELETE CASCADE,
    code_hash  TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    attempts   INTEGER NOT NULL DEFAULT 0,
    sent_at    INTEGER NOT NULL
  );

  CREATE TABLE sites (
    seq                    INTEGER PRIMARY KEY,
    id                     TEXT NOT NULL UNIQUE,
    user_id                TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name                   TEXT NOT NULL,
    url                    TEXT NOT NULL,
    status                 TEXT NOT NULL,
    response_time_ms       INTEGER,
    availability_30d       REAL,
    last_checked_at        TEXT,
    last_http_status       INTEGER,
    check_interval_seconds INTEGER NOT NULL,
    consecutive_failures   INTEGER NOT NULL DEFAULT 0,
    is_enabled             INTEGER NOT NULL,
    region                 TEXT,
    tls_alert_sent_for     TEXT
  );
  CREATE INDEX idx_sites_user ON sites(user_id);

  CREATE TABLE checks (
    seq              INTEGER PRIMARY KEY,
    id               TEXT NOT NULL,
    site_id          TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    checked_at       TEXT NOT NULL,
    success          INTEGER NOT NULL,
    http_status      INTEGER,
    response_time_ms INTEGER,
    probe            TEXT,
    result           TEXT,
    tls_expiry       TEXT
  );
  CREATE INDEX idx_checks_site ON checks(site_id);

  CREATE TABLE hourly_stats (
    site_id       TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    hour          TEXT NOT NULL,
    total         INTEGER NOT NULL,
    ok            INTEGER NOT NULL,
    latency_sum   INTEGER NOT NULL,
    latency_count INTEGER NOT NULL,
    PRIMARY KEY (site_id, hour)
  ) WITHOUT ROWID;

  CREATE TABLE incidents (
    seq              INTEGER PRIMARY KEY,
    id               TEXT NOT NULL UNIQUE,
    site_id          TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    site_name        TEXT,
    site_url         TEXT,
    type             TEXT,
    severity         TEXT,
    status           TEXT NOT NULL,
    error_code       TEXT,
    region           TEXT,
    started_at       TEXT NOT NULL,
    last_seen_at     TEXT,
    ended_at         TEXT,
    duration_minutes INTEGER,
    summary          TEXT
  );
  CREATE INDEX idx_incidents_user ON incidents(user_id);
  CREATE INDEX idx_incidents_site ON incidents(site_id, status);

  CREATE TABLE incident_evidence (
    seq              INTEGER PRIMARY KEY,
    id               TEXT NOT NULL,
    incident_id      TEXT NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
    event_time       TEXT NOT NULL,
    evidence_type    TEXT,
    summary          TEXT,
    http_status      INTEGER,
    response_time_ms INTEGER,
    probe            TEXT
  );
  CREATE INDEX idx_evidence_incident ON incident_evidence(incident_id);

  -- Rattaché à l'utilisateur seulement : le journal survit à la suppression d'un site.
  CREATE TABLE events (
    seq        INTEGER PRIMARY KEY,
    id         TEXT NOT NULL,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    timestamp  TEXT NOT NULL,
    type       TEXT,
    message    TEXT,
    site_name  TEXT,
    severity   TEXT
  );
  CREATE INDEX idx_events_user ON events(user_id);

  CREATE TABLE diagnostics (
    site_id               TEXT PRIMARY KEY REFERENCES sites(id) ON DELETE CASCADE,
    user_id               TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    site_name             TEXT,
    site_url              TEXT,
    ran_at                TEXT NOT NULL,
    dns_resolved          INTEGER,
    dns_latency_ms        INTEGER,
    http_status           INTEGER,
    http_response_time_ms INTEGER,
    tls_valid             INTEGER,
    tls_expiry            TEXT,
    probe                 TEXT,
    error_category        TEXT,
    summary               TEXT
  );
  CREATE INDEX idx_diagnostics_user ON diagnostics(user_id);
`];

let base = null;
let requetes = new Map(); // SQL -> requête préparée (réutilisée)

function ouvrirBase() {
  if (base) return base;
  fs.mkdirSync(path.dirname(FICHIER_BASE), { recursive: true });
  const db = new DatabaseSync(FICHIER_BASE);
  try {
    // WAL : écritures rapides, et la base reste cohérente même si le serveur est coupé net.
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;');
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (version > MIGRATIONS.length) {
      throw new Error(`${path.basename(FICHIER_BASE)} a été créée par une version plus récente de LinkPulse.`);
    }
    for (let v = version; v < MIGRATIONS.length; v++) {
      db.exec(`BEGIN IMMEDIATE; ${MIGRATIONS[v]} PRAGMA user_version = ${v + 1}; COMMIT;`);
    }
  } catch (e) {
    db.close(); // annule aussi une migration interrompue
    throw e;
  }
  base = db;
  return base;
}

function fermerBase() {
  if (!base) return;
  requetes = new Map();
  base.close();
  base = null;
}

function preparer(sql) {
  let requete = requetes.get(sql);
  if (!requete) {
    requete = ouvrirBase().prepare(sql);
    requetes.set(sql, requete);
  }
  return requete;
}

// SQLite n'a ni booléen ni `undefined`
const versSql = v => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : v);

const executer = (sql, ...params) => Number(preparer(sql).run(...params.map(versSql)).changes);
const lireUn = (sql, ...params) => preparer(sql).get(...params.map(versSql));
const lireTous = (sql, ...params) => preparer(sql).all(...params.map(versSql));

// ---- Transactions -----------------------------------------------------------
let actionsApresCommit = null; // non null = une transaction est en cours

/**
 * Tout ou rien. `fn` doit être SYNCHRONE (aucun await) : rien d'autre ne peut alors
 * s'exécuter entre la lecture et l'écriture. Un appel imbriqué rejoint la transaction en cours.
 */
function transaction(fn) {
  if (actionsApresCommit) return fn();
  const db = ouvrirBase();
  db.exec('BEGIN IMMEDIATE');
  const actions = actionsApresCommit = [];
  let resultat;
  try {
    resultat = fn();
    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* déjà annulée par SQLite */ }
    throw e;
  } finally {
    actionsApresCommit = null;
  }
  for (const action of actions) action();
  return resultat;
}

/** Pour les effets externes (e-mails) : rien n'est envoyé si la transaction échoue. */
function apresCommit(action) {
  if (actionsApresCommit) actionsApresCommit.push(action);
  else action();
}

module.exports = { ouvrirBase, fermerBase, executer, lireUn, lireTous, transaction, apresCommit };
