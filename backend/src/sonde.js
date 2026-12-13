'use strict';
// MOTEUR DE SONDE : DNS chronométré + certificat TLS + HTTP HEAD (repli GET)
const net = require('net');
const http = require('http');
const https = require('https');
const tls = require('tls');
const dns = require('dns').promises;
const { performance } = require('perf_hooks');
const { DELAI_SONDE_MS, MAX_REDIRECTIONS } = require('./config');
const { CibleInterdite, lookupSecurise, validerCible } = require('./securite-cible');

function verifierCertificatTls(hostname, port) {
  return new Promise(resolve => {
    const options = { host: hostname, port, timeout: 4000, lookup: lookupSecurise };
    if (!net.isIP(hostname)) options.servername = hostname;
    const socket = tls.connect(options, () => {
      const cert = socket.getPeerCertificate();
      socket.end();
      if (cert && cert.valid_to) {
        const exp = new Date(cert.valid_to);
        resolve({ valid: exp.getTime() > Date.now(), expiry: exp.toISOString() });
      } else {
        resolve({ valid: null, expiry: null });
      }
    });
    socket.on('error', () => resolve({ valid: false, expiry: null }));
    socket.on('timeout', () => { socket.destroy(); resolve({ valid: false, expiry: null }); });
  });
}

/** Une requête HTTP(S) sans suivre les redirections ; l'adresse contactée passe par lookupSecurise. */
function requeteHttp(url, methode, signal) {
  return new Promise((resolve, reject) => {
    const module = url.protocol === 'https:' ? https : http;
    const req = module.request(url, {
      method: methode,
      headers: { 'User-Agent': 'LinkPulse-Monitor/1.0' },
      lookup: lookupSecurise,
      agent: false,
      signal
    }, res => {
      const reponse = { status: res.statusCode, location: res.headers.location };
      res.destroy(); // seul le code de statut nous intéresse
      resolve(reponse);
    });
    req.on('error', reject);
    req.end();
  });
}

/** HEAD ou GET en suivant manuellement les redirections, chaque saut étant revalidé. */
async function requeteSecurisee(urlDepart, methode, signal) {
  let url = new URL(urlDepart);
  for (let saut = 0; saut <= MAX_REDIRECTIONS; saut++) {
    const resp = await requeteHttp(url, methode, signal);
    if (resp.status >= 300 && resp.status < 400 && resp.location) {
      url = await validerCible(new URL(resp.location, url).href);
      continue;
    }
    return resp;
  }
  const err = new Error('Trop de redirections');
  err.name = 'TooManyRedirects';
  throw err;
}

const estOk = status => status >= 200 && status < 300;

async function executerSondeReelle(site) {
  const base = { dnsResolved: false, dnsLatencyMs: null, httpStatus: null, httpResponseTimeMs: null, tlsValid: null, tlsExpiry: null, success: false, result: 'ok', errorCategory: null, methodeUtilisee: 'HEAD' };

  let urlObj;
  try {
    urlObj = await validerCible(site.url);
  } catch (e) {
    if (e instanceof CibleInterdite) return { ...base, result: 'blocked', errorCategory: 'TARGET_NOT_ALLOWED' };
    return { ...base, result: 'http_error', errorCategory: 'INVALID_URL' };
  }

  const debutDns = performance.now();
  const hote = urlObj.hostname.replace(/^\[|\]$/g, '');
  try {
    if (!net.isIP(hote)) await dns.lookup(hote);
    base.dnsResolved = true;
    base.dnsLatencyMs = Math.max(1, Math.round(performance.now() - debutDns));
  } catch {
    return { ...base, result: 'dns_error', errorCategory: 'DNS_RESOLUTION_FAILED' };
  }

  if (urlObj.protocol === 'https:') {
    const tlsInfo = await verifierCertificatTls(hote, Number(urlObj.port) || 443);
    base.tlsValid = tlsInfo.valid;
    base.tlsExpiry = tlsInfo.expiry;
  }

  const signal = AbortSignal.timeout(DELAI_SONDE_MS);
  const debut = performance.now();
  try {
    let resp = await requeteSecurisee(urlObj.href, 'HEAD', signal);
    let debutMesure = debut;
    if (resp.status === 405 || resp.status === 501) {
      base.methodeUtilisee = 'GET';
      debutMesure = performance.now();
      resp = await requeteSecurisee(urlObj.href, 'GET', signal);
    }
    base.httpResponseTimeMs = Math.max(1, Math.round(performance.now() - debutMesure));
    base.httpStatus = resp.status;
    base.success = estOk(resp.status);
    base.result = base.success ? 'ok' : 'http_error';
    if (!base.success) base.errorCategory = `HTTP_${resp.status}`;
  } catch (err) {
    base.httpResponseTimeMs = Math.round(performance.now() - debut);
    if (err instanceof CibleInterdite) {
      base.result = 'blocked';
      base.errorCategory = 'TARGET_NOT_ALLOWED';
    } else if (err.name === 'TimeoutError' || err.name === 'AbortError' || err.code === 'ABORT_ERR') {
      base.result = 'timeout';
      base.errorCategory = 'TIMEOUT';
    } else if (err.name === 'TooManyRedirects') {
      base.result = 'http_error';
      base.errorCategory = 'TOO_MANY_REDIRECTS';
    } else {
      base.result = 'http_error';
      base.errorCategory = 'HTTP_ERROR';
    }
  }
  return base;
}

module.exports = { executerSondeReelle };
