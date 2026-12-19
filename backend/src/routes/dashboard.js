'use strict';
// Tableau de bord et incidents : /api/dashboard/*, /api/incidents/*
const express = require('express');
const { MS_HEURE } = require('../config');
const { listerSites, listerIncidents, trouverIncident, listerEvenements } = require('../stockage');
const { requireAuth } = require('../auth');
const { disponibilite, construireSerieLatence } = require('../stats');
const { erreur } = require('../http');

const router = express.Router();
router.use(['/dashboard', '/incidents'], requireAuth);

const listerActifs = userId => listerSites(userId).filter(s => s.isEnabled);

/** Moyenne d'une valeur sur les sites ACTIFS seulement (un site en pause ne compte pas). */
const moyenne = (sites, valeur) => sites.length
  ? Number((sites.reduce((acc, s) => acc + valeur(s), 0) / sites.length).toFixed(2))
  : 100;

router.get('/dashboard/summary', (req, res) => {
  const sitesActifs = listerActifs(req.session.userId);
  const enLigne = sitesActifs.filter(s => s.status === 'online');
  const ouverts = listerIncidents(req.session.userId).filter(i => i.status === 'ongoing');
  const incidentOuvert = ouverts[0] || null;
  const avgMs = enLigne.length ? Math.round(enLigne.reduce((acc, s) => acc + (s.responseTimeMs || 0), 0) / enLigne.length) : 0;

  res.json({
    globalAvailability: moyenne(sitesActifs, s => s.availability30d),
    avgResponseTimeMs: avgMs,
    monitoredSitesCount: sitesActifs.length,
    openIncidentsCount: ouverts.length,
    hasActiveIncident: Boolean(incidentOuvert),
    activeIncidentSiteName: incidentOuvert ? incidentOuvert.siteName : null,
    activeIncidentId: incidentOuvert ? incidentOuvert.id : null
  });
});

router.get('/dashboard/latency', (req, res) => {
  res.json(construireSerieLatence(listerActifs(req.session.userId).map(s => s.id), req.query.range));
});

router.get('/dashboard/events', (req, res) => {
  res.json(listerEvenements(req.session.userId, 25));
});

router.get('/dashboard/export.csv', (req, res) => {
  // Neutralise l'injection de formules (=, +, -, @) lors de l'ouverture dans Excel.
  const quote = v => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  };
  const lignes = listerEvenements(req.session.userId).map(e => [e.id, e.timestamp, e.type, e.siteName, e.severity].map(quote).join(','));
  res.type('text/csv').send(['id,timestamp,type,siteName,severity', ...lignes].join('\n'));
});

router.get('/incidents/stats', (req, res) => {
  const incidents = listerIncidents(req.session.userId);
  const resolus = incidents.filter(i => i.status === 'resolved' && i.durationMinutes != null);
  const mttr = resolus.length ? Math.round(resolus.reduce((acc, i) => acc + i.durationMinutes, 0) / resolus.length) : 0;
  res.json({
    count: incidents.length,
    avgResolutionMinutes: mttr,
    availability24h: moyenne(listerActifs(req.session.userId), s => disponibilite(s.id, 24 * MS_HEURE))
  });
});

router.get('/incidents', (req, res) => {
  const status = req.query.status;
  const q = String(req.query.q || '').trim().toLowerCase();
  const liste = listerIncidents(req.session.userId).filter(i =>
    (!status || status === 'all' || i.status === status) &&
    (!q || `${i.siteName} ${i.id} ${i.errorCode} ${i.region}`.toLowerCase().includes(q))
  );
  res.json(liste);
});

router.get('/incidents/:id', (req, res) => {
  const incident = trouverIncident(req.params.id, req.session.userId);
  if (!incident) return erreur(res, 404, 'Incident introuvable.');
  res.json(incident);
});

module.exports = router;
