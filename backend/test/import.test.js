'use strict';
// Reprise des anciens fichiers JSON (clients.json, donnees.json…) dans SQLite
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const racine = fs.mkdtempSync(path.join(os.tmpdir(), 'linkpulse-import-'));
process.env.NODE_ENV = 'test';
process.env.DATA_DIR = racine;

const { fermerBase, executer } = require('../src/db');
const stockage = require('../src/stockage');
const { disponibilite } = require('../src/stats');
const { importerAnciensFichiers } = require('../src/import-json');

const ecrire = (nom, contenu) => fs.writeFileSync(path.join(racine, nom), typeof contenu === 'string' ? contenu : JSON.stringify(contenu));
const fichiers = () => fs.readdirSync(racine).filter(f => f.includes('.json'));
const ilYA = minutes => new Date(Date.now() - minutes * 60_000).toISOString();
const site = (id, userId) => ({ id, userId, name: id, url: 'https://exemple.test/', status: 'online', checkIntervalSeconds: 30, isEnabled: true });
const check = (id, siteId, minutes, success = true) => ({ id, siteId, checkedAt: ilYA(minutes), success, httpStatus: success ? 200 : 503, responseTimeMs: 100, result: success ? 'ok' : 'http_error' });

beforeEach(() => {
  executer('DELETE FROM users'); // le reste suit (ON DELETE CASCADE)
  for (const f of fichiers()) fs.unlinkSync(path.join(racine, f));
});
after(() => {
  fermerBase();
  fs.rmSync(racine, { recursive: true, force: true });
});

test('import complet : ordre conservé, orphelins et doublons ignorés, originaux renommés', () => {
  ecrire('clients.json', [
    { id: 'u1', email: 'Alice@Test.fr', name: 'Alice', password: 'scrypt2$a$b' },
    { id: 'u2', email: 'alice@test.fr', name: 'Doublon', password: 'scrypt2$c$d' }
  ]);
  ecrire('sessions.json', { jeton1: { userId: 'u1', createdAt: 123 }, jeton2: { userId: 'inconnu', createdAt: 123 } });
  ecrire('resets.json', { 'alice@test.fr': { codeHash: 'h', expireAt: 5, attempts: 2, sentAt: 1 } });
  ecrire('donnees.json', {
    sites: [site('recent', 'u1'), site('ancien', 'u1'), site('orphelin', 'inconnu')],
    checks: { recent: [check('c2', 'recent', 1), check('c1', 'recent', 2, false)] }, // sans « hourly » : recalculé
    incidents: [{ id: 'INC-1', siteId: 'recent', userId: 'u1', status: 'ongoing', startedAt: ilYA(2), evidence: [{ id: 'p1', eventTime: ilYA(2) }, { id: 'p2', eventTime: ilYA(1) }] }],
    events: [{ id: 'e2', userId: 'u1', timestamp: ilYA(1) }, { id: 'e1', userId: 'u1', timestamp: ilYA(2) }]
  });

  const bilan = importerAnciensFichiers();
  assert.deepEqual(bilan, { comptes: 1, sites: 2, controles: 2, incidents: 1, evenements: 2, ignores: 2 });
  assert.equal(stockage.trouverClientParEmail('alice@test.fr').id, 'u1');
  assert.deepEqual(stockage.listerSites('u1').map(s => s.id), ['recent', 'ancien']);
  assert.deepEqual(stockage.listerChecks('recent').map(c => [c.id, c.success]), [['c2', true], ['c1', false]]);
  assert.equal(disponibilite('recent', 24 * 3_600_000), 50);
  assert.deepEqual(stockage.trouverIncident('INC-1', 'u1').evidence.map(p => p.id), ['p1', 'p2']);
  assert.deepEqual(stockage.listerEvenements('u1').map(e => e.id), ['e2', 'e1']);
  assert.equal(stockage.trouverSession('jeton1').userId, 'u1');
  assert.equal(stockage.trouverSession('jeton2'), null);
  assert.equal(stockage.codesReset.lire('alice@test.fr').attempts, 2);

  assert.equal(fichiers().length, 4);
  assert.ok(fichiers().every(f => f.includes('.backup-')));
  assert.equal(importerAnciensFichiers(), null, 'rien à refaire au démarrage suivant');
});

test('fichier illisible : rien n’est importé, les originaux restent intacts', () => {
  ecrire('clients.json', [{ id: 'u1', email: 'a@test.fr' }]);
  ecrire('donnees.json', '{ "sites": [');
  assert.throws(importerAnciensFichiers, /donnees\.json est illisible/);
  assert.equal(stockage.compterClients(), 0);
  assert.deepEqual(fichiers().sort(), ['clients.json', 'donnees.json']);
});

test('échec en cours d’import : tout est annulé', () => {
  ecrire('clients.json', [{ id: 'u1', email: 'a@test.fr' }]);
  ecrire('donnees.json', { sites: [site('double', 'u1'), site('double', 'u1')] });
  assert.throws(importerAnciensFichiers, /UNIQUE/);
  assert.equal(stockage.compterClients(), 0);
  assert.deepEqual(fichiers().sort(), ['clients.json', 'donnees.json']);
});

test('base déjà utilisée : d’anciens fichiers ne l’écrasent pas', () => {
  stockage.ajouterClient({ id: 'u9', email: 'neuf@test.fr', name: 'neuf' });
  ecrire('clients.json', [{ id: 'u1', email: 'a@test.fr' }]);
  assert.equal(importerAnciensFichiers(), null);
  assert.equal(stockage.compterClients(), 1);
  assert.deepEqual(fichiers(), ['clients.json']);
});
