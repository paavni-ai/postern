import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.js';
import { addDefaultFaqs, addSampleSalon, defaultHoursJson } from '../src/seed.js';
import { handleMessage } from '../src/bot.js';
import { matchMenu, matchVariant, editDistance } from '../src/nlu.js';
import { loadMenu, priceItems, findMember } from '../src/pricing.js';
import { processDue } from '../src/sms.js';
import { cancelBooking, createBooking } from '../src/store.js';
import { nowIn, normalizePhone } from '../src/util.js';

// Monday 15 June 2026, 10:00 (closed Mondays; Tuesday is "Wax Day", Wednesday is "Member Wednesdays")
const at = (iso) => { process.env.POSTERN_NOW = iso; const [d, t] = iso.split('T'); const [h, m] = t.split(':').map(Number); return { date: d, time: t, minutes: h * 60 + m }; };
let db, uid, NOW;
beforeEach(() => {
  NOW = at('2026-06-15T10:00');
  db = openDb(':memory:');
  uid = Number(db.prepare("INSERT INTO users (email,name,pw,business,slug,hours,address,phone,cancel_policy) VALUES ('o@x.co','Owner','x','Studio Nine','studio-nine',?, '12 High St, Newtown','02 9000 0000','Late cancellations may incur a fee.')").run(defaultHoursJson()).lastInsertRowid);
  addDefaultFaqs(db, uid); addSampleSalon(db, uid);
});
const biz = () => db.prepare('SELECT * FROM users WHERE id = ?').get(uid);
const menu = () => loadMenu(db, uid);
function chat(lines, { now = NOW, conv = { id: null, state: {}, customer_name: '', customer_phone: '' } } = {}) {
  const log = [];
  for (const text of lines) {
    const r = handleMessage({ db, biz: biz(), conv, text, now });
    conv.state = r.state;
    if (r.customer?.name) conv.customer_name = r.customer.name;
    if (r.customer?.phone) conv.customer_phone = r.customer.phone;
    log.push({ text, reply: r.replies.join('\n'), quick: r.quick, outcome: r.outcome });
  }
  return log;
}
const last = (log) => log[log.length - 1];
const bookings = () => db.prepare('SELECT * FROM bookings ORDER BY id').all();
const svc = (name) => menu().services.find((x) => x.name === name);

// ---------------- NLU ----------------
test('typos and word order still find the right thing', () => {
  assert.equal(editDistance('haircut', 'hiarcut'), 1);
  const m = menu();
  const id = (text) => matchMenu(text, m).items.map((i) => i.id);
  assert.deepEqual(id('arms waxx'), [svc('Arms Wax').id]);
  assert.deepEqual(id('brazillian'), [svc('Brazilian Wax').id]);
  assert.deepEqual(id('maniqure'), [svc('Manicure').id]);
  assert.deepEqual(id('hair spaa'), [svc('Hair Spa').id]);
  assert.deepEqual(id('pedi'), [svc('Pedicure').id]);
});

test('several services in one message, bundles by name, whole categories, hair-length options', () => {
  const m = menu();
  const names = (r) => r.items.map((i) => m.services.find((x) => x.id === i.id)?.name);
  assert.deepEqual(names(matchMenu('arms, legs and underarm wax', m)).sort(), ['Arms Wax', 'Legs Wax', 'Underarm Wax']);
  assert.deepEqual(names(matchMenu('arms legs and underarms wax', m)).sort(), ['Arms Wax', 'Legs Wax', 'Underarm Wax'], 'no commas needed');
  assert.deepEqual(names(matchMenu('mani and pedi', m)).sort(), ['Manicure', 'Pedicure']);
  assert.equal(matchMenu('haircut', m).items.length, 0, 'plain "haircut" is ambiguous, not Hair Spa');
  assert.equal(matchMenu('haircut', m).candidates.length, 3);
  assert.deepEqual(names(matchMenu("mens cut and beard trim", m)).sort(), ['Beard Trim', "Men's Cut"]);
  const b = matchMenu('the arms legs and underarms bundle', m);
  assert.equal(b.items[0].type, 'bundle');
  assert.equal(matchMenu('what nails do you do', m).category?.name, 'Nails');
  const spa = matchMenu('long hair spa', m).items[0];
  assert.equal(m.services.find((x) => x.id === spa.id).name, 'Hair Spa');
  assert.equal(m.services.find((x) => x.id === spa.id).variants.find((v) => v.id === spa.variant_id).name, 'Long');
  assert.equal(matchVariant('shoulder length please', svc('Colour')).name, 'Medium');
  assert.equal(matchVariant('pixie', svc('Colour')).name, 'Short');
});

