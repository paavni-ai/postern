// Usage: node scripts/create-admin.js <email> <password> [name]
import { resolve } from 'node:path';
import { openDb } from '../src/db.js';
import { ensureAdmin } from '../src/admin.js';

const [email, password, name] = process.argv.slice(2);
if (!email || !password) {
  console.error('Usage: node scripts/create-admin.js <email> <password> [name]');
  process.exit(1);
}
const db = openDb(process.env.DB_PATH || resolve('data/postern.db'));
try {
  const r = ensureAdmin(db, email, password, name);
  console.log(r.created ? `Admin account created for ${email}` : `Existing account ${email} promoted to admin (password reset)`);
} catch (e) {
  console.error('Error:', e.message);
  process.exit(1);
}
