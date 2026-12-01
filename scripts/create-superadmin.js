'use strict';
// Creates (or promotes) a super admin with a temporary password that must be changed at first sign-in.
// The password is read from the SUPERADMIN_PASSWORD environment variable, not from the command line:
//   SUPERADMIN_PASSWORD=... node scripts/create-superadmin.js email@domain "Full Name"
if (require.main === module) require('dotenv').config({ quiet: true });
const { db } = require('../src/db');
const sec = require('../src/lib/security');

/** Returns the new user's id. */
function createSuperadmin(email, name, password) {
  const address = String(email || '').trim().toLowerCase();
  if (!address.includes('@')) throw new Error('A valid email is required.');
  if (!password || password.length < 8) throw new Error('The temporary password must be at least 8 characters.');
  const hash = sec.hashPassword(password);
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(address);
  if (existing) {
    db.prepare("UPDATE users SET role = 'superadmin', is_active = 1, password_hash = ?, must_change_password = 1, failed_logins = 0, locked_until = NULL WHERE id = ?").run(hash, existing.id);
    return existing.id;
  }
  return db.prepare("INSERT INTO users(email, full_name, password_hash, role, must_change_password) VALUES (?, ?, ?, 'superadmin', 1)").run(address, name || 'Super admin', hash).lastInsertRowid;
}

module.exports = { createSuperadmin };

if (require.main === module) {
  const [email, name] = process.argv.slice(2);
  if (!email || !process.env.SUPERADMIN_PASSWORD) {
    console.error('Usage: SUPERADMIN_PASSWORD=... node scripts/create-superadmin.js email@domain "Full Name"');
    process.exit(1);
  }
  const id = createSuperadmin(email, name, process.env.SUPERADMIN_PASSWORD);
  console.log(`Super admin ${email.toLowerCase()} is ready (user ${id}). The password must be changed at first sign-in.`);
}
