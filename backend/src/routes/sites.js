'use strict';
// Sites surveillés et diagnostics : /api/sites/*, /api/diagnostics/*
const express = require('express');
const {
  INTERVALLE_MIN_S, INTERVALLE_MAX_S, INTERVALLE_DEFAUT_S, MAX_SITES_PAR_UTILISATEUR
} = require('../config');
const { lireDonnees, sauverDonnees } = require('../stockage');
const { requireAuth } = require('../auth');
const { CibleInterdite, validerCible } = require('../securite-cible');
const { executerSondeReelle } = require('../sonde');
const { construireSerieLatence } = require('../stats');
const { nouvelId, ajouterEvenement, appliquerResultatSonde } = require('../supervision');
const { erreur, asyncRoute, limiteSondes } = require('../http');

const router = express.Router();
router.use(['/sites', '/diagnostics'], requireAuth);

const trouverSite = (data, req) => data.sites.find(s => s.id === req.params.id && s.userId === req.session.userId);

function lireIntervalle(valeur) {
  if (valeur === undefined || valeur === null || valeur === '') return { ok: true, valeur: INTERVALLE_DEFAUT_S };
  const n = Number(valeur);
  if (!Number.isInteger(n) || n < INTERVALLE_MIN_S || n > INTERVALLE_MAX_S) {
    return { ok: false, message: `L'intervalle doit être un entier entre ${INTERVALLE_MIN_S} et ${INTERVALLE_MAX_S} secondes.` };
  }
  return { ok: true, valeur: n };
}
function lireNom(valeur) {
  const nom = typeof valeur === 'string' ? valeur.trim() : '';
  return nom && nom.length <= 80 ? nom : null;
}

router.get('/sites', (req, res) => {
  const status = req.query.status;
  const q = String(req.query.q || '').trim().toLowerCase();
  const sites = lireDonnees().sites.filter(s =>
    s.userId === req.session.userId &&
    (!status || status === 'all' || s.status === status) &&
    (!q || `${s.name} ${s.url}`.toLowerCase().includes(q))
  );
  res.json(sites);
});

router.post('/sites', limiteSondes, asyncRoute('POST /api/sites', async (req, res) => {
  const data = lireDonnees();
  const nom = lireNom(req.body?.name);
  const urlSaisie = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
  if (!nom || !urlSaisie) return erreur(res, 400, 'Nom (80 caractères max.) et URL obligatoires.');
  if (urlSaisie.length > 2048) return erreur(res, 400, 'URL trop longue.');

  const intervalle = lireIntervalle(req.body?.checkIntervalSeconds);
  if (!intervalle.ok) return erreur(res, 400, intervalle.message);

  if (data.sites.filter(s => s.userId === req.session.userId).length >= MAX_SITES_PAR_UTILISATEUR) {
    return erreur(res, 400, `Limite de ${MAX_SITES_PAR_UTILISATEUR} sites atteinte.`);
  }

  let urlValide;
  try { urlValide = await validerCible(urlSaisie); }
  catch (e) {
    if (e instanceof CibleInterdite) return erreur(res, 400, e.message);
    throw e;
  }

  const nouveauSite = {
    id: nouvelId('site'),
    userId: req.session.userId,
    name: nom,
    url: urlValide.href,
    status: 'unknown',
    responseTimeMs: 0,
    availability30d: 100,
    lastCheckedAt: new Date().toISOString(),
    lastHttpStatus: null,
    checkIntervalSeconds: intervalle.valeur,
    consecutiveFailures: 0,
    isEnabled: true,
    region: 'tn-tunis-1'
  };

  const sonde = await executerSondeReelle(nouveauSite);
  // Aucune lecture disque entre ici et la sauvegarde : l'état en mémoire est toujours à jour.
  data.sites.unshift(nouveauSite);
  appliquerResultatSonde(data, nouveauSite, sonde, 'Tunis · Ajout', false);
  ajouterEvenement(data, {
    timestamp: nouveauSite.lastCheckedAt,
    type: 'site_added',
    message: `Site ajouté (${sonde.success ? `HTTP ${sonde.httpStatus} · ${sonde.httpResponseTimeMs} ms` : 'hors ligne'}).`,
    siteName: nouveauSite.name,
    severity: sonde.success ? 'success' : 'warning',
    userId: req.session.userId
  });
  sauverDonnees();
  res.status(201).json(nouveauSite);
}));

router.get('/sites/:id', (req, res) => {
  const site = trouverSite(lireDonnees(), req);
  if (!site) return erreur(res, 404, 'Site introuvable.');
  res.json(site);
});

