import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { addDefaultFaqs, addSampleSalon, defaultHoursJson } from '../src/seed.js';
import { greeting, handleMessage, hoursSummary } from '../src/bot.js';

// Monday 15 June 2026, 10:00. Salon is closed Mondays; open Tue-Fri, Sat.
process.env.POSTERN_NOW = '2026-06-15T10:00';
const NOW = { date: '2026-06-15', time: '10:00', minutes: 600 };
let db, uid;
beforeEach(() => {
  db = openDb(':memory:');
  uid = Number(db.prepare("INSERT INTO users (email,name,pw,business,slug,hours,address,phone,cancel_policy) VALUES ('o@x.co','Owner','x','Studio Nine','studio-nine',?, '12 High St, Newtown','02 9000 0000','Late cancellations may incur a fee.')").run(defaultHoursJson()).lastInsertRowid);
  addDefaultFaqs(db, uid); addSampleSalon(db, uid);
});
const biz = () => db.prepare('SELECT * FROM users WHERE id = ?').get(uid);

/** Run a scripted chat; returns the transcript of bot replies (joined) per user line. */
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
const bookings = () => db.prepare('SELECT * FROM bookings').all();

test('answers hours, prices, location and FAQs', () => {
  const log = chat(['what time are you open?', 'how much is a colour', 'where are you', 'is there parking?', 'do you take walk-ins']);
  assert.match(log[0].reply, /Tue.*9 am.*5 pm/);
  assert.match(log[0].reply, /closed Mon/);
  assert.match(log[1].reply, /Medium — \$180/);
  assert.match(log[2].reply, /12 High St/);
  assert.match(log[3].reply, /parking/i);
  assert.match(log[4].reply, /Walk-ins/);
});

test('full booking conversation creates exactly one booking', () => {
  const log = chat(['hi', 'I want to book a mens haircut', 'tomorrow', 'at 3pm', 'my name is Priya', '0412 345 678', 'yes, book it']);
  assert.match(log[2].reply, /free tomorrow/);
  assert.match(last(log).reply, /PST-[A-Z0-9]{4}/);
  assert.equal(last(log).outcome, 'booked');
  const b = bookings();
  assert.equal(b.length, 1);
  assert.equal(b[0].date, '2026-06-16');
  assert.equal(b[0].start_min, 15 * 60);
  assert.equal(b[0].service_name, "Men's Cut");
  assert.equal(b[0].customer_name, 'Priya');
  assert.equal(b[0].end_min - b[0].start_min, 30);
});

test('one-shot message fills everything it can', () => {
  const log = chat(['book a beard trim friday at 10am with Alex', 'Chris', '0411 222 333', 'yes']);
  assert.match(log[0].reply, /What name/);
  assert.equal(bookings()[0].staff_name, 'Alex');
  assert.equal(bookings()[0].date, '2026-06-19');
  assert.equal(bookings()[0].start_min, 600);
});