// ---------------- pricing ----------------
test('durations add up in 15-minute steps; variants set price and time', () => {
  const m = menu();
  const p = priceItems(m, [{ type: 'service', id: svc("Men's Cut").id }, { type: 'service', id: svc('Beard Trim').id }]);
  assert.equal(p.list_cents, 7000);
  assert.equal(p.duration_min, 60, '30 + 20 = 50, rounded up to 60');
  const spa = svc('Hair Spa');
  assert.throws(() => priceItems(m, [{ type: 'service', id: spa.id }]), /choose an option/i);
  const long = priceItems(m, [{ type: 'service', id: spa.id, variant_id: spa.variants[2].id }]);
  assert.equal(long.total_cents, 14000); assert.equal(long.duration_min, 90);
  assert.throws(() => priceItems(m, []), /at least one/);
  assert.throws(() => priceItems(m, [{ type: 'service', id: 999999 }]), /not available/);
});

test('specials apply on the right day; membership and specials never stack; bundles are not double discounted', () => {
  const m = menu();
  const arms = [{ type: 'service', id: svc('Arms Wax').id }];
  assert.equal(priceItems(m, arms, { date: '2026-06-16' }).total_cents, 2125, 'Tuesday Wax Day: 15% off');
  assert.equal(priceItems(m, arms, { date: '2026-06-17' }).total_cents, 2500, 'not on Wednesday');
  const member = { id: 1, plan_name: 'Glow Club', discount_pct: 10 };
  assert.equal(priceItems(m, arms, { date: '2026-06-16', member }).total_cents, 2125, 'best of 15% special and 10% member, not both');
  assert.equal(priceItems(m, arms, { date: '2026-06-18', member }).total_cents, 2250, 'plain member rate on Thursday');
  const cut = [{ type: 'service', id: svc("Men's Cut").id }];
  assert.equal(priceItems(m, cut, { date: '2026-06-17' }).total_cents, 4500, 'members-only special is hidden from non-members');
  assert.equal(priceItems(m, cut, { date: '2026-06-17', member }).total_cents, 3825, 'Member Wednesdays 15%');
  const b = m.bundles.find((x) => x.name.startsWith('Arms'));
  assert.equal(priceItems(m, [{ type: 'bundle', id: b.id }], { date: '2026-06-16' }).total_cents, 8000, 'wax-day discount does not stack on the bundle price');
});

test('members are found by the last 8 digits of their phone', () => {
  const plan = menu().plans[0];
  db.prepare('INSERT INTO members (user_id, plan_id, name, phone) VALUES (?, ?, ?, ?)').run(uid, plan.id, 'Priya', '0412 345 678');
  assert.equal(findMember(db, uid, '+61 412 345 678').name, 'Priya');
  assert.equal(findMember(db, uid, '0400 000 000'), null);
});

// ---------------- the assistant ----------------
test('"arms, legs and underarm wax" is offered as the $80 bundle', () => {
  const log = chat(['arms, legs and underarm wax on thursday at 2pm']);
  assert.match(log[0].reply, /bundle/i);
  assert.match(log[0].reply, /\$80/);
  assert.deepEqual(log[0].quick, ['Yes, use the bundle', 'No, keep separate']);
});