router.patch('/sites/:id', (req, res) => {
  const data = lireDonnees();
  const site = trouverSite(data, req);
  if (!site) return erreur(res, 404, 'Site introuvable.');

  const { isEnabled, checkIntervalSeconds, name } = req.body ?? {};
  if (isEnabled !== undefined && typeof isEnabled !== 'boolean') return erreur(res, 400, '« isEnabled » doit être un booléen.');
  let intervalle;
  if (checkIntervalSeconds !== undefined) {
    intervalle = lireIntervalle(checkIntervalSeconds);
    if (!intervalle.ok) return erreur(res, 400, intervalle.message);
  }
  let nom;
  if (name !== undefined) {
    nom = lireNom(name);
    if (!nom) return erreur(res, 400, 'Nom invalide (1 à 80 caractères).');
  }

  if (intervalle) site.checkIntervalSeconds = intervalle.valeur;
  if (nom) site.name = nom;
  // Le statut est déterminé par le serveur, jamais par le client.
  if (isEnabled !== undefined && isEnabled !== site.isEnabled) {
    site.isEnabled = isEnabled;
    site.status = isEnabled ? 'unknown' : 'paused';
    ajouterEvenement(data, {
      timestamp: new Date().toISOString(),
      type: isEnabled ? 'site_resumed' : 'site_paused',
      message: isEnabled ? 'Surveillance reprise.' : 'Surveillance mise en pause.',
      siteName: site.name,
      severity: 'info',
      userId: req.session.userId
    });
  }
  sauverDonnees();
  res.json(site);
});

router.delete('/sites/:id', (req, res) => {
  const data = lireDonnees();
  const idx = data.sites.findIndex(s => s.id === req.params.id && s.userId === req.session.userId);
  if (idx === -1) return erreur(res, 404, 'Site introuvable.');

  const id = data.sites[idx].id;
  data.sites.splice(idx, 1);
  delete data.checks[id];
  delete data.diagnostics[id];
  delete data.hourly[id];
  data.incidents = data.incidents.filter(i => !(i.siteId === id && i.userId === req.session.userId));
  sauverDonnees();
  res.json({ succes: true });
});

router.post('/sites/:id/checks/run', limiteSondes, asyncRoute('checks/run', async (req, res) => {
  const initial = trouverSite(lireDonnees(), req);
  if (!initial) return erreur(res, 404, 'Site introuvable.');

  const sonde = await executerSondeReelle(initial);

  // Le site a pu être supprimé pendant la sonde : on le retrouve dans l'état courant.
  const data = lireDonnees();
  const site = trouverSite(data, req);
  if (!site) return erreur(res, 404, 'Site introuvable.');

  const check = appliquerResultatSonde(data, site, sonde, 'Tunis · Manuel', true);
  ajouterEvenement(data, {
    timestamp: check.checkedAt,
    type: sonde.success ? 'check_ok' : 'check_fail',
    message: sonde.success ? `Contrôle manuel réussi (${sonde.httpResponseTimeMs} ms via ${sonde.methodeUtilisee}).` : `Contrôle manuel en échec (${sonde.errorCategory || sonde.result}).`,
    siteName: site.name,
    severity: sonde.success ? 'success' : 'critical',
    userId: req.session.userId
  });
  sauverDonnees();
  res.json(check);
}));

router.get('/sites/:id/checks', (req, res) => {
  const data = lireDonnees();
  const site = trouverSite(data, req);
  if (!site) return erreur(res, 404, 'Site introuvable.');
  res.json(data.checks[site.id] || []);
});

router.get('/sites/:id/latency', (req, res) => {
  const data = lireDonnees();
  const site = trouverSite(data, req);
  if (!site) return erreur(res, 404, 'Site introuvable.');
  res.json(construireSerieLatence(data, [site.id], req.query.range));
});

// ---- Diagnostics -------------------------------------------------------------
async function construireDiagnostic(siteInitial, data) {
  const sonde = await executerSondeReelle(siteInitial);
  const diag = {
    siteId: siteInitial.id,
    userId: siteInitial.userId,
    siteName: siteInitial.name,
    siteUrl: siteInitial.url,
    ranAt: new Date().toISOString(),
    dnsResolved: sonde.dnsResolved,
    dnsLatencyMs: sonde.dnsLatencyMs,
    httpStatus: sonde.httpStatus,
    httpResponseTimeMs: sonde.httpResponseTimeMs,
    tlsValid: sonde.tlsValid,
    tlsExpiry: sonde.tlsExpiry,
    probe: `Tunis · Sonde Locale (${sonde.methodeUtilisee})`,
    errorCategory: sonde.errorCategory,
    summary: sonde.success
      ? `DNS résolu en ${sonde.dnsLatencyMs} ms · HTTP ${sonde.httpStatus} en ${sonde.httpResponseTimeMs} ms (${sonde.methodeUtilisee}).`
      : `Anomalie détectée sur ${siteInitial.name} : ${sonde.errorCategory || sonde.result}.`
  };
  // Le site a pu disparaître pendant le diagnostic : on ne stocke rien dans ce cas.
  if (data.sites.some(s => s.id === siteInitial.id)) {
    data.diagnostics[siteInitial.id] = diag;
    sauverDonnees();
  }
  return diag;
}

router.get('/diagnostics/sites/:id/latest', limiteSondes, asyncRoute('diagnostic latest', async (req, res) => {
  const data = lireDonnees();
  const site = trouverSite(data, req);
  if (!site) return erreur(res, 404, 'Site introuvable.');
  if (data.diagnostics[site.id]) return res.json(data.diagnostics[site.id]);
  res.json(await construireDiagnostic(site, data));
}));

router.post('/diagnostics/sites/:id/run', limiteSondes, asyncRoute('diagnostic run', async (req, res) => {
  const data = lireDonnees();
  const site = trouverSite(data, req);
  if (!site) return erreur(res, 404, 'Site introuvable.');
  res.json(await construireDiagnostic(site, data));
}));

module.exports = router;
