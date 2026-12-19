'use strict';
// Tests d'intégration : `npm test` (aucun serveur à lancer, aucun accès réseau externe).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

process.env.NODE_ENV = 'test';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'linkpulse-test-'));
delete process.env.ALLOW_PRIVATE_TARGETS;

const request = require('supertest');
const { app, estIpPrivee, fermerBase } = require('../server');
const { boiteTest } = require('../src/mail');
const { lookupSecurise } = require('../src/securite-cible');
const { lireUn, transaction, apresCommit } = require('../src/db');
const stockage = require('../src/stockage');
const { purgerIncidents } = require('../src/supervision');

let cible, urlCible;
const unique = Date.now();
const A = { email: `A-${unique}@linkpulse.test`, password: 'motdepasse-A1' };
const B = { email: `b-${unique}@linkpulse.test`, password: 'motdepasse-B1' };
let tokenA, tokenB;
const auth = t => ({ Authorization: `Bearer ${t}` });
/** Le jeton n'est plus dans le corps de la réponse : il est dans le cookie httpOnly. */
const cookieSession = r => (r.headers['set-cookie'] || []).find(c => c.startsWith('lp_session='));
const jetonDe = r => { const c = cookieSession(r); return c ? decodeURIComponent(c.split(';')[0].slice('lp_session='.length)) : null; };
const dernierEmail = () => boiteTest[boiteTest.length - 1] || null;
const dormir = ms => new Promise(r => setTimeout(r, ms));
const autoriserLocal = v => { process.env.ALLOW_PRIVATE_TARGETS = v ? 'true' : 'false'; };

before(async () => {
  // Petit site local à surveiller (/lent répond après 400 ms)
  cible = http.createServer((req, res) => {
    const delai = req.url === '/lent' ? 400 : 0;
    setTimeout(() => { res.statusCode = 200; res.end('ok'); }, delai);
  });
  await new Promise(r => cible.listen(0, '127.0.0.1', r));
  urlCible = `http://127.0.0.1:${cible.address().port}`;
});

after(() => {
  cible.close();
  fermerBase(); // Windows refuse de supprimer un fichier encore ouvert
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
});

test('inscription : mot de passe trop court refusé, e-mail invalide refusé', async () => {
  let r = await request(app).post('/api/inscription').send({ email: A.email, password: '1234567' });
  assert.equal(r.status, 400);
  r = await request(app).post('/api/inscription').send({ email: 'pas-un-email', password: A.password });
  assert.equal(r.status, 400);
});

test('inscription + connexion (e-mail insensible à la casse)', async () => {
  let r = await request(app).post('/api/inscription').send(A);
  assert.equal(r.status, 201);
  tokenA = jetonDe(r);
  assert.equal(r.body.token, undefined, 'le jeton n’est plus exposé au JavaScript');
  r = await request(app).post('/api/inscription').send(B);
  tokenB = jetonDe(r);
  assert.ok(tokenA && tokenB);

  r = await request(app).post('/api/connexion').send({ email: A.email.toUpperCase(), password: A.password });
  assert.equal(r.status, 200);
  assert.ok(jetonDe(r));

  r = await request(app).post('/api/inscription').send(A);
  assert.equal(r.status, 409);
});

test('connexion : même réponse pour mauvais mot de passe et compte inconnu', async () => {
  const mauvais = await request(app).post('/api/connexion').send({ email: A.email, password: 'faux-faux-faux' });
  const inconnu = await request(app).post('/api/connexion').send({ email: 'inconnu@linkpulse.test', password: 'faux-faux-faux' });
  assert.equal(mauvais.status, 401);
  assert.equal(inconnu.status, 401);
  assert.equal(mauvais.body.message, inconnu.body.message);
});

test('/api/oauth ne crée plus de session (prise de compte impossible)', async () => {
  const r = await request(app).post('/api/oauth').send({ provider: 'Google', email: A.email });
  assert.equal(r.status, 501);
  assert.equal(r.body.token, undefined);
});

test('/api/clients n’est plus exposé', async () => {
  const r = await request(app).get('/api/clients');
  assert.equal(r.status, 404);
});

test('routes protégées : 401 sans jeton', async () => {
  assert.equal((await request(app).get('/api/sites')).status, 401);
  assert.equal((await request(app).get('/api/me')).status, 401);
});

