import { hashPassword, validateEmail, validatePassword } from './auth.js';
import { defaultHoursJson } from './seed.js';

/** Create an admin account, or promote (and reset the password of) an existing one. */
export function ensureAdmin(db, email, password, name = 'Admin') {
  email = validateEmail(email);
  validatePassword(password);
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (existing) {
    db.prepare('UPDATE users SET is_admin = 1, pw = ? WHERE id = ?').run(hashPassword(password), existing.id);
    return { id: existing.id, created: false };
  }
  const r = db.prepare('INSERT INTO users (email, name, business, pw, is_admin, slug, hours) VALUES (?, ?, ?, ?, 1, ?, ?)').run(email, name, 'Postern HQ', hashPassword(password), `hq-${Math.random().toString(36).slice(2, 8)}`, defaultHoursJson());
  return { id: Number(r.lastInsertRowid), created: true };
}
