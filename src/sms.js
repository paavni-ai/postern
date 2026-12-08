// Confirmation + reminder texts. Messages are always written to the `outbox` table first; a provider then
// "sends" them. Without credentials the provider is a simulator, so you can see exactly what customers
// WOULD receive. Set TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN / TWILIO_FROM to send for real.
import { daysBetween, fmtDate, fmtTime, fromMin, nowIn, normalizePhone, toMin } from './util.js';

const baseUrl = () => (process.env.PUBLIC_URL || '').replace(/\/$/, '');
const chatLink = (biz) => (baseUrl() ? `${baseUrl()}/b/${biz.slug}` : '');
const summary = (b) => `${b.service_name} on ${fmtDate(b.date)} at ${fmtTime(fromMin(b.start_min))}`;

export const confirmationText = (biz, b) =>
  `Hi ${b.customer_name.split(' ')[0]}, you're booked at ${biz.business}: ${summary(b)}. Code ${b.code}.${chatLink(biz) ? ` To change or cancel: ${chatLink(biz)}` : ' To change or cancel, chat with us or call.'}`.slice(0, 480);
export const reminderText = (biz, b) =>
  `Reminder from ${biz.business}: your ${b.service_name} is today at ${fmtTime(fromMin(b.start_min))}${biz.address ? `, ${biz.address}` : ''}. Code ${b.code}.${chatLink(biz) ? ` Need to cancel? ${chatLink(biz)}` : ''} See you soon!`.slice(0, 480);
export const cancellationText = (biz, b) =>
  `Hi ${b.customer_name.split(' ')[0]}, your ${b.service_name} on ${fmtDate(b.date)} at ${fmtTime(fromMin(b.start_min))} with ${biz.business} has been cancelled. Code ${b.code}.${chatLink(biz) ? ` Rebook any time: ${chatLink(biz)}` : ''}`.slice(0, 480);

// Abuse guards: anyone can type a phone number into the chat, so cap texts per number and per salon.
const PER_PHONE_DAY = 6, PER_SALON_DAY = 400;

function put(db, biz, b, kind, body, due, status = 'queued', error = '') {
  const to = normalizePhone(b.customer_phone, biz.country_code);
  let s = to ? status : 'skipped';
  if (to) {
    const n = (sql, ...a) => db.prepare(sql).get(...a).n;
    if (n("SELECT COUNT(*) AS n FROM outbox WHERE to_phone = ? AND created_at >= datetime('now', '-1 day')", to) >= PER_PHONE_DAY) { s = 'skipped'; error = 'Too many texts to this number today'; }
    else if (n("SELECT COUNT(*) AS n FROM outbox WHERE user_id = ? AND created_at >= datetime('now', '-1 day')", biz.id) >= PER_SALON_DAY) { s = 'skipped'; error = 'Daily text limit reached'; }
  }
  db.prepare(`INSERT OR IGNORE INTO outbox (user_id, booking_id, kind, to_phone, body, status, error, due_date, due_min) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(biz.id, b.id, kind, to || b.customer_phone || '-', body, s, to ? error : 'Not a valid phone number', due.date, due.minutes);
}

/** Queue the confirmation (now) and the day-of reminder for a new booking. */
export function enqueueForBooking(db, biz, b, now = nowIn(biz.timezone)) {
  if (!biz.sms_enabled || !b.customer_phone) return;
  put(db, biz, b, 'confirmation', confirmationText(biz, b), now);
  if (!biz.reminder_enabled) return;
  // Reminder at the salon's reminder time on the day. If that moment has passed already, only text now when
  // the appointment is still 3+ hours away (the confirmation already covers a last-minute booking).
  let due = { date: b.date, minutes: toMin(biz.reminder_time) };
  const apptStart = b.start_min;
  if (due.minutes >= apptStart - 60) due.minutes = Math.max(0, apptStart - 120); // early appointment: 2h before
  const past = daysBetween(now.date, due.date) < 0 || (due.date === now.date && due.minutes <= now.minutes);
  if (past) {
    const minsAway = daysBetween(now.date, b.date) * 1440 + apptStart - now.minutes;
    if (minsAway < 180) return;
    due = { date: now.date, minutes: now.minutes };
  }
  put(db, biz, b, 'reminder', reminderText(biz, b), due);
}

export function enqueueCancellation(db, biz, b, now = nowIn(biz.timezone)) {
  db.prepare("UPDATE outbox SET status = 'skipped', error = 'Booking cancelled' WHERE booking_id = ? AND kind = 'reminder' AND status = 'queued'").run(b.id);
  if (biz.sms_enabled && b.customer_phone) put(db, biz, b, 'cancellation', cancellationText(biz, b), now);
}

// ---------- providers ----------
export function getProvider() {
  const { TWILIO_ACCOUNT_SID: sid, TWILIO_AUTH_TOKEN: token, TWILIO_FROM: from } = process.env;
  if (sid && token) {
    return {
      name: 'twilio',
      async send({ to, body, from: sender }) {
        const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
          method: 'POST',
          headers: { Authorization: 'Basic ' + Buffer.from(`${sid}:${token}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ To: to, From: from || sender, Body: body }),
        });
        if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.message || `Twilio error ${r.status}`); }
        return { status: 'sent' };
      },
    };
  }
  return SIMULATOR;
}
const SIMULATOR = { name: 'simulated', async send() { return { status: 'simulated' }; } };

/** Send every queued message whose time has come (in each salon's own time zone). Safe to call repeatedly. */
export async function processDue(db, { provider = getProvider(), userId = null } = {}) {
  const rows = db.prepare(`SELECT o.*, u.timezone, u.business, u.sms_sender, u.slug FROM outbox o JOIN users u ON u.id = o.user_id
    WHERE o.status = 'queued' ${userId ? 'AND o.user_id = ?' : ''} ORDER BY o.id LIMIT 200`).all(...(userId ? [userId] : []));
  let done = 0;
  for (const r of rows) {
    const now = nowIn(r.timezone);
    if (r.due_date > now.date || (r.due_date === now.date && r.due_min > now.minutes)) continue;
    // claim first so two overlapping runs can't double-send
    // the public demo salon never sends real texts
    const prov = r.slug === 'demo' ? SIMULATOR : provider;
    if (db.prepare("UPDATE outbox SET status = 'sent', provider = ? WHERE id = ? AND status = 'queued'").run(prov.name, r.id).changes === 0) continue;
    try {
      const res = await prov.send({ to: r.to_phone, body: r.body, from: (r.sms_sender || r.business).replace(/[^A-Za-z0-9 ]/g, '').slice(0, 11) || 'Salon' });
      db.prepare("UPDATE outbox SET status = ?, sent_at = datetime('now') WHERE id = ?").run(res.status, r.id);
      done++;
    } catch (e) {
      db.prepare("UPDATE outbox SET status = 'failed', error = ? WHERE id = ?").run(String(e.message).slice(0, 200), r.id);
    }
  }
  return { processed: done };
}

export function startScheduler(db, intervalMs = 30000) {
  const t = setInterval(() => processDue(db).catch((e) => console.error('SMS scheduler:', e.message)), intervalMs);
  t.unref();
  return t;
}
