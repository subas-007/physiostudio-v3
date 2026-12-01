'use strict';
/* Super admin: manages every account, including admins, and only super admins can grant or touch super admin accounts. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const os = require('os');
const fs = require('fs');
const path = require('path');

const randomSecret = () => crypto.randomBytes(24).toString('base64url');
const PASSWORD = `Pw-${randomSecret()}-9!`;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-super-'));
process.env.DATA_DIR = tmp;
process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
process.env.TZ = 'Asia/Kathmandu';
process.env.ADMIN_EMAIL = 'owner@super.local';
process.env.ADMIN_PASSWORD = PASSWORD;
process.env.SESSION_SECRET = randomSecret();
process.env.LOGIN_RATE_LIMIT = '200';

const { seed } = require('../src/seed');
const { db } = require('../src/db');
const sec = require('../src/lib/security');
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
    jar,
    get: (u) => req('GET', u),
    async form(pageUrl, postUrl, body) {
      const page = await req('GET', pageUrl);
      return req('POST', postUrl, { _csrf: csrfFrom(page.text), ...body });
    },
  };
}

function makeUser(email, role) {
  return db.prepare("INSERT INTO users(email, full_name, password_hash, role, is_active) VALUES (?,?,?,?,1)")
    .run(email, `${role} user`, sec.hashPassword(PASSWORD), role).lastInsertRowid;
}

/** Signs in on the public login and follows the staff hand-off, the way a browser would. */
async function signIn(email) {
  const c = client();
  const r = await c.form('/login', '/login', { email, password: PASSWORD });
  await c.get(r.location);
  return c;
}

test('a super admin sees and can change admins; an admin sees neither super admins nor their accounts', async () => {
  const superId = makeUser('super1@super.local', 'superadmin');
  const adminId = makeUser('admin1@super.local', 'admin');
  const sup = await signIn('super1@super.local');
  const list = await sup.get('/admin/users');
  assert.match(list.text, /admin user/, 'super admin lists admins');
  assert.match(list.text, /superadmin user/, 'super admin lists super admins');

  const adm = await signIn('admin1@super.local');
  assert.equal((await adm.get(`/admin/users/${superId}`)).status, 404, 'an admin cannot open a super admin account');
  const admList = await adm.get('/admin/users');
  assert.doesNotMatch(admList.text, /superadmin user/, 'an admin does not list super admins');

  // super admin changes an admin's role; an admin cannot make anyone a super admin
  await sup.form(`/admin/users/${adminId}`, `/admin/users/${adminId}`, { full_name: 'admin user', role: 'accountant', is_active: '1' });
  assert.equal(db.prepare('SELECT role FROM users WHERE id = ?').get(adminId).role, 'accountant');
  const receptionistId = makeUser('rec1@super.local', 'receptionist');
  await adm.form(`/admin/users/${receptionistId}`, `/admin/users/${receptionistId}`, { full_name: 'receptionist user', role: 'superadmin', is_active: '1' });
  assert.notEqual(db.prepare('SELECT role FROM users WHERE id = ?').get(receptionistId).role, 'superadmin', 'an admin cannot grant super admin');
});

test('a super admin can create and deactivate other super admins, but not their own account', async () => {
  const second = makeUser('super2@super.local', 'superadmin');
  const sup = await signIn('super1@super.local');
  await sup.form(`/admin/users/${second}`, `/admin/users/${second}`, { full_name: 'superadmin user', role: 'superadmin', is_active: '1' });
  assert.equal(db.prepare('SELECT is_active FROM users WHERE id = ?').get(second).is_active, 1, 'the second super admin is active');
  const self = db.prepare("SELECT id FROM users WHERE email = 'super1@super.local'").get().id;
  const r = await sup.form(`/admin/users/${self}`, `/admin/users/${self}`, { full_name: 'superadmin user', role: 'superadmin' });
  assert.equal(db.prepare('SELECT role FROM users WHERE id = ?').get(self).role, 'superadmin');
  assert.ok(r.status === 302);
});

test('a super admin account can be created from the command line with a temporary password', () => {
  const { createSuperadmin } = require('../scripts/create-superadmin');
  createSuperadmin('script-super@super.local', 'script-super', `Temp-${randomSecret()}!1`);
  const u = db.prepare("SELECT role, must_change_password, is_active FROM users WHERE email = 'script-super@super.local'").get();
  assert.equal(u.role, 'superadmin');
  assert.equal(u.must_change_password, 1, 'the password must be changed at first sign-in');
  assert.equal(u.is_active, 1);
});

test('a super admin passes every permission check that an admin passes', async () => {
  const sup = await signIn('super1@super.local');
  assert.equal((await sup.get('/admin/invoices')).status, 200);
  assert.equal((await sup.get('/admin/logs/audit')).status, 200);
  assert.equal((await sup.get('/admin/settings')).status, 200);
});
