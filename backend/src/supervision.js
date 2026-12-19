'use strict';
// LOGIQUE DE SUPERVISION : application des résultats de sonde, incidents, alertes, cycle
const crypto = require('crypto');
const { performance } = require('perf_hooks');
const {
  INTERVALLE_DEFAUT_S, MS_30_JOURS, MS_JOUR,
  ECHECS_AVANT_INCIDENT, RETENTION_INCIDENTS_MS, MAX_INCIDENTS_RESOLUS_PAR_UTILISATEUR, ALERTE_TLS_JOURS
} = require('./config');
const { transaction, apresCommit } = require('./db');
const stockage = require('./stockage');
const { enregistrerStat, disponibilite } = require('./stats');
const { executerSondeReelle } = require('./sonde');
const { envoyerAlerte } = require('./mail');

const nouvelId = prefix => `${prefix}-${crypto.randomUUID()}`;

const ajouterEvenement = evt => stockage.ajouterEvenement({ id: nouvelId('evt'), ...evt });

function alerter(site, sujet, lignes) {
  apresCommit(() => void envoyerAlerte(stockage.trouverClientParId(site.userId), { sujet, lignes }));
}

/** Certificat qui expire bientôt : un événement + un e-mail, une seule fois par certificat. */
function verifierExpirationTls(site, sonde, maintenant) {
  if (!sonde.tlsExpiry || site.tlsAlerteEnvoyeePour === sonde.tlsExpiry) return;
  const joursRestants = Math.floor((Date.parse(sonde.tlsExpiry) - Date.now()) / MS_JOUR);
  if (joursRestants > ALERTE_TLS_JOURS) return;

  site.tlsAlerteEnvoyeePour = sonde.tlsExpiry;
  const message = joursRestants < 0
    ? `Le certificat HTTPS de ${site.name} a expiré.`
    : `Le certificat HTTPS de ${site.name} expire dans ${joursRestants} jour(s).`;
  ajouterEvenement({ timestamp: maintenant, type: 'ssl_expiring', message, siteName: site.name, severity: 'warning', userId: site.userId });
  alerter(site, `Certificat bientôt expiré : ${site.name}`, [message, `Site : ${site.url}`, `Date d'expiration : ${new Date(sonde.tlsExpiry).toLocaleDateString('fr-FR')}`]);
}

/**
 * Enregistre le résultat d'une sonde : contrôle, statistiques, état du site, incident, événements.
 * Tout est écrit dans une seule transaction. `site` doit venir d'être relu en base (après la
 * sonde, pas avant) ; l'objet reçu est aussi mis à jour pour que l'appelant puisse le renvoyer.
 */
const appliquerResultatSonde = (...args) => transaction(() => appliquer(...args));