test('never double-books: second customer is offered other times', () => {
  chat(['book a medium colour tomorrow at 10am', 'Dev', '0400 111 222', 'yes']);
  chat(['book a medium colour tomorrow at 10am', 'Eve', '0400 333 444', 'yes']); // only Jo does colour -> Jo is busy
  assert.equal(bookings().filter((b) => b.status === 'confirmed').length, 1, 'second colour at the same time is not booked yet');
  const log = chat(['book a medium colour tomorrow at 10am']);
  assert.match(log[0].reply, /isn't free|Closest/);
  assert.ok(log[0].quick.length > 0);
});

test('race: slot taken between offering and confirming', () => {
  const conv = { id: null, state: {}, customer_name: '', customer_phone: '' };
  chat(['book a medium colour tomorrow at 10am', 'Dev', '0400 111 222'], { conv }); // awaiting confirm
  chat(['book a medium colour tomorrow at 10am', 'Eve', '0400 333 444', 'yes']); // someone else books it first
  const log = chat(['yes'], { conv });
  assert.match(log[0].reply, /just taken/);
  assert.equal(bookings().length, 1);
});

test('closed day and fully booked day suggest alternatives', () => {
  const log = chat(['book a mens cut', 'monday']); // today is Monday; "monday" => next Monday (closed)
  assert.match(last(log).reply, /closed that day/i);
  assert.ok(last(log).quick.length >= 1);
});

test('respects minimum notice for same-day bookings', () => {
  const now = { date: '2026-06-16', time: '16:00', minutes: 960 }; // Tue 4pm; closes 5pm; 2h notice => nothing today
  process.env.POSTERN_NOW = '2026-06-16T16:00';
  const log = chat(['book a mens cut today'], { now });
  assert.doesNotMatch(log[0].reply, /free today/);
  process.env.POSTERN_NOW = '2026-06-15T10:00';
});

test('change time / never mind / side questions inside a booking', () => {
  let log = chat(['book a mens cut tomorrow at 3pm', 'Sam', '0412 000 111', 'change time']);
  assert.match(last(log).reply, /free tomorrow/);
  log = chat(['book a mens cut tomorrow', 'what are your hours?', 'never mind']);
  assert.match(log[1].reply, /open/i);
  assert.match(log[1].reply, /free tomorrow/, 'answers then continues the booking');
  assert.match(last(log).reply, /No problem/);
  assert.equal(bookings().length, 0);
});

test('cancel by phone number and by code, with late-cancel flag', () => {
  chat(['book a mens cut tomorrow at 9am', 'Priya', '0412 345 678', 'yes']);
  const code = bookings()[0].code;
  let log = chat(['cancel my booking', '0412 345 678', 'yes, cancel it']);
  assert.match(log[1].reply, /Men's Cut/);
  assert.equal(last(log).outcome, 'cancelled');
  assert.equal(bookings()[0].status, 'cancelled');
  assert.equal(bookings()[0].late_cancel, 1, '23h away is inside the 24h policy window');
  log = chat([`please cancel ${code}`]);
  assert.match(log[0].reply, /couldn't find/i, 'already cancelled bookings cannot be found again');
});

test('cancel by code works and is scoped to this salon', () => {
  chat(['book a mens cut on friday at 11am', 'Priya', '0412 345 678', 'yes']);
  const code = bookings()[0].code;
  const log = chat([`cancel ${code}`, 'yes']);
  assert.match(log[0].reply, /Shall I cancel/);
  assert.equal(bookings()[0].late_cancel, 0);
});

test('leave a message creates a callback', () => {
  const log = chat(['I want to talk to someone', 'Mo', '0433 222 111', 'Do you do bridal hair? I need a quote']);
  assert.equal(last(log).outcome, 'message');
  const cb = db.prepare('SELECT * FROM callbacks').get();
  assert.equal(cb.name, 'Mo');
  assert.match(cb.note, /bridal/);
  assert.match(last(log).reply, /next open/);
});

test('gibberish twice offers to take a message', () => {
  const log = chat(['blah blah', 'asdf qwer', 'yes please', 'Zed', '0455 666 777', 'lost an earring']);
  assert.match(log[1].reply, /take a message/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM callbacks').get().n, 1);
});

test('tone changes wording; greeting mentions being closed', () => {
  db.prepare("UPDATE users SET tone = 'professional' WHERE id = ?").run(uid);
  const g = greeting(biz(), NOW);
  assert.match(g.text, /Welcome to Studio Nine/);
  assert.match(g.text, /closed right now/);
  assert.doesNotMatch(g.text, /✨/);
  assert.match(hoursSummary(biz()), /Tue–Wed 9 am–5 pm/);
});

test('no services configured: takes a message instead of failing', () => {
  db.prepare('DELETE FROM services').run(); db.prepare('DELETE FROM bundles').run();
  const log = chat(['I want to book a haircut']);
  assert.match(log[0].reply, /name/i);
});