test('naming several services starts a booking (no "book" needed)', () => {
  const log = chat(['mani and pedi']);
  assert.match(log[0].reply, /bundle/i);
  assert.match(log[0].reply, /\$90/);
  const price = chat(['how much is mani and pedi']);
  assert.doesNotMatch(price[0].reply, /Want the bundle/);
});

test('bundle offer accepted: one booking, 90 minutes, priced $80, Mia does it', () => {
  const conv = { id: null, state: {}, customer_name: '', customer_phone: '' };
  const log = chat(['arms, legs and underarm wax on thursday at 2pm', 'yes', 'Dev', '0412 345 678', 'yes, book it'], { conv });
  assert.match(log[1].reply, /What name/);
  assert.match(log[3].reply, /Arms, Legs & Underarms Wax — \$80/);
  const b = bookings();
  assert.equal(b.length, 1);
  assert.equal(b[0].price_cents, 8000); assert.equal(b[0].duration_min, 90); assert.equal(b[0].staff_name, 'Mia');
  assert.equal(b[0].start_min, 14 * 60);
  const items = db.prepare('SELECT * FROM booking_items WHERE booking_id = ?').all(b[0].id);
  assert.equal(items.length, 1); assert.equal(items[0].kind, 'bundle');
});

test('declining the bundle books the three services separately for the sum of their durations', () => {
  const conv = { id: null, state: {}, customer_name: '', customer_phone: '' };
  chat(['arms, legs and underarm wax on thursday at 2pm', 'no, keep separate', 'Dev', '0412 345 678', 'yes'], { conv });
  const b = bookings()[0];
  assert.equal(b.price_cents, 10000); assert.equal(b.duration_min, 90);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM booking_items WHERE booking_id = ?').get(b.id).n, 3);
});

test('hair length is asked for, and a length in the first message skips the question', () => {
  let log = chat(['book a hair spa']);
  assert.match(log[0].reply, /which option/i);
  assert.ok(log[0].quick.includes('Short') && log[0].quick.includes('Long'));
  log = chat(['book a hair spa', 'long', 'friday', '11am', 'Pat', '0412 345 678', 'yes']);
  const b = bookings()[0];
  assert.equal(b.price_cents, 14000); assert.equal(b.duration_min, 90);
  assert.match(b.service_name, /Hair Spa \(Long\)/);
});

test('Tuesday Wax Day shows in the confirmation and is saved on the booking', () => {
  const conv = { id: null, state: {}, customer_name: '', customer_phone: '' };
  const log = chat(['book arms wax tomorrow at 2pm', 'Dev', '0412 345 678'], { conv });
  assert.match(last(log).reply, /saving \$3\.75/);
  assert.match(last(log).reply, /Tuesday Wax Day/);
  chat(['yes'], { conv });
  const b = bookings()[0];
  assert.equal(b.price_cents, 2125); assert.equal(b.list_price_cents, 2500); assert.equal(b.discount_note, 'Tuesday Wax Day');
});

test('a member (recognised by phone) gets their price in the chat', () => {
  db.prepare('INSERT INTO members (user_id, plan_id, name, phone) VALUES (?, ?, ?, ?)').run(uid, menu().plans[0].id, 'Priya', '0412 345 678');
  chat(["book a mens cut on wednesday at 3pm", 'Priya', '0412 345 678', 'yes']);
  assert.equal(bookings()[0].price_cents, 3825);
  assert.ok(bookings()[0].member_id);
});

test('prices, deals and categories are answered from the menu', () => {
  let log = chat(['how much for a long colour', 'any deals?', 'what nails do you do?', 'how much is the arms legs underarms bundle']);
  assert.match(log[0].reply, /Medium — \$180/);
  assert.match(log[1].reply, /Bundle deals/); assert.match(log[1].reply, /Tuesday Wax Day/); assert.match(log[1].reply, /Glow Club/);
  assert.match(log[2].reply, /Manicure/); assert.doesNotMatch(log[2].reply, /Colour/);
  assert.match(log[3].reply, /\$80/); assert.match(log[3].reply, /saving you \$20/);
});

