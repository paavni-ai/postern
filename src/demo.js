import { randomBytes } from 'node:crypto';
import { hashPassword } from './auth.js';
import { addDefaultFaqs, addSampleSalon, defaultHoursJson } from './seed.js';

/** A public demo salon (slug "demo") that the landing page chat talks to. Nobody can log in to it. */
export function ensureDemoSalon(db) {
  const old = db.prepare("SELECT id FROM users WHERE slug = 'demo'").get();
  if (old && db.prepare('SELECT 1 FROM categories WHERE user_id = ?').get(old.id)) return;
  if (old) db.prepare('DELETE FROM users WHERE id = ?').run(old.id); // demo from an older version: rebuild with the full menu
  const r = db.prepare(`INSERT INTO users (email, name, pw, business, slug, hours, address, phone, bot_name, cancel_policy, brand_color)
    VALUES ('demo@postern.invalid', 'Demo', ?, 'Willow & Co Hair', 'demo', ?, '12 High Street, Newtown', '02 9000 0000', 'Posy', 'Please give 24 hours notice to cancel or change a booking.', '#1b2a49')`)
    .run(hashPassword(randomBytes(24).toString('hex')), defaultHoursJson());
  const id = Number(r.lastInsertRowid);
  addDefaultFaqs(db, id);
  addSampleSalon(db, id);
}

/** Demo visitors type real-looking names/numbers, so don't keep them. */
export function pruneDemo(db) {
  const u = db.prepare("SELECT id FROM users WHERE slug = 'demo'").get();
  if (!u) return;
  for (const t of ['outbox', 'bookings', 'callbacks', 'conversations']) {
    db.prepare(`DELETE FROM ${t} WHERE user_id = ? AND created_at < datetime('now', '-1 day')`).run(u.id);
  }
}
