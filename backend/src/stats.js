'use strict';
// STATISTIQUES — agrégats horaires conservés 30 jours (taux de disponibilité et
// courbes 24 h / 7 j) + contrôles bruts pour les vues en minutes.
const { MS_MINUTE, MS_HEURE, MS_30_JOURS, SEUIL_LENTEUR_MS } = require('./config');

const cleHeure = ts => new Date(Math.floor(ts / MS_HEURE) * MS_HEURE).toISOString();
const latenceExploitable = c => typeof c.responseTimeMs === 'number' && c.responseTimeMs > 0 && c.result !== 'timeout';

function enregistrerStat(data, siteId, check) {
  const parHeure = (data.hourly[siteId] ||= {});
  const bucket = (parHeure[cleHeure(Date.parse(check.checkedAt))] ||= { t: 0, ok: 0, ms: 0, n: 0 });
  bucket.t += 1;
  if (check.success) bucket.ok += 1;
  if (latenceExploitable(check)) { bucket.ms += check.responseTimeMs; bucket.n += 1; }

  const limite = Date.now() - MS_30_JOURS;
  for (const cle of Object.keys(parHeure)) {
    if (Date.parse(cle) < limite) delete parHeure[cle];
  }
}

function disponibilite(parHeure = {}, dureeMs) {
  const depuis = Date.now() - dureeMs;
  let t = 0, ok = 0;
  for (const [cle, b] of Object.entries(parHeure)) {
    if (Date.parse(cle) + MS_HEURE > depuis) { t += b.t; ok += b.ok; }
  }
  return t ? Number(((ok / t) * 100).toFixed(2)) : 100;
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
function construireSerieLatence(data, siteIds, rangeDemande) {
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
      for (const c of data.checks[id] || []) {
        const ts = Date.parse(c.checkedAt);
        if (ts >= depuis && latenceExploitable(c)) ajouter(ts, c.responseTimeMs, 1);
      }
    } else {
      for (const [cle, b] of Object.entries(data.hourly[id] || {})) {
        const ts = Date.parse(cle);
        if (ts + MS_HEURE > depuis && b.n > 0) ajouter(ts, b.ms, b.n);
      }
    }
  }

  const points = [...tranches.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([debut, t]) => ({ timestamp: new Date(debut).toISOString(), valueMs: Math.round(t.somme / t.n) }));
  return { range, stepSeconds: pas / 1000, thresholdMs: SEUIL_LENTEUR_MS, points };
}

module.exports = { enregistrerStat, disponibilite, construireSerieLatence, PLAGES };
