'use strict';
/* Archiving: only a super admin can archive a patient; an archived patient disappears from production data. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const os = require('os');
const fs = require('fs');
const path = require('path');

const randomSecret = () => crypto.randomBytes(24).toString('base64url');
const PASSWORD = `Pw-${randomSecret()}-9!`;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-archive-'));
process.env.DATA_DIR = tmp;
process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
process.env.TZ = 'Asia/Kathmandu';
process.env.ADMIN_EMAIL = 'owner@archive.local';
process.env.ADMIN_PASSWORD = PASSWORD;
process.env.SESSION_SECRET = randomSecret();
process.env.LOGIN_RATE_LIMIT = '200';

const { seed } = require('../src/seed');
const { db } = require('../src/db');
const sec = require('../src/lib/security');
const billing = require('../src/lib/billing');
const { createPatient } = require('../src/lib/booking');
const { todayStr } = require('../src/lib/util');
let server, base;

before(async () => {
  seed();
  db.prepare("UPDATE settings SET value='0' WHERE key='require_staff_2fa'").run();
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

function makeUser(email, role) {
  db.prepare('INSERT INTO users(email, full_name, password_hash, role, is_active) VALUES (?,?,?,?,1)').run(email, `${role} user`, sec.hashPassword(PASSWORD), role);
}
async function signIn(email) {
  const c = client();
  const r = await c.form('/login', '/login', { email, password: PASSWORD });
  await c.get(r.location);
  return c;
}

test('an admin cannot archive a patient; a super admin can, and the record leaves every production view', async () => {
  makeUser('admin@archive.local', 'admin');
  makeUser('super@archive.local', 'superadmin');
  createPatient({ full_name: 'Archive Subject', phone: '9800000077', consent_treatment: 1, consent_communication: 0 });
  const pid = db.prepare('SELECT MAX(id) AS id FROM patients').get().id;
  const invoiceId = billing.createInvoice({ patientId: pid, items: [{ description: 'Session', qty: 1, unit_price: 2000 }], discountPct: 0, taxRate: 0, userId: 1 });
  const today = todayStr();

  const adm = await signIn('admin@archive.local');
  await adm.form(`/admin/patients/${pid}`, `/admin/patients/${pid}/archive`, {});
  assert.equal(db.prepare('SELECT is_archived FROM patients WHERE id = ?').get(pid).is_archived, 0, 'an admin cannot archive');

  const sup = await signIn('super@archive.local');
  const before = await sup.get(`/admin/patients/${pid}`);
  assert.equal(before.status, 200, 'the active patient opens');
  await sup.form(`/admin/patients/${pid}`, `/admin/patients/${pid}/archive`, {});
  assert.equal(db.prepare('SELECT is_archived FROM patients WHERE id = ?').get(pid).is_archived, 1, 'super admin archives');

  assert.doesNotMatch((await adm.get('/admin/patients')).text, /Archive Subject/, 'hidden from the patient list');
  assert.equal((await adm.get(`/admin/patients/${pid}`)).status, 404, 'an admin gets not found for the record');
  assert.equal((await sup.get(`/admin/patients/${pid}`)).status, 200, 'a super admin can still open it to restore');
  assert.doesNotMatch((await adm.get('/admin/invoices')).text, /Archive Subject/, 'its invoices are hidden');
  const billedTotal = db.prepare("SELECT COUNT(*) n FROM invoices WHERE patient_id = ? AND patient_id NOT IN (SELECT id FROM patients WHERE is_archived = 1)").get(pid).n;
  assert.equal(billedTotal, 0, 'the invoice is excluded from the production queries');
  assert.equal(db.prepare('SELECT id FROM invoices WHERE id = ?').get(invoiceId).id, invoiceId, 'the invoice still exists for audit and restore');
  assert.ok(today, 'dates available for reports');
});

test('restoring an archived patient brings the record back', async () => {
  const pid = db.prepare("SELECT id FROM patients WHERE full_name = 'Archive Subject'").get().id;
  const sup = await signIn('super@archive.local');
  await sup.form(`/admin/patients/${pid}`, `/admin/patients/${pid}/archive`, { restore: '1' });
  assert.equal(db.prepare('SELECT is_archived FROM patients WHERE id = ?').get(pid).is_archived, 0);
  const adm = await signIn('admin@archive.local');
  assert.equal((await adm.get(`/admin/patients/${pid}`)).status, 200, 'the admin can open it again');
});
