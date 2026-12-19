'use strict';
// Configuration centrale (variables d'environnement — voir .env.example)
require('dotenv').config({ quiet: true });
const path = require('path');

const MS_MINUTE = 60_000;
const MS_HEURE = 60 * MS_MINUTE;
const MS_JOUR = 24 * MS_HEURE;

const env = process.env;
const DATA_DIR = env.DATA_DIR || path.join(__dirname, '..');

module.exports = {
  PORT: Number(env.PORT) || 3000,
  EST_TEST: env.NODE_ENV === 'test',
  EST_PROD: env.NODE_ENV === 'production',
  CORS_ORIGINS: (env.CORS_ORIGIN || 'http://localhost:4200,http://127.0.0.1:4200')
    .split(',').map(s => s.trim()).filter(Boolean),
  TRUST_PROXY: env.TRUST_PROXY,

  // Lu à chaque appel : les tests basculent cette option à la volée.
  autoriserCiblesPrivees: () => env.ALLOW_PRIVATE_TARGETS === 'true',
  alertesEmailActives: () => env.ALERT_EMAILS !== 'false',

  FICHIER_BASE: path.join(DATA_DIR, 'linkpulse.db'),
  // Ancien stockage : importé une seule fois au démarrage (voir import-json.js)
  ANCIENS_FICHIERS: {
    clients: path.join(DATA_DIR, 'clients.json'),
    donnees: path.join(DATA_DIR, 'donnees.json'),
    sessions: path.join(DATA_DIR, 'sessions.json'),
    resets: path.join(DATA_DIR, 'resets.json')
  },

  // Session : cookie httpOnly (le navigateur l'envoie seul, JavaScript ne peut pas le lire)
  COOKIE_SESSION: 'lp_session',
  COOKIE_SECURE: env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : env.NODE_ENV === 'production',
  SESSION_TTL_MS: MS_JOUR,

  MIN_PASSWORD: 8,
  MAX_PASSWORD: 128,
  RESET_CODE_TTL_MS: 10 * MS_MINUTE,
  RESET_CODE_MAX_ATTEMPTS: 5,
  RESET_CODE_COOLDOWN_MS: MS_MINUTE,

  SEUIL_LENTEUR_MS: 1500,
  INTERVALLE_MIN_S: 10,
  INTERVALLE_MAX_S: 86_400,
  INTERVALLE_DEFAUT_S: 30,
  CYCLE_MS: 15_000,
  DELAI_SONDE_MS: 6000,
  MAX_REDIRECTIONS: 5,
  ECHECS_AVANT_INCIDENT: 3,

  MAX_SITES_PAR_UTILISATEUR: 50,
  MAX_CHECKS_BRUTS_PAR_SITE: 200,
  MAX_EVENTS_PAR_UTILISATEUR: 60,
  // Incidents résolus : conservés 90 jours, 200 au maximum par utilisateur
  RETENTION_INCIDENTS_MS: 90 * MS_JOUR,
  MAX_INCIDENTS_RESOLUS_PAR_UTILISATEUR: 200,
  // Alerte « certificat bientôt expiré »
  ALERTE_TLS_JOURS: 14,

  MS_MINUTE,
  MS_HEURE,
  MS_JOUR,
  MS_30_JOURS: 30 * MS_JOUR
};
