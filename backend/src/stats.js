'use strict';
// STATISTIQUES — agrégats horaires conservés 30 jours (taux de disponibilité et
// courbes 24 h / 7 j) + contrôles bruts pour les vues en minutes.
const { MS_MINUTE, MS_HEURE, MS_30_JOURS, SEUIL_LENTEUR_MS } = require('./config');
const { executer, lireUn, lireTous } = require('./db');

// Les dates sont stockées en ISO 8601 UTC : l'ordre alphabétique est l'ordre chronologique.
const iso = ts => new Date(ts).toISOString();
const cleHeure = ts => iso(Math.floor(ts / MS_HEURE) * MS_HEURE);
const latenceExploitable = c => typeof c.responseTimeMs === 'number' && c.responseTimeMs > 0 && c.result !== 'timeout';

function enregistrerStat(siteId, check) {
  const mesuree = latenceExploitable(check);
  executer(
    `INSERT INTO hourly_stats (site_id, hour, total, ok, latency_sum, latency_count) VALUES (?, ?, 1, ?, ?, ?)
     ON CONFLICT(site_id, hour) DO UPDATE SET
       total = total + 1, ok = ok + excluded.ok,
       latency_sum = latency_sum + excluded.latency_sum, latency_count = latency_count + excluded.latency_count`,
    siteId, cleHeure(Date.parse(check.checkedAt)), Boolean(check.success), mesuree ? check.responseTimeMs : 0, mesuree);
  executer('DELETE FROM hourly_stats WHERE site_id = ? AND hour < ?', siteId, iso(Date.now() - MS_30_JOURS));
}

function disponibilite(siteId, dureeMs) {
  const { total, ok } = lireUn(
    'SELECT SUM(total) AS total, SUM(ok) AS ok FROM hourly_stats WHERE site_id = ? AND hour > ?',
    siteId, iso(Date.now() - dureeMs - MS_HEURE));
  return total ? Number(((ok / total) * 100).toFixed(2)) : 100;
}

/**
 * Plages disponibles pour les courbes. Les plages en minutes utilisent les
 * contrôles bruts (200 derniers par site), les longues plages les agrégats horaires.
 */
const CONFIG_SERIES = {
  '5m':  { duree: 5 * MS_MINUTE,       pas: 30_000,          source: 'bruts' },
  '15m': { duree: 15 * MS_MINUTE,      pas: MS_MINUTE,       source: 'bruts' },
  '30m': { duree: 30 * MS_MINUTE,      pas: MS_MINUTE,       source: 'bruts' },
  '1h':  { duree: MS_HEURE,            pas: 2 * MS_MINUTE,   source: 'bruts' },
  '24h': { duree: 24 * MS_HEURE,       pas: MS_HEURE,        source: 'horaires' },
  '7d':  { duree: 7 * 24 * MS_HEURE,   pas: 6 * MS_HEURE,    source: 'horaires' }
};
const PLAGES = Object.keys(CONFIG_SERIES);

/** Courbe de latence réelle : filtrée par horodatage et moyennée par tranche de temps. */
function construireSerieLatence(siteIds, rangeDemande) {
  const range = CONFIG_SERIES[rangeDemande] ? rangeDemande : '24h';
  const { duree, pas, source } = CONFIG_SERIES[range];
  const depuis = Date.now() - duree;
  const tranches = new Map();
  const ajouter = (ts, somme, n) => {
    const debut = Math.floor(ts / pas) * pas;
    const t = tranches.get(debut) || { somme: 0, n: 0 };
    t.somme += somme; t.n += n;
    tranches.set(debut, t);
  };

  for (const id of siteIds) {
    if (source === 'bruts') {
      const checks = lireTous(
        `SELECT checked_at AS checkedAt, response_time_ms AS responseTimeMs, result
         FROM checks WHERE site_id = ? AND checked_at >= ?`, id, iso(depuis));
      for (const c of checks) if (latenceExploitable(c)) ajouter(Date.parse(c.checkedAt), c.responseTimeMs, 1);
    } else {
      const heures = lireTous(
        `SELECT hour, latency_sum AS somme, latency_count AS n
         FROM hourly_stats WHERE site_id = ? AND hour > ? AND latency_count > 0`, id, iso(depuis - MS_HEURE));
      for (const h of heures) ajouter(Date.parse(h.hour), h.somme, h.n);
    }
  }

  const points = [...tranches.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([debut, t]) => ({ timestamp: new Date(debut).toISOString(), valueMs: Math.round(t.somme / t.n) }));
  return { range, stepSeconds: pas / 1000, thresholdMs: SEUIL_LENTEUR_MS, points };
}

module.exports = { enregistrerStat, disponibilite, construireSerieLatence, PLAGES };