test('anti-SSRF : localhost, réseau privé et schémas dangereux refusés', async () => {
  autoriserLocal(false);
  for (const url of ['http://127.0.0.1:9999', 'http://localhost:3000', 'http://169.254.169.254/latest', 'http://10.0.0.5', 'http://[::1]/', 'file:///etc/passwd', 'ftp://example.com']) {
    const r = await request(app).post('/api/sites').set(auth(tokenA)).send({ name: 'x', url });
    assert.equal(r.status, 400, `${url} aurait dû être refusée`);
  }
  assert.equal(estIpPrivee('127.0.0.1'), true);
  assert.equal(estIpPrivee('::ffff:192.168.1.10'), true);
  assert.equal(estIpPrivee('172.20.0.1'), true);
  assert.equal(estIpPrivee('8.8.8.8'), false);
  assert.equal(estIpPrivee('2606:4700:4700::1111'), false);
});

let siteA;
test('ajout de site : validation + isolation entre utilisateurs', async () => {
  autoriserLocal(true); // le site de test est sur 127.0.0.1

  let r = await request(app).post('/api/sites').set(auth(tokenA)).send({ name: 'ok', url: urlCible, checkIntervalSeconds: 0 });
  assert.equal(r.status, 400, 'intervalle 0 refusé');
  r = await request(app).post('/api/sites').set(auth(tokenA)).send({ name: '', url: urlCible });
  assert.equal(r.status, 400);

  r = await request(app).post('/api/sites').set(auth(tokenA)).send({ name: '=SOMME(A1)', url: urlCible, checkIntervalSeconds: 30 });
  assert.equal(r.status, 201);
  siteA = r.body;
  assert.equal(siteA.lastHttpStatus, 200);
  assert.match(siteA.id, /^site-[0-9a-f-]{36}$/);

  r = await request(app).get('/api/sites').set(auth(tokenB));
  assert.deepEqual(r.body, []);
  r = await request(app).delete(`/api/sites/${siteA.id}`).set(auth(tokenB));
  assert.equal(r.status, 404);
  r = await request(app).get(`/api/sites/${siteA.id}`).set(auth(tokenB));
  assert.equal(r.status, 404);
});

test('PATCH : validation, statut décidé par le serveur', async () => {
  let r = await request(app).patch(`/api/sites/${siteA.id}`).set(auth(tokenA)).send({ checkIntervalSeconds: 0 });
  assert.equal(r.status, 400);
  r = await request(app).patch(`/api/sites/${siteA.id}`).set(auth(tokenA)).send({ isEnabled: 'oui' });
  assert.equal(r.status, 400);

  r = await request(app).patch(`/api/sites/${siteA.id}`).set(auth(tokenA)).send({ isEnabled: false, status: 'online' });
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'paused', 'le statut envoyé par le client est ignoré');

  r = await request(app).patch(`/api/sites/${siteA.id}`).set(auth(tokenA)).send({ isEnabled: true });
  assert.equal(r.body.status, 'unknown');
  assert.equal(r.body.userId, siteA.userId);

  const evts = await request(app).get('/api/dashboard/events').set(auth(tokenA));
  assert.equal(evts.body[0].type, 'site_resumed', 'la reprise a son propre type d’événement');
  assert.equal(evts.body[1].type, 'site_paused');
});

test('courbe de latence : filtrée par durée réelle, plage inconnue = 24h', async () => {
  let r = await request(app).get('/api/dashboard/latency?range=1h').set(auth(tokenA));
  assert.equal(r.body.range, '1h');
  assert.ok(r.body.points.length >= 1);
  for (const p of r.body.points) assert.ok(Date.now() - Date.parse(p.timestamp) < 3_600_000 + 300_000);

  for (const [range, minutes] of [['5m', 5], ['15m', 15], ['30m', 30]]) {
    r = await request(app).get(`/api/dashboard/latency?range=${range}`).set(auth(tokenA));
    assert.equal(r.body.range, range);
    assert.ok(r.body.points.length >= 1, `${range} : au moins un point`);
    for (const p of r.body.points) assert.ok(Date.now() - Date.parse(p.timestamp) <= (minutes + 1) * 60_000);
  }
  r = await request(app).get('/api/dashboard/latency?range=15m').set(auth(tokenA));
  assert.equal(r.body.stepSeconds, 60, '15 min : un point par minute');

  r = await request(app).get('/api/dashboard/latency?range=nimporte').set(auth(tokenA));
  assert.equal(r.body.range, '24h');

  r = await request(app).get(`/api/sites/${siteA.id}/latency?range=7d`).set(auth(tokenA));
  assert.equal(r.body.range, '7d');

  r = await request(app).get('/api/incidents/stats').set(auth(tokenA));
  assert.equal(typeof r.body.availability24h, 'number');
});

