'use strict';
// E-MAILS : réinitialisation de mot de passe + alertes (incident, reprise, certificat)
const nodemailer = require('nodemailer');
const { EST_TEST, alertesEmailActives } = require('./config');

const EXPEDITEUR = '"LinkPulse" <noreply@linkpulse.app>';

/** En test, chaque e-mail « envoyé » est ajouté ici (les tests le lisent). */
const boiteTest = [];

const echapperHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let transporterPret = null;
async function getTransporter() {
  if (transporterPret) return transporterPret;

  if (EST_TEST || process.env.MAIL_TRANSPORT === 'json') {
    transporterPret = nodemailer.createTransport({ jsonTransport: true });
  } else if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
    transporterPret = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT) || 587,
      secure: process.env.SMTP_SECURE === 'true',
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
    });
    console.log(`📧 E-mail via SMTP réel (${process.env.SMTP_HOST}).`);
  } else {
    const compteTest = await nodemailer.createTestAccount();
    transporterPret = nodemailer.createTransport({
      host: 'smtp.ethereal.email', port: 587, secure: false,
      auth: { user: compteTest.user, pass: compteTest.pass }
    });
    console.log('📧 E-mail via Ethereal (test). URL de prévisualisation affichée après envoi.');
  }
  return transporterPret;
}

async function envoyer({ to, subject, text, html }) {
  const transporter = await getTransporter();
  const info = await transporter.sendMail({ from: EXPEDITEUR, to, subject, text, html });
  if (EST_TEST) {
    boiteTest.push({ to, subject, text });
    return;
  }
  const apercu = nodemailer.getTestMessageUrl(info);
  if (apercu) console.log(`\n📩 Prévisualisation e-mail (Ethereal) : ${apercu}\n`);
  else console.log(`📩 E-mail « ${subject} » envoyé à ${to}.`);
}

function envoyerCodeReset(client, code) {
  const nom = echapperHtml(client.name);
  return envoyer({
    to: client.email,
    subject: 'Code de réinitialisation de votre mot de passe LinkPulse',
    text: `Bonjour ${client.name},\n\nVotre code de réinitialisation est : ${code}\n\nIl est valable 10 minutes et ne peut être utilisé qu'une seule fois.\n\nSi vous n'avez pas demandé cette réinitialisation, ignorez cet e-mail.\n\n— L'équipe LinkPulse`,
    html: `<p>Bonjour <strong>${nom}</strong>,</p><p>Votre code de réinitialisation est : <strong style="font-size:1.5em;letter-spacing:4px">${code}</strong></p><p>Il est valable <strong>10 minutes</strong> et ne peut être utilisé qu'une seule fois.</p><p>Si vous n'avez pas demandé cette réinitialisation, ignorez cet e-mail.</p>`
  });
}

/**
 * Alerte de supervision (incident ouvert / résolu / certificat bientôt expiré).
 * N'attend jamais : une panne SMTP ne doit pas bloquer les sondes.
 */
function envoyerAlerte(client, { sujet, lignes }) {
  if (!client?.email || !alertesEmailActives()) return Promise.resolve();
  const texte = `Bonjour ${client.name},\n\n${lignes.join('\n')}\n\n— LinkPulse\n(Pour couper ces alertes : ALERT_EMAILS=false côté serveur.)`;
  const html = `<p>Bonjour <strong>${echapperHtml(client.name)}</strong>,</p>${lignes.map(l => `<p>${echapperHtml(l)}</p>`).join('')}<p style="color:#888">— LinkPulse</p>`;
  return envoyer({ to: client.email, subject: `[LinkPulse] ${sujet}`, text: texte, html })
    .catch(e => console.error('Alerte e-mail :', e.message));
}

module.exports = { envoyerCodeReset, envoyerAlerte, boiteTest };
