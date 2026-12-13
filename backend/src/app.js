'use strict';
// Application Express : sécurité HTTP, routes, erreurs
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const { CORS_ORIGINS, TRUST_PROXY } = require('./config');
const { erreur } = require('./http');

const app = express();
if (TRUST_PROXY) app.set('trust proxy', Number(TRUST_PROXY) || TRUST_PROXY);

app.use(helmet());
// credentials: true → le cookie de session est accepté si le frontend est servi depuis une autre origine autorisée
app.use(cors({ origin: CORS_ORIGINS, credentials: true }));
app.use(express.json({ limit: '50kb' }));

app.get('/api/health', (req, res) => res.json({ status: 'ok', uptimeSeconds: Math.round(process.uptime()) }));

app.use('/api', require('./routes/auth'));
app.use('/api', require('./routes/dashboard'));
app.use('/api', require('./routes/sites'));

app.use((req, res) => erreur(res, 404, 'Route API introuvable.'));

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err.type === 'entity.parse.failed') return erreur(res, 400, 'Corps JSON invalide.');
  if (err.type === 'entity.too.large') return erreur(res, 413, 'Requête trop volumineuse.');
  console.error('Erreur non gérée :', err);
  erreur(res, 500, 'Erreur interne du serveur.');
});

module.exports = app;