test('export CSV : neutralise l’injection de formules', async () => {
  const r = await request(app).get('/api/dashboard/export.csv').set(auth(tokenA));
  assert.equal(r.status, 200);
  assert.ok(r.text.includes(`"'=SOMME(A1)"`));
  assert.ok(!r.text.includes(`,"=SOMME(A1)"`));
});

test('course critique : un site supprimé pendant un contrôle n’est pas ressuscité', async () => {
  const r0 = await request(app).post('/api/sites').set(auth(tokenA)).send({ name: 'lent', url: `${urlCible}/lent` });
  const id = r0.body.id;
  const controle = request(app).post(`/api/sites/${id}/checks/run`).set(auth(tokenA)).then(r => r);
  await dormir(100);
  const suppression = await request(app).delete(`/api/sites/${id}`).set(auth(tokenA));
  assert.equal(suppression.status, 200);
  const resultat = await controle;
  assert.equal(resultat.status, 404);
  const liste = await request(app).get('/api/sites').set(auth(tokenA));
  assert.ok(!liste.body.some(s => s.id === id));
});

test('réinitialisation : réponse identique si compte inconnu, code à usage unique', async () => {
  boiteTest.length = 0;
  const inconnu = await request(app).post('/api/send-reset-code').send({ email: 'personne@linkpulse.test' });
  assert.equal(inconnu.status, 200);
  assert.equal(dernierEmail(), null, 'aucun e-mail envoyé');

  const connu = await request(app).post('/api/send-reset-code').send({ email: B.email });
  assert.equal(connu.status, 200);
  assert.equal(typeof connu.body.message, 'string');
  const code = /est : (\d{6})/.exec(dernierEmail().text)[1];

  let r = await request(app).post('/api/verify-reset-code').send({ email: B.email, code: '000000', newPassword: 'nouveau-mdp-B2' });
  assert.equal(r.status, 400);

  r = await request(app).post('/api/verify-reset-code').send({ email: B.email, code, newPassword: 'court' });
  assert.equal(r.status, 400, 'nouveau mot de passe trop court');

  r = await request(app).post('/api/verify-reset-code').send({ email: B.email, code, newPassword: 'nouveau-mdp-B2' });
  assert.equal(r.status, 200);

  r = await request(app).post('/api/verify-reset-code').send({ email: B.email, code, newPassword: 'autre-mdp-B3' });
  assert.equal(r.status, 400, 'code à usage unique');

  assert.equal((await request(app).get('/api/me').set(auth(tokenB))).status, 401, 'anciennes sessions révoquées');
  r = await request(app).post('/api/connexion').send({ email: B.email, password: 'nouveau-mdp-B2' });
  assert.equal(r.status, 200);
});

test('verrouillage du code après 5 essais ratés', async () => {
  await request(app).post('/api/send-reset-code').send({ email: A.email });
  let dernier;
  for (let i = 0; i < 6; i++) {
    dernier = await request(app).post('/api/verify-reset-code').send({ email: A.email, code: '111111', newPassword: 'nouveau-mdp-A2' });
  }
  assert.equal(dernier.status, 429);
});

test('déconnexion : le jeton est invalidé', async () => {
  const r = await request(app).post('/api/connexion').send({ email: A.email, password: A.password });
  const t = jetonDe(r);
  assert.equal((await request(app).get('/api/me').set(auth(t))).status, 200);
  await request(app).post('/api/logout').set(auth(t));
  assert.equal((await request(app).get('/api/me').set(auth(t))).status, 401);
});

test('JSON invalide : 400 propre', async () => {
  const r = await request(app).post('/api/connexion').set('Content-Type', 'application/json').send('{pas du json');
  assert.equal(r.status, 400);
});

// ----------------------------------------------------------------------------
// Nouveautés : cookie de session, CSRF, alertes, disponibilité, rétention, DNS rebinding
// ----------------------------------------------------------------------------
test('session : cookie httpOnly + SameSite=Strict, accepté sans en-tête Authorization', async () => {
  const r = await request(app).post('/api/connexion').send({ email: A.email, password: A.password });
  const c = cookieSession(r);
  assert.ok(c, 'cookie lp_session posé');
  assert.match(c, /HttpOnly/i);
  assert.match(c, /SameSite=Strict/i);
  assert.match(c, /Path=\/api/i);

  const cookie = c.split(';')[0];
  const me = await request(app).get('/api/me').set('Cookie', cookie);
  assert.equal(me.status, 200);
  assert.equal(me.body.client.email, A.email.toLowerCase());

  const sortie = await request(app).post('/api/logout').set('Cookie', cookie);
  assert.match(cookieSession(sortie), /lp_session=;/, 'le cookie est effacé');
  assert.equal((await request(app).get('/api/me').set('Cookie', cookie)).status, 401);
});