test('add another service mid-booking', () => {
  const log = chat(["book a mens cut friday at 10am", 'also a beard trim', 'Pat', '0412 345 678']);
  assert.match(log[1].reply, /added Beard Trim/);
  assert.match(last(log).reply, /Total \$70 · 1 hr/);
  assert.match(last(log).reply, /Men's Cut — \$45/);
});

// ---------------- texts ----------------
test('booking queues a confirmation now and a reminder for 8am on the day', async () => {
  chat(['book a mens cut tomorrow at 3pm', 'Priya', '0412 345 678', 'yes']);
  const rows = db.prepare('SELECT * FROM outbox ORDER BY id').all();
  assert.deepEqual(rows.map((r) => r.kind), ['confirmation', 'reminder']);
  assert.equal(rows[0].to_phone, '+61412345678');
  assert.match(rows[0].body, /PST-[A-Z0-9]{4}/); assert.match(rows[0].body, /Men's Cut/); assert.match(rows[0].body, /3 pm/);
  assert.equal(rows[1].due_date, '2026-06-16'); assert.equal(rows[1].due_min, 480);
  const sent = [];
  const provider = { name: 'test', send: async (m) => { sent.push(m); return { status: 'sent' }; } };
  await processDue(db, { provider });
  assert.equal(sent.length, 1, 'only the confirmation is due now');
  assert.equal(db.prepare("SELECT status FROM outbox WHERE kind = 'reminder'").get().status, 'queued');
  at('2026-06-16T07:59'); await processDue(db, { provider }); assert.equal(sent.length, 1, 'not before 8am');
  at('2026-06-16T08:00'); await processDue(db, { provider });
  assert.equal(sent.length, 2); assert.match(sent[1].body, /^Reminder from Studio Nine/); assert.match(sent[1].body, /today at 3 pm/);
  await processDue(db, { provider }); assert.equal(sent.length, 2, 'never sent twice');
  at('2026-06-15T10:00');
});

test('cancelling stops the reminder and texts the customer', async () => {
  chat(['book a mens cut friday at 3pm', 'Priya', '0412 345 678', 'yes']);
  const b = bookings()[0];
  cancelBooking(db, biz(), b, NOW);
  const byKind = Object.fromEntries(db.prepare('SELECT kind, status FROM outbox').all().map((r) => [r.kind, r.status]));
  assert.equal(byKind.reminder, 'skipped'); assert.equal(byKind.cancellation, 'queued');
  const sent = [];
  await processDue(db, { provider: { name: 'test', send: async (m) => { sent.push(m.body); return { status: 'sent' }; } } });
  assert.ok(sent.some((x) => /has been cancelled/.test(x)));
  assert.ok(!sent.some((x) => /^Reminder/.test(x)));
});

test('early appointments get an earlier reminder; very late bookings skip the reminder', () => {
  const early = createBooking(db, biz(), { items: [{ type: 'service', id: svc("Men's Cut").id }], date: '2026-06-16', time: '09:00', name: 'Early', phone: '0411 111 111', now: NOW });
  const r = db.prepare("SELECT * FROM outbox WHERE booking_id = ? AND kind = 'reminder'").get(early.id);
  assert.equal(r.due_min, 420, '9am appointment: reminder 2 hours before, not at 8am');
  const n2 = at('2026-06-16T16:00'); // 4pm Tuesday: book 4:30pm... closes 5pm
  db.prepare('UPDATE users SET min_notice_hours = 0 WHERE id = ?').run(uid);
  const late = createBooking(db, biz(), { items: [{ type: 'service', id: svc('Beard Trim').id }], date: '2026-06-16', time: '16:30', name: 'Late', phone: '0422 222 222', now: n2 });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE booking_id = ? AND kind = 'reminder'").get(late.id).n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE booking_id = ? AND kind = 'confirmation'").get(late.id).n, 1);
  at('2026-06-15T10:00');
});

