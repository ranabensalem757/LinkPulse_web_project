'use strict';
// SÉCURITÉ DES CIBLES (anti-SSRF)
// Une URL surveillée ne doit jamais viser le réseau interne du serveur.
//
// Deux barrières :
//  1. validerCible() refuse les URL dont l'adresse résolue est privée (message clair à l'ajout) ;
//  2. lookupSecurise() est utilisé AU MOMENT DE LA CONNEXION (HTTP et TLS) : l'adresse réellement
//     contactée est revérifiée. Cela bloque le « DNS rebinding » (un DNS qui répond une adresse
//     publique à la validation, puis 127.0.0.1 au moment de la requête).
const net = require('net');
const dns = require('dns');
const { autoriserCiblesPrivees } = require('./config');

function estIpPrivee(adresse) {
  let ip = String(adresse).toLowerCase();
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 192 && b === 0)
      || (a === 198 && (b === 18 || b === 19))
      || a >= 224;
  }
  if (net.isIPv6(ip)) {
    return ip === '::1' || ip === '::' || /^f[cd]/.test(ip) || /^fe[89ab]/.test(ip) || ip.startsWith('ff');
  }
  return true;
}

class CibleInterdite extends Error {
  constructor(message) {
    super(message);
    this.name = 'CibleInterdite';
  }
}

const MESSAGE_PRIVE = 'Adresse non autorisée (localhost ou réseau privé).';

/**
 * Remplace dns.lookup pour http.request / tls.connect : résout le nom puis refuse
 * toute adresse privée. Compatible avec les deux formes d'appel de Node (all: true ou non).
 */
function lookupSecurise(hostname, options, callback) {
  if (typeof options === 'function') { callback = options; options = {}; }
  const opts = typeof options === 'number' ? { family: options } : { ...options };
  dns.lookup(hostname, { ...opts, all: true }, (err, adresses) => {
    if (err) return callback(err);
    if (!autoriserCiblesPrivees() && adresses.some(a => estIpPrivee(a.address))) {
      return callback(new CibleInterdite(MESSAGE_PRIVE));
    }
    if (opts.all) return callback(null, adresses);
    const premiere = adresses[0];
    if (!premiere) return callback(Object.assign(new Error(`Aucune adresse pour ${hostname}`), { code: 'ENOTFOUND' }));
    callback(null, premiere.address, premiere.family);
  });
}

/** Valide l'URL (schéma, identifiants, adresse résolue). Retourne l'objet URL ou lève CibleInterdite. */
async function validerCible(rawUrl) {
  let u;
  try { u = new URL(rawUrl); } catch { throw new CibleInterdite('URL invalide.'); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new CibleInterdite('Seules les URL http:// et https:// sont acceptées.');
  if (u.username || u.password) throw new CibleInterdite("L'URL ne doit pas contenir d'identifiants.");

  const hote = u.hostname.replace(/^\[|\]$/g, '');
  let adresses;
  try {
    adresses = net.isIP(hote) ? [{ address: hote }] : await dns.promises.lookup(hote, { all: true });
  } catch {
    return u; // DNS en échec : la sonde le signalera comme DNS_RESOLUTION_FAILED
  }
  if (!autoriserCiblesPrivees() && adresses.some(a => estIpPrivee(a.address))) {
    throw new CibleInterdite(MESSAGE_PRIVE);
  }
  return u;
}

module.exports = { estIpPrivee, CibleInterdite, lookupSecurise, validerCible };
