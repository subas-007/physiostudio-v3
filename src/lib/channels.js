'use strict';
/**
 * Email and WhatsApp credentials. A super admin saves them on the Settings page. Secrets are stored encrypted
 * (AES-256-GCM, key from APP_ENCRYPTION_KEY) and are never shown again. A field that was never saved falls back to .env.
 */
const { getSetting, setSetting } = require('../db');
const sec = require('./security');

const FIELDS = {
  smtp_host: 'SMTP_HOST', smtp_port: 'SMTP_PORT', smtp_secure: 'SMTP_SECURE', smtp_user: 'SMTP_USER', smtp_pass: 'SMTP_PASS',
  mail_from: 'MAIL_FROM', clinic_notify_email: 'CLINIC_NOTIFY_EMAIL',
  whatsapp_provider: 'WHATSAPP_PROVIDER', meta_wa_phone_number_id: 'META_WA_PHONE_NUMBER_ID', meta_wa_token: 'META_WA_TOKEN',
  meta_graph_version: 'META_GRAPH_VERSION', wa_template_lang: 'WA_TEMPLATE_LANG',
  wa_template_confirmed: 'WA_TEMPLATE_CONFIRMED', wa_template_reminder_24h: 'WA_TEMPLATE_REMINDER_24H',
  wa_template_reminder_2h: 'WA_TEMPLATE_REMINDER_2H', wa_template_rescheduled: 'WA_TEMPLATE_RESCHEDULED',
  wa_template_cancelled: 'WA_TEMPLATE_CANCELLED', wa_template_booking_received: 'WA_TEMPLATE_BOOKING_RECEIVED',
  twilio_account_sid: 'TWILIO_ACCOUNT_SID', twilio_auth_token: 'TWILIO_AUTH_TOKEN', twilio_whatsapp_from: 'TWILIO_WHATSAPP_FROM',
};
const SECRETS = new Set(['smtp_pass', 'meta_wa_token', 'twilio_auth_token']);

/** The value in use: the saved one first, then the .env fallback. */
function value(field) {
  const saved = getSetting(`ch_${field}`, '');
  if (saved) return (SECRETS.has(field) ? sec.readSecret(saved) : saved) || '';
  return process.env[FIELDS[field]] || '';
}

/** Every field, as the sending code reads them. */
function cfg() {
  return Object.fromEntries(Object.keys(FIELDS).map((field) => [field, value(field)]));
}

/** Saves one field. A blank secret keeps the stored one; a blank plain field falls back to .env. */
function save(field, raw) {
  const v = String(raw ?? '').trim();
  if (SECRETS.has(field)) {
    if (v) setSetting(`ch_${field}`, sec.encrypt(v));
    return;
  }
  setSetting(`ch_${field}`, v);
}

module.exports = { FIELDS, SECRETS, value, cfg, save };
