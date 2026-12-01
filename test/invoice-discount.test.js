'use strict';
/* Invoice discount is a percentage of the subtotal; the amount is derived and stored for reports and print. */
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const os = require('os');
const fs = require('fs');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-disc-'));
process.env.DATA_DIR = tmp;
process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
process.env.TZ = 'Asia/Kathmandu';
process.env.ADMIN_PASSWORD = `Pw-${crypto.randomBytes(18).toString('base64url')}-9!`;
process.env.SESSION_SECRET = crypto.randomBytes(24).toString('base64url');

const { db } = require('../src/db');
const billing = require('../src/lib/billing');
after(() => { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

function patientId() {
  const { createPatient } = require('../src/lib/booking');
  createPatient({ full_name: 'Disc Test', phone: '9800000001', consent_treatment: 1, consent_communication: 0 });
  return db.prepare('SELECT MAX(id) AS id FROM patients').get().id;
}

test('a 10% discount on Rs. 3000 is Rs. 300 off, and both the percentage and amount are stored', () => {
  require('../src/seed').seed();
  const id = billing.createInvoice({ patientId: patientId(), items: [{ description: 'Session', qty: 2, unit_price: 1500 }], discountPct: 10, taxRate: 0, userId: 1 });
  const inv = db.prepare('SELECT subtotal, discount, discount_pct, total FROM invoices WHERE id = ?').get(id);
  assert.equal(inv.subtotal, 3000);
  assert.equal(inv.discount_pct, 10);
  assert.equal(inv.discount, 300);
  assert.equal(inv.total, 2700);
});

test('the discount percentage is limited to 0–100', () => {
  const id = billing.createInvoice({ patientId: patientId(), items: [{ description: 'Session', qty: 1, unit_price: 1000 }], discountPct: 150, taxRate: 0, userId: 1 });
  const inv = db.prepare('SELECT discount_pct, discount, total FROM invoices WHERE id = ?').get(id);
  assert.equal(inv.discount_pct, 100);
  assert.equal(inv.discount, 1000);
  assert.equal(inv.total, 0);
});