test('bad numbers are skipped, texts can be switched off, failures are recorded, phones are rate-limited', async () => {
  chat(['book a mens cut tomorrow at 3pm', 'Priya', '12345678', 'yes']);
  assert.equal(db.prepare("SELECT status FROM outbox WHERE kind = 'confirmation'").get().status, 'queued', '8 digits is accepted as a local number');
  db.prepare('DELETE FROM outbox').run();
  createBooking(db, biz(), { items: [{ type: 'service', id: svc("Men's Cut").id }], date: '2026-06-16', time: '10:00', name: 'X', phone: 'call me', now: NOW });
  assert.equal(db.prepare('SELECT status FROM outbox').get().status, 'skipped');
  db.prepare('DELETE FROM outbox').run();
  db.prepare('UPDATE users SET sms_enabled = 0 WHERE id = ?').run(uid);
  createBooking(db, biz(), { items: [{ type: 'service', id: svc("Men's Cut").id }], date: '2026-06-16', time: '11:00', name: 'Y', phone: '0412 345 678', now: NOW });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 0);
  db.prepare('UPDATE users SET sms_enabled = 1 WHERE id = ?').run(uid);
  const ids = [];
  for (let i = 0; i < 6; i++) {
    const t = `${String(9 + i).padStart(2, '0')}:00`;
    ids.push(createBooking(db, biz(), { items: [{ type: 'service', id: svc("Men's Cut").id }], date: '2026-06-17', time: t, name: 'Spam', phone: '0499 999 999', now: NOW, force: true }).id);
  }
  const skipped = db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE status = 'skipped' AND error LIKE 'Too many%'").get().n;
  assert.ok(skipped >= 1, 'one number cannot be texted without limit');
  db.prepare("UPDATE outbox SET status = 'queued', error = '' WHERE status != 'skipped'").run();
  const res = await processDue(db, { provider: { name: 'boom', send: async () => { throw new Error('carrier said no'); } } });
  assert.equal(res.processed, 0);
  assert.match(db.prepare("SELECT error FROM outbox WHERE status = 'failed'").get().error, /carrier said no/);
});

test('phone normalisation', () => {
  assert.equal(normalizePhone('0412 345 678'), '+61412345678');
  assert.equal(normalizePhone('+44 7700 900123'), '+447700900123');
  assert.equal(normalizePhone('0412 345 678', '64'), '+64412345678');
  assert.equal(normalizePhone('abc'), null);
});

// ---------------- upgrades ----------------
test('a database from before categories/bundles/texts is upgraded in place', () => {
  const dir = mkdtempSync(join(tmpdir(), 'postern-'));
  const path = join(dir, 'old.db');
  const first = openDb(path);
  const u = Number(first.prepare("INSERT INTO users (email,name,pw,business,slug,hours) VALUES ('a@b.co','A','x','Old Salon','old-salon','{}')").run().lastInsertRowid);
  first.prepare("INSERT INTO services (user_id, name, duration_min, price_cents) VALUES (?, 'Cut', 30, 4000)").run(u);
  for (const [t, c] of [['users', 'country_code'], ['users', 'sms_enabled'], ['users', 'sms_sender'], ['users', 'reminder_enabled'], ['users', 'reminder_time'], ['services', 'category_id'], ['services', 'description']]) first.exec(`ALTER TABLE ${t} DROP COLUMN ${c}`);
  first.exec('DROP TABLE booking_items; DROP TABLE outbox; DROP TABLE service_variants; DROP TABLE bundle_items; DROP TABLE bundles; DROP TABLE specials; DROP TABLE members; DROP TABLE membership_plans; DROP TABLE categories');
  first.close();
  const db2 = openDb(path);
  assert.equal(db2.prepare('SELECT country_code FROM users').get().country_code, '61');
  assert.equal(db2.prepare('SELECT COUNT(*) AS n FROM categories').get().n, 0);
  assert.equal(loadMenu(db2, u).services[0].name, 'Cut');
  db2.close();
});
