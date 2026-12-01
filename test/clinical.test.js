'use strict';
/* Clinical notes: physio assessment findings, therapist plan, and weekly/monthly progress on the patient record. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const os = require('os');
const fs = require('fs');
const path = require('path');

const randomSecret = () => crypto.randomBytes(24).toString('base64url');
const PASSWORD = `Pw-${randomSecret()}-9!`;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-clinical-'));
process.env.DATA_DIR = tmp;
process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
process.env.TZ = 'Asia/Kathmandu';
process.env.ADMIN_EMAIL = 'owner@clinical.local';
process.env.ADMIN_PASSWORD = PASSWORD;
process.env.SESSION_SECRET = randomSecret();
process.env.LOGIN_RATE_LIMIT = '200';

const { seed } = require('../src/seed');
const { db } = require('../src/db');
const sec = require('../src/lib/security');
const { createPatient } = require('../src/lib/booking');
let server, base;

before(async () => {
  seed();
  db.prepare("UPDATE settings SET value='0' WHERE key='require_staff_2fa'").run();
  db.prepare('INSERT INTO users(email, full_name, password_hash, role) VALUES (?,?,?,?)').run('therapist@clinical.local', 'Therapist', sec.hashPassword(PASSWORD), 'therapist');
  createPatient({ full_name: 'Clinical Subject', phone: '9800000088', consent_treatment: 1, consent_communication: 0 });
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
    csrf: async (pageUrl) => csrfFrom((await req('GET', pageUrl)).text),
  };
}

test('a physio assessment and therapist plan are stored on the note', async () => {
  const c = client();
  const r0 = await c.form('/login', '/login', { email: 'therapist@clinical.local', password: PASSWORD });
  await c.get(r0.location);
  const pid = db.prepare("SELECT id FROM patients WHERE full_name = 'Clinical Subject'").get().id;
  const r = await c.form(`/admin/patients/${pid}?tab=clinical`, `/admin/patients/${pid}/notes`, {
    note_type: 'initial_assessment', pain_score: '6', subjective: 'Knee pain on stairs', objective: 'Observed gait', assessment: 'Patellofemoral pain', plan: 'Strengthening',
    rom: 'Knee flexion 110°, extension -5°', strength: 'Quadriceps 4/5', special_tests: 'Patellar grind positive', posture: 'Genu valgum', outcome_name: 'KOOS', outcome_score: '62',
    goals: 'Climb stairs pain-free', frequency: '2x/week for 6 weeks', sign: '1',
  });
  assert.equal(r.status, 302);
  const n = db.prepare('SELECT * FROM clinical_notes WHERE patient_id = ? ORDER BY id DESC LIMIT 1').get(pid);
  assert.equal(n.note_type, 'initial_assessment');
  assert.equal(n.rom, 'Knee flexion 110°, extension -5°');
  assert.equal(n.strength, 'Quadriceps 4/5');
  assert.equal(n.special_tests, 'Patellar grind positive');
  assert.equal(n.posture, 'Genu valgum');
  assert.equal(n.outcome_name, 'KOOS');
  assert.equal(n.outcome_score, 62);
  assert.equal(n.goals, 'Climb stairs pain-free');
  assert.equal(n.frequency, '2x/week for 6 weeks');
  assert.equal(n.is_locked, 1);
});

test('the patient record shows progress by week and by month from the notes', async () => {
  const pid = db.prepare("SELECT id FROM patients WHERE full_name = 'Clinical Subject'").get().id;
  db.prepare("INSERT INTO clinical_notes(patient_id, author_id, note_type, pain_score, outcome_score, created_at, is_locked) VALUES (?,1,'progress',2,40,'2026-11-20 10:00:00',1)").run(pid);
  const c = client();
  const r0 = await c.form('/login', '/login', { email: 'therapist@clinical.local', password: PASSWORD });
  await c.get(r0.location);
  const page = await c.get(`/admin/patients/${pid}?tab=clinical`);
  assert.match(page.text, /Progress over time/);
  assert.match(page.text, /2026-11/, 'monthly period is shown');
  assert.match(page.text, /2026-W46/, 'weekly period is shown');
  assert.match(page.text, /Quadriceps 4\/5/, 'assessment findings are shown on the note');
});
