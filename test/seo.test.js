'use strict';
/* Search engines: canonical, social sharing, verification, local business data, sitemap and robots. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const os = require('os');
const fs = require('fs');
const path = require('path');

const randomSecret = () => crypto.randomBytes(24).toString('base64url');
const VERIFY = `verify-${randomSecret()}`;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-seo-'));
process.env.DATA_DIR = tmp;
process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
process.env.TZ = 'Asia/Kathmandu';
process.env.BASE_URL = 'https://clinic.example.test';
process.env.ADMIN_PASSWORD = `Pw-${randomSecret()}-9!`;
process.env.SESSION_SECRET = randomSecret();

const { seed } = require('../src/seed');
const { db, setSetting } = require('../src/db');
let server, base;

before(async () => {
  seed();
  const app = require('../src/server');
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const get = async (p) => { const r = await fetch(base + p); return { status: r.status, text: await r.text() }; };

test('every public page says where it lives, how it shares, and who the clinic is', async () => {
  const home = (await get('/services')).text;
  assert.match(home, /<link rel="canonical" href="https:\/\/clinic\.example\.test\/services">/, 'canonical address');
  assert.match(home, /property="og:url" content="https:\/\/clinic\.example\.test\/services"/);
  assert.match(home, /property="og:site_name"/);
  assert.match(home, /property="og:image" content="https:\/\/clinic\.example\.test\/static\/img\/clinic\/treatment-floor\.jpg"/);
  assert.match(home, /name="twitter:card" content="summary_large_image"/);
  const ld = JSON.parse(home.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  assert.equal(ld['@type'], 'MedicalClinic');
  assert.equal(ld.address['@type'], 'PostalAddress');
  assert.equal(ld.address.addressLocality, 'Kathmandu');
  assert.equal(ld.address.addressCountry, 'NP');
  assert.equal(ld.geo, undefined, 'no coordinates until they are entered');
});

test('coordinates and the Search Console code entered in settings appear on the site', async () => {
  setSetting('geo_lat', '27.7172');
  setSetting('geo_lng', '85.324');
  setSetting('google_verification', VERIFY);
  const home = (await get('/')).text;
  const ld = JSON.parse(home.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  assert.deepEqual(ld.geo, { '@type': 'GeoCoordinates', latitude: 27.7172, longitude: 85.324 });
  assert.match(home, new RegExp(`<meta name="google-site-verification" content="${VERIFY}">`));
});

test('search engines are sent to the sitemap, and private pages are kept out', async () => {
  const sitemap = await get('/sitemap.xml');
  assert.match(sitemap.text, /<loc>https:\/\/clinic\.example\.test\/services<\/loc>/);
  const robots = await get('/robots.txt');
  assert.match(robots.text, /Sitemap: https:\/\/clinic\.example\.test\/sitemap\.xml/);
  for (const p of ['/admin', '/portal', '/login', '/staff', '/register']) assert.match(robots.text, new RegExp(`Disallow: ${p}\\b`), `${p} is disallowed`);
});