test('CSRF : une modification avec cookie exige l’en-tête X-Requested-With', async () => {
  const r = await request(app).post('/api/connexion').send({ email: A.email, password: A.password });
  const cookie = cookieSession(r).split(';')[0];
  let p = await request(app).patch(`/api/sites/${siteA.id}`).set('Cookie', cookie).send({ name: 'pirate' });
  assert.equal(p.status, 403);
  p = await request(app).patch(`/api/sites/${siteA.id}`).set('Cookie', cookie).set('X-Requested-With', 'XMLHttpRequest').send({ name: 'renommé' });
  assert.equal(p.status, 200);
  assert.equal(p.body.name, 'renommé');
});

test('erreurs : toujours au format { succes: false, message }', async () => {
  for (const r of [
    await request(app).get('/api/sites/inconnu').set(auth(tokenA)),
    await request(app).get('/api/route-qui-n-existe-pas'),
    await request(app).post('/api/sites').set(auth(tokenA)).send({})
  ]) {
    assert.equal(r.body.succes, false);
    assert.equal(typeof r.body.message, 'string');
  }
});

test('panne puis reprise : incident ouvert puis clos, un e-mail à chaque fois', async () => {
  autoriserLocal(true);
  // Un petit serveur dont on contrôle la réponse (200 ou 503)
  let enPanne = false;
  const serveur = http.createServer((req, res) => { res.statusCode = enPanne ? 503 : 200; res.end(); });
  await new Promise(r => serveur.listen(0, '127.0.0.1', r));
  try {
    const url = `http://127.0.0.1:${serveur.address().port}/`;
    const site = (await request(app).post('/api/sites').set(auth(tokenA)).send({ name: 'Boutique', url })).body;
    boiteTest.length = 0;

    enPanne = true;
    let check = await request(app).post(`/api/sites/${site.id}/checks/run`).set(auth(tokenA));
    assert.equal(check.body.success, false);
    let incidents = (await request(app).get('/api/incidents?status=ongoing').set(auth(tokenA))).body.filter(i => i.siteId === site.id);
    assert.equal(incidents.length, 1, 'incident ouvert');
    assert.equal(incidents[0].errorCode, 'HTTP_503');
    assert.match(dernierEmail().subject, /Panne : Boutique/);
    assert.equal(dernierEmail().to, A.email.toLowerCase());

    enPanne = false;
    check = await request(app).post(`/api/sites/${site.id}/checks/run`).set(auth(tokenA));
    assert.equal(check.body.success, true);
    const detail = (await request(app).get(`/api/incidents/${incidents[0].id}`).set(auth(tokenA))).body;
    assert.equal(detail.status, 'resolved');
    assert.ok(detail.durationMinutes >= 1);
    assert.match(dernierEmail().subject, /Rétabli : Boutique/);
    assert.equal(boiteTest.length, 2, 'exactement deux alertes');
  } finally {
    serveur.close();
  }
});

test('disponibilité globale : un site en pause n’est pas compté', async () => {
  // B a changé de mot de passe plus haut (ses anciennes sessions sont révoquées)
  tokenB = jetonDe(await request(app).post('/api/connexion').send({ email: B.email, password: 'nouveau-mdp-B2' }));
  const pause = (await request(app).post('/api/sites').set(auth(tokenB)).send({ name: 'pause', url: urlCible })).body;
  await request(app).post('/api/sites').set(auth(tokenB)).send({ name: 'actif', url: urlCible });
  await request(app).patch(`/api/sites/${pause.id}`).set(auth(tokenB)).send({ isEnabled: false });
  stockage.majSite({ ...stockage.trouverSiteParId(pause.id), availability30d: 0 }); // un site en pause avec un mauvais historique

  const resume = (await request(app).get('/api/dashboard/summary').set(auth(tokenB))).body;
  assert.equal(resume.monitoredSitesCount, 1);
  assert.equal(resume.globalAvailability, 100, 'le site en pause ne fait pas baisser la moyenne');
});

