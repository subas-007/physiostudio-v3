'use strict';
/* Email and WhatsApp settings: saved by a super admin, secrets encrypted, .env as fallback, admins refused. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const os = require('os');
const fs = require('fs');
const path = require('path');

const randomSecret = () => crypto.randomBytes(24).toString('base64url');
const PASSWORD = `Pw-${randomSecret()}-9!`;
const SMTP_SECRET = `smtp-${randomSecret()}`;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-channels-'));
process.env.DATA_DIR = tmp;
process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
process.env.TZ = 'Asia/Kathmandu';
process.env.ADMIN_EMAIL = 'owner@channels.local';
process.env.ADMIN_PASSWORD = PASSWORD;
process.env.SESSION_SECRET = randomSecret();
process.env.APP_ENCRYPTION_KEY = randomSecret();
process.env.LOGIN_RATE_LIMIT = '200';
process.env.SMTP_HOST = 'env-smtp.local'; // fallback value, used until a super admin saves one

const { seed } = require('../src/seed');
const { db, getSetting } = require('../src/db');
const sec = require('../src/lib/security');
const channels = require('../src/lib/channels');
let server, base;

before(async () => {
  seed();
  db.prepare("UPDATE settings SET value='0' WHERE key='require_staff_2fa'").run();
  db.prepare('INSERT INTO users(email, full_name, password_hash, role) VALUES (?,?,?,?)').run('admin@channels.local', 'Admin', sec.hashPassword(PASSWORD), 'admin');
  db.prepare('INSERT INTO users(email, full_name, password_hash, role) VALUES (?,?,?,?)').run('super@channels.local', 'Super', sec.hashPassword(PASSWORD), 'superadmin');
  const app = require('../src/server');
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

function client() {
  const jar = {};
  async function req(method, url, body) {
    const headers = { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') };
    let payload;
    if (body) { headers['content-type'] = 'application/x-www-form-urlencoded'; payload = new URLSearchParams(body).toString(); }
    const r = await fetch(base + url, { method, headers, body: payload, redirect: 'manual' });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
    return { status: r.status, location: r.headers.get('location'), text: await r.text() };
  }
  const csrfFrom = (html) => (html.match(/name="_csrf" value="([^"]+)"/) || [])[1];
  return {
    get: (u) => req('GET', u),
    async form(pageUrl, postUrl, body) {
      const page = await req('GET', pageUrl);
      return req('POST', postUrl, { _csrf: csrfFrom(page.text), ...body });
    },
  };
}
async function signIn(email) {
  const c = client();
  const r = await c.form('/login', '/login', { email, password: PASSWORD });
  await c.get(r.location);
  return c;
}

test('a super admin saves email and WhatsApp settings; secrets are encrypted and the .env value is the fallback', async () => {
  assert.equal(channels.value('smtp_host'), 'env-smtp.local', 'before any save, .env is used');
  const sup = await signIn('super@channels.local');
  await sup.form('/admin/settings', '/admin/settings/channels', { smtp_host: 'smtp.saved.local', smtp_port: '587', smtp_user: 'mailer', smtp_pass: SMTP_SECRET, whatsapp_provider: 'twilio', twilio_account_sid: 'AC-test', twilio_auth_token: 'tw-' + randomSecret() });
  assert.equal(channels.value('smtp_host'), 'smtp.saved.local', 'the saved host is used');
  assert.equal(channels.value('smtp_pass'), SMTP_SECRET, 'the saved secret is readable by the app');
  const stored = getSetting('ch_smtp_pass', '');
  assert.match(stored, /^v1:/, 'the secret is encrypted at rest');
  assert.ok(!stored.includes(SMTP_SECRET), 'the plain secret is not in the database');
});

test('a blank secret keeps the saved one; an admin cannot change these settings', async () => {
  const sup = await signIn('super@channels.local');
  await sup.form('/admin/settings', '/admin/settings/channels', { smtp_host: 'smtp.saved.local', smtp_pass: '' });
  assert.equal(channels.value('smtp_pass'), SMTP_SECRET, 'a blank password field keeps the saved password');

  const adm = await signIn('admin@channels.local');
  await adm.form('/admin/settings', '/admin/settings/channels', { smtp_host: 'hacked.local' });
  assert.equal(channels.value('smtp_host'), 'smtp.saved.local', 'an admin cannot change the mail server');
});

test('the settings page shows whether a secret is saved, never its value', async () => {
  const sup = await signIn('super@channels.local');
  const page = await sup.get('/admin/settings');
  assert.match(page.text, /name="smtp_pass"/, 'the password field exists for a super admin');
  assert.ok(!page.text.includes(SMTP_SECRET), 'the saved password is never rendered');
  const adm = await signIn('admin@channels.local');
  assert.doesNotMatch((await adm.get('/admin/settings')).text, /name="smtp_pass"/, 'admins do not see the channel form');
});
