// Shared data access for the owner API and the chat bot.
import { randomBytes } from 'node:crypto';
import { tx } from './db.js';
import { HttpError, daysBetween, fromMin, toMin } from './util.js';
import { eligibleStaff, freeSlots, isOpenNow } from './availability.js';
import { findMember, loadMenu, priceItems } from './pricing.js';
import { enqueueCancellation, enqueueForBooking } from './sms.js';

export const getBiz = (db, userId) => db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
export const getBizBySlug = (db, slug) => db.prepare('SELECT * FROM users WHERE slug = ?').get(slug);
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

const lineLabel = (l) => (l.variant_name ? `${l.name} (${l.variant_name})` : l.name);

/** Price a basket for a date + phone (members get their discount). Throws HttpError(400) on bad items. */
export function quote(db, biz, items, { date, phone = '' } = {}) {
  const menu = loadMenu(db, biz.id);
  return priceItems(menu, items, { date, member: findMember(db, biz.id, phone) });
}

/**
 * Create a booking for one or more services/bundles, re-checking availability inside a transaction so two
 * customers can't take the same slot. Throws HttpError(409, 'slot_taken') if someone got there first.
 * `force` = owner override (manual bookings). Queues the confirmation + day-of reminder texts.
 */
export function createBooking(db, biz, { items, staffId = null, date, time, name, phone = '', source = 'chat', conversationId = null, now, force = false }) {
  return tx(db, () => {
    const priced = quote(db, biz, items, { date, phone });
    const allStaff = getStaff(db, biz.id);
    const mapping = staffMapping(db, biz.id);
    const people = eligibleStaff(allStaff, mapping, priced.service_ids, staffId);
    const slots = freeSlots({ biz, service: { duration_min: priced.duration_min }, date, staff: people, dayBookings: bookingsOn(db, biz.id, date), now, preferId: staffId, ignoreRules: force });
    let slot = slots.find((s) => s.time === time);
    if (!slot) {
      if (!force) throw new HttpError(409, 'slot_taken');
      slot = { time, staff: people[0] || { id: staffId, name: '' } };
    }
    const start = toMin(time);
    const code = newCode(db, biz.id);
    const label = priced.lines.map(lineLabel).join(' + ');
    const firstService = priced.lines.find((l) => l.kind === 'service')?.ref_id ?? null;
    const r = db.prepare(`INSERT INTO bookings (user_id, code, service_id, staff_id, service_name, staff_name, price_cents, list_price_cents, discount_cents, discount_note, member_id, duration_min, customer_name, customer_phone, date, start_min, end_min, source, after_hours, conversation_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      biz.id, code, firstService, slot.staff.id ?? null, label, slot.staff.name || '', priced.total_cents, priced.list_cents, priced.discount_cents, priced.discount_note, priced.member_id,
      priced.duration_min, name, phone, date, start, start + priced.duration_min, source, source === 'chat' && !isOpenNow(biz, now) ? 1 : 0, conversationId);
    const bookingId = Number(r.lastInsertRowid);
    const ins = db.prepare('INSERT INTO booking_items (booking_id, kind, ref_id, name, variant_name, duration_min, list_price_cents, price_cents, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (const l of priced.lines) ins.run(bookingId, l.kind, l.ref_id, l.name, l.variant_name, l.duration_min, l.list_price_cents, l.price_cents, l.note);
    const booking = db.prepare('SELECT * FROM bookings WHERE id = ?').get(bookingId);
    enqueueForBooking(db, biz, booking, now);
    return booking;
  });
}

export function cancelBooking(db, biz, booking, now) {
  const hoursAway = (daysBetween(now.date, booking.date) * 1440 + booking.start_min - now.minutes) / 60;
  const late = hoursAway < biz.cancel_hours ? 1 : 0;
  tx(db, () => {
    db.prepare("UPDATE bookings SET status = 'cancelled', late_cancel = ? WHERE id = ?").run(late, booking.id);
    enqueueCancellation(db, biz, booking, now);
  });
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