test('rétention : les vieux incidents résolus sont supprimés, jamais les incidents en cours', () => {
  const vieux = new Date(Date.now() - 120 * 24 * 3_600_000).toISOString();
  const recent = new Date().toISOString();
  const userId = 'u-retention', siteId = 'site-retention';
  stockage.ajouterClient({ id: userId, email: 'retention@linkpulse.test', name: 'retention' });
  stockage.ajouterSite({ id: siteId, userId, name: 'r', url: 'https://exemple.test/', status: 'online', checkIntervalSeconds: 30, consecutiveFailures: 0, isEnabled: false });
  stockage.ajouterIncident({ id: 'INC-VIEUX', siteId, userId, status: 'resolved', startedAt: vieux, endedAt: vieux });
  stockage.ajouterIncident({ id: 'INC-VIEUX-EN-COURS', siteId, userId, status: 'ongoing', startedAt: vieux, endedAt: null });
  stockage.ajouterIncident({ id: 'INC-RECENT', siteId, userId, status: 'resolved', startedAt: recent, endedAt: recent });
  assert.equal(purgerIncidents(), 1);
  const restants = stockage.listerIncidents(userId).map(i => i.id).sort();
  assert.deepEqual(restants, ['INC-RECENT', 'INC-VIEUX-EN-COURS']);
});

test('DNS rebinding : l’adresse est revérifiée au moment de la connexion', async () => {
  autoriserLocal(false);
  const resoudre = (hote, options = {}) => new Promise(resolve =>
    lookupSecurise(hote, options, (err, adresse) => resolve({ err, adresse })));

  const local = await resoudre('localhost');
  assert.ok(local.err, 'localhost refusé à la connexion');
  assert.equal(local.err.name, 'CibleInterdite');
  const tout = await resoudre('localhost', { all: true });
  assert.ok(tout.err, 'refusé aussi en mode all: true');

  autoriserLocal(true);
  const autorise = await resoudre('localhost');
  assert.equal(autorise.err, null);
  assert.ok(autorise.adresse);
});

test('inscriptions simultanées avec le même e-mail : un seul compte créé', async () => {
  const compte = { email: 'course@linkpulse.test', password: 'motdepasse-C1' };
  const reponses = await Promise.all([1, 2, 3].map(() => request(app).post('/api/inscription').send(compte)));
  assert.deepEqual(reponses.map(r => r.status).sort(), [201, 409, 409]);
});

test('suppression d’un site : ses données partent avec lui, le journal reste', async () => {
  autoriserLocal(true);
  const site = (await request(app).post('/api/sites').set(auth(tokenB)).send({ name: 'éphémère', url: urlCible })).body;
  await request(app).post(`/api/diagnostics/sites/${site.id}/run`).set(auth(tokenB));
  const compter = table => lireUn(`SELECT COUNT(*) AS n FROM ${table} WHERE site_id = ?`, site.id).n;
  for (const t of ['checks', 'hourly_stats', 'diagnostics']) assert.equal(compter(t), 1, t);

  assert.equal((await request(app).delete(`/api/sites/${site.id}`).set(auth(tokenA))).status, 404, 'pas le site de A');
  assert.equal((await request(app).delete(`/api/sites/${site.id}`).set(auth(tokenB))).status, 200);
  for (const t of ['checks', 'hourly_stats', 'diagnostics', 'incidents']) assert.equal(compter(t), 0, t);
  const journal = (await request(app).get('/api/dashboard/events').set(auth(tokenB))).body;
  assert.ok(journal.some(e => e.siteName === 'éphémère'));
});

test('rétention : 200 contrôles par site et 60 événements par utilisateur, les plus récents', () => {
  const userId = 'u-retention', siteId = 'site-retention';
  transaction(() => {
    for (let i = 1; i <= 205; i++) stockage.ajouterCheck({ id: `c${i}`, siteId, checkedAt: new Date().toISOString(), success: true });
    for (let i = 1; i <= 65; i++) stockage.ajouterEvenement({ id: `e${i}`, userId, timestamp: new Date().toISOString() });
  });
  const checks = stockage.listerChecks(siteId);
  assert.deepEqual([checks.length, checks[0].id, checks.at(-1).id], [200, 'c205', 'c6']);
  const evts = stockage.listerEvenements(userId);
  assert.deepEqual([evts.length, evts[0].id, evts.at(-1).id], [60, 'e65', 'e6']);
});

test('transaction : une erreur annule tout, y compris les e-mails prévus', () => {
  let envoye = false;
  assert.throws(() => transaction(() => {
    stockage.ajouterClient({ id: 'u-annule', email: 'annule@linkpulse.test', name: 'x' });
    apresCommit(() => { envoye = true; });
    throw new Error('panne');
  }), /panne/);
  assert.equal(stockage.trouverClientParId('u-annule'), null);
  assert.equal(envoye, false);
});
