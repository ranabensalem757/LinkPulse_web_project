'use strict';
// Outils HTTP partagés par les routes : format d'erreur unique et limites de débit.
const { rateLimit } = require('express-rate-limit');
const { EST_TEST } = require('./config');

/** Toutes les erreurs de l'API ont la même forme : { succes: false, message }. */
const erreur = (res, status, message) => res.status(status).json({ succes: false, message });

/** Enveloppe une route async : une exception non prévue devient une 500 propre. */
const asyncRoute = (nom, fn) => async (req, res, next) => {
  try {
    await fn(req, res, next);
  } catch (e) {
    console.error(`${nom} :`, e);
    if (!res.headersSent) erreur(res, 500, 'Erreur interne du serveur.');
  }
};

const limiteur = (fenetreMin, max, message, cle) => rateLimit({
  windowMs: fenetreMin * 60_000,
  limit: max,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  skip: () => EST_TEST,
  ...(cle ? { keyGenerator: cle } : {}),
  message: { succes: false, message }
});

const limiteAuth = limiteur(15, 20, 'Trop de tentatives. Réessayez dans quelques minutes.');
const limiteReset = limiteur(15, 10, 'Trop de demandes. Réessayez dans quelques minutes.');
const limiteSondes = limiteur(1, 30, 'Trop de contrôles manuels. Patientez une minute.', req => req.session.userId);

module.exports = { erreur, asyncRoute, limiteAuth, limiteReset, limiteSondes };
