// Shared data access for the owner API and the chat bot.
import { randomBytes } from 'node:crypto';
import { tx } from './db.js';
import { HttpError, daysBetween, fromMin, toMin } from './util.js';
import { eligibleStaff, freeSlots, isOpenNow } from './availability.js';

export const getBiz = (db, userId) => db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
export const getBizBySlug = (db, slug) => db.prepare('SELECT * FROM users WHERE slug = ?').get(slug);
export const getServices = (db, userId, activeOnly = true) =>
  db.prepare(`SELECT * FROM services WHERE user_id = ? ${activeOnly ? 'AND active = 1' : ''} ORDER BY name COLLATE NOCASE`).all(userId);
export const getStaff = (db, userId) => db.prepare('SELECT * FROM staff WHERE user_id = ? ORDER BY name COLLATE NOCASE').all(userId);
export const getFaqs = (db, userId) => db.prepare('SELECT * FROM faqs WHERE user_id = ? ORDER BY id').all(userId);
export function staffMapping(db, userId) {
  const map = new Map();
  for (const r of db.prepare('SELECT ss.staff_id, ss.service_id FROM staff_services ss JOIN staff s ON s.id = ss.staff_id WHERE s.user_id = ?').all(userId)) {
    if (!map.has(r.staff_id)) map.set(r.staff_id, new Set());
    map.get(r.staff_id).add(r.service_id);
  }
  return map;
}
export const bookingsOn = (db, userId, date) => db.prepare('SELECT * FROM bookings WHERE user_id = ? AND date = ?').all(userId, date);

const CODE_CHARS = 'ACDEFGHJKLMNPQRTUVWXY346789';
function newCode(db, userId) {
  for (;;) {
    const code = 'PST-' + Array.from(randomBytes(4), (b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
    if (!db.prepare('SELECT 1 FROM bookings WHERE user_id = ? AND code = ?').get(userId, code)) return code;
  }
}

/**
 * Create a booking, re-checking availability inside a transaction so two customers can't take the same slot.
 * Throws HttpError(409, 'slot_taken') when someone else got there first. `force` = owner override (manual bookings).
 */
export function createBooking(db, biz, { service, staffId = null, date, time, name, phone = '', source = 'chat', conversationId = null, now, force = false }) {
  return tx(db, () => {
    const allStaff = getStaff(db, biz.id);
    const mapping = staffMapping(db, biz.id);
    const people = eligibleStaff(allStaff, mapping, service, staffId);
    const slots = freeSlots({ biz, service, date, staff: people, dayBookings: bookingsOn(db, biz.id, date), now, preferId: staffId, ignoreRules: force });
    let slot = slots.find((s) => s.time === time);
    if (!slot) {
      if (!force) throw new HttpError(409, 'slot_taken');
      slot = { time, staff: people[0] || { id: staffId, name: '' } };
    }
    const start = toMin(time);
    const code = newCode(db, biz.id);
    const r = db.prepare(`INSERT INTO bookings (user_id, code, service_id, staff_id, service_name, staff_name, price_cents, duration_min, customer_name, customer_phone, date, start_min, end_min, source, after_hours, conversation_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      biz.id, code, service.id, slot.staff.id ?? null, service.name, slot.staff.name || '', service.price_cents, service.duration_min, name, phone, date, start, start + service.duration_min,
      source, source === 'chat' && !isOpenNow(biz, now) ? 1 : 0, conversationId);
    return db.prepare('SELECT * FROM bookings WHERE id = ?').get(r.lastInsertRowid);
  });
}

export function cancelBooking(db, biz, booking, now) {
  const hoursAway = (daysBetween(now.date, booking.date) * 1440 + booking.start_min - now.minutes) / 60;
  const late = hoursAway < biz.cancel_hours ? 1 : 0;
  db.prepare("UPDATE bookings SET status = 'cancelled', late_cancel = ? WHERE id = ?").run(late, booking.id);
  return { late };
}

/** Upcoming confirmed bookings matching a code or the last 8 digits of a phone number. */
export function findUpcoming(db, biz, { code, phone }, now) {
  const rows = db.prepare("SELECT * FROM bookings WHERE user_id = ? AND status = 'confirmed' AND (date > ? OR (date = ? AND start_min >= ?)) ORDER BY date, start_min")
    .all(biz.id, now.date, now.date, now.minutes);
  if (code) return rows.filter((b) => b.code === code);
  const d = String(phone || '').replace(/\D/g, '').slice(-8);
  return d.length >= 8 ? rows.filter((b) => b.customer_phone.replace(/\D/g, '').slice(-8) === d) : [];
}

export const fmtRange = (b) => `${fromMin(b.start_min)}`;
