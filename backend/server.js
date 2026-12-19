'use strict';
// Point d'entrée du backend LinkPulse : `npm start`
// Le code est découpé dans src/ :
//   config.js          variables d'environnement et constantes
//   db.js              base SQLite : schéma, transactions
//   stockage.js        lecture / écriture des tables
//   import-json.js     reprise des anciens fichiers JSON (une seule fois)
//   auth.js            mots de passe, sessions (cookie httpOnly), codes de réinitialisation
//   securite-cible.js  anti-SSRF (dont protection DNS rebinding)
//   sonde.js           sonde DNS / TLS / HTTP
//   stats.js           agrégats et courbes de latence
//   supervision.js     incidents, événements, alertes, cycle de sondes
//   mail.js            e-mails (réinitialisation, alertes)
//   http.js            format d'erreur et limites de débit
//   routes/*.js        routes de l'API
//   app.js             application Express
const { PORT, CYCLE_MS, MS_HEURE, autoriserCiblesPrivees } = require('./src/config');
const app = require('./src/app');
const { ouvrirBase, fermerBase } = require('./src/db');
const { codesReset } = require('./src/stockage');
const { importerAnciensFichiers } = require('./src/import-json');
const { purgerSessionsExpirees } = require('./src/auth');
const { executerCycleParallele, purgerIncidents } = require('./src/supervision');
const { estIpPrivee } = require('./src/securite-cible');

function maintenance() {
  purgerSessionsExpirees();
  codesReset.purger();
  purgerIncidents();
}

function demarrer(port = PORT) {
  ouvrirBase();
  importerAnciensFichiers();
  maintenance();
  const serveur = app.listen(port, () => {
    console.log(`✅ Backend LinkPulse démarré sur http://localhost:${port}`);
    if (autoriserCiblesPrivees()) console.log('⚠️  ALLOW_PRIVATE_TARGETS=true : cibles locales/privées autorisées (développement uniquement).');
    executerCycleParallele(true);
  });
  setInterval(() => executerCycleParallele(false), CYCLE_MS).unref();
  setInterval(maintenance, MS_HEURE).unref();

  const arreter = () => { serveur.close(() => process.exit(0)); setTimeout(() => process.exit(0), 2000).unref(); };
  process.on('SIGINT', arreter);
  process.on('SIGTERM', arreter);
  return serveur;
}

process.on('exit', fermerBase);

if (require.main === module) demarrer();

module.exports = { app, demarrer, estIpPrivee, fermerBase };