function appliquer(site, sonde, sourceProbe, ouvrirDesPremierEchec = false) {
  const maintenant = new Date().toISOString();
  site.lastCheckedAt = maintenant;
  site.responseTimeMs = sonde.httpResponseTimeMs || 0;
  site.lastHttpStatus = sonde.httpStatus ?? null;
  const majStatut = statut => { if (site.isEnabled) site.status = statut; };

  const check = {
    id: nouvelId('chk'),
    siteId: site.id,
    checkedAt: maintenant,
    success: sonde.success,
    httpStatus: sonde.httpStatus,
    responseTimeMs: sonde.httpResponseTimeMs,
    probe: sourceProbe,
    result: sonde.result,
    tlsExpiry: sonde.tlsExpiry
  };

  stockage.ajouterCheck(check);
  enregistrerStat(site.id, check);
  site.availability30d = disponibilite(site.id, MS_30_JOURS);
  verifierExpirationTls(site, sonde, maintenant);

  const incidentActif = stockage.trouverIncidentEnCours(site.id);

  if (sonde.success) {
    majStatut('online');
    site.consecutiveFailures = 0;

    if (incidentActif) {
      incidentActif.status = 'resolved';
      incidentActif.endedAt = maintenant;
      incidentActif.durationMinutes = Math.max(1, Math.round((Date.now() - new Date(incidentActif.startedAt).getTime()) / 60_000));
      const resume = `Reprise confirmée (HTTP ${sonde.httpStatus} en ${sonde.httpResponseTimeMs} ms).`;
      stockage.majIncident(incidentActif);
      stockage.ajouterPreuve(incidentActif.id, { id: nouvelId('ev'), eventTime: maintenant, evidenceType: 'incident_closed', summary: resume, httpStatus: sonde.httpStatus, responseTimeMs: sonde.httpResponseTimeMs, probe: sourceProbe });
      ajouterEvenement({ timestamp: maintenant, type: 'incident_closed', message: `Incident clôturé après reprise de ${site.name}.`, siteName: site.name, severity: 'success', userId: site.userId });
      alerter(site, `Rétabli : ${site.name}`, [`${site.name} répond de nouveau.`, resume, `Durée de la panne : ${incidentActif.durationMinutes} min.`]);
    }
  } else {
    site.consecutiveFailures = (site.consecutiveFailures || 0) + 1;
    const seuilAtteint = ouvrirDesPremierEchec || site.consecutiveFailures >= ECHECS_AVANT_INCIDENT;

    if (seuilAtteint) {
      majStatut('offline');
      const motif = sonde.errorCategory || sonde.result;
      if (!incidentActif) {
        const incident = {
          id: `INC-${new Date().getFullYear()}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
          siteId: site.id,
          userId: site.userId,
          siteName: site.name,
          siteUrl: site.url,
          type: sonde.result === 'dns_error' ? 'dns_error' : 'unavailable',
          severity: 'critical',
          status: 'ongoing',
          errorCode: motif || 'HTTP_ERROR',
          region: site.region,
          startedAt: maintenant,
          lastSeenAt: maintenant,
          endedAt: null,
          durationMinutes: null,
          summary: ouvrirDesPremierEchec ? `Échec immédiat détecté (${motif}).` : `${ECHECS_AVANT_INCIDENT} échecs consécutifs détectés (${motif}).`
        };
        stockage.ajouterIncident(incident);
        stockage.ajouterPreuve(incident.id, { id: nouvelId('ev'), eventTime: maintenant, evidenceType: 'incident_opened', summary: `Anomalie confirmée : ${motif}.`, httpStatus: sonde.httpStatus, responseTimeMs: sonde.httpResponseTimeMs, probe: sourceProbe });
        ajouterEvenement({ timestamp: maintenant, type: 'incident_opened', message: `Incident ouvert sur ${site.name} (${motif}).`, siteName: site.name, severity: 'critical', userId: site.userId });
        alerter(site, `Panne : ${site.name}`, [`${site.name} ne répond plus.`, `Cause détectée : ${motif}.`, `Site : ${site.url}`, 'Vous recevrez un e-mail dès son retour.']);
        purgerIncidents(site.userId);
      } else {
        incidentActif.lastSeenAt = maintenant;
        stockage.majIncident(incidentActif);
      }
    }
  }
  stockage.majSite(site);
  return check;
}

/**
 * Les incidents résolus ne s'accumulent plus indéfiniment : 90 jours maximum,
 * et au plus 200 par utilisateur. Les incidents en cours ne sont jamais supprimés.
 */
function purgerIncidents(userId = null) {
  return stockage.supprimerIncidentsResolus({
    avant: new Date(Date.now() - RETENTION_INCIDENTS_MS).toISOString(),
    maxParUtilisateur: MAX_INCIDENTS_RESOLUS_PAR_UTILISATEUR,
    userId
  });
}

async function executerParLots(elements, tailleLot, fn) {
  const resultats = [];
  for (let i = 0; i < elements.length; i += tailleLot) {
    resultats.push(...await Promise.allSettled(elements.slice(i, i + tailleLot).map(fn)));
  }
  return resultats;
}

let cycleEnCours = false;
async function executerCycleParallele(forcerTous = false) {
  if (cycleEnCours) return;
  cycleEnCours = true;
  try {
    const aVerifier = stockage.listerSitesActifs().filter(site => {
      if (forcerTous || site.status === 'unknown') return true;
      const dernier = site.lastCheckedAt ? new Date(site.lastCheckedAt).getTime() : 0;
      return Date.now() - dernier >= (site.checkIntervalSeconds || INTERVALLE_DEFAUT_S) * 1000;
    });
    if (!aVerifier.length) return;

    const debutCycle = performance.now();
    const resultats = await executerParLots(aVerifier, 20, async site => ({ siteId: site.id, sonde: await executerSondeReelle(site) }));

    // Pendant les sondes, l'utilisateur a pu supprimer ou mettre en pause un site :
    // on relit donc chaque site en base avant d'appliquer le résultat.
    for (const r of resultats) {
      if (r.status !== 'fulfilled') continue;
      const site = stockage.trouverSiteParId(r.value.siteId);
      if (site && site.isEnabled) appliquerResultatSonde(site, r.value.sonde, 'Tunis · Auto', false);
    }
    console.log(`⚡ Cycle parallèle : ${aVerifier.length} site(s) en ${Math.round(performance.now() - debutCycle)} ms`);
  } catch (e) {
    console.error('Cycle de supervision :', e);
  } finally {
    cycleEnCours = false;
  }
}

module.exports = {
  nouvelId,
  ajouterEvenement,
  appliquerResultatSonde,
  purgerIncidents,
  executerCycleParallele
};
