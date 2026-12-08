import { addDays, nowIn } from './util.js';
import { parseHours } from './availability.js';

/** Dashboard numbers for one salon. */
export function dashboard(db, biz) {
  const now = nowIn(biz.timezone);
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const uid = biz.id;
  const since = "datetime('now', '-30 days')";

  const today = db.prepare("SELECT * FROM bookings WHERE user_id = ? AND date = ? AND status != 'cancelled' ORDER BY start_min").all(uid, now.date);
  const week = [];
  for (let i = 0; i < 7; i++) {
    const date = addDays(now.date, i);
    week.push({ date, count: one("SELECT COUNT(*) AS n FROM bookings WHERE user_id = ? AND date = ? AND status != 'cancelled'", uid, date).n });
  }
  const chat = one(`SELECT COUNT(*) AS n, COALESCE(SUM(price_cents), 0) AS cents, COALESCE(SUM(after_hours), 0) AS after FROM bookings WHERE user_id = ? AND source = 'chat' AND status != 'cancelled' AND created_at >= ${since}`, uid);
  const convs = one(`SELECT COUNT(*) AS n, COALESCE(SUM(outcome = 'booked'), 0) AS booked FROM conversations WHERE user_id = ? AND created_at >= ${since}`, uid);
  const hours = parseHours(biz.hours);
  return {
    now,
    today,
    week,
    bookings_30d: chat.n,
    revenue_30d_cents: chat.cents,
    after_hours_30d: chat.after,
    conversations_30d: convs.n,
    conversion_pct: convs.n ? Math.round((convs.booked / convs.n) * 100) : null,
    open_callbacks: one('SELECT COUNT(*) AS n FROM callbacks WHERE user_id = ? AND handled = 0', uid).n,
    upcoming: one("SELECT COUNT(*) AS n FROM bookings WHERE user_id = ? AND status = 'confirmed' AND date >= ?", uid, now.date).n,
    late_cancels_30d: one(`SELECT COUNT(*) AS n FROM bookings WHERE user_id = ? AND late_cancel = 1 AND created_at >= ${since}`, uid).n,
    setup: {
      services: one('SELECT COUNT(*) AS n FROM services WHERE user_id = ? AND active = 1', uid).n > 0,
      hours: Object.values(hours).some((h) => h && h.open),
      address: !!biz.address.trim(),
      faqs: one('SELECT COUNT(*) AS n FROM faqs WHERE user_id = ?', uid).n > 0,
      tested: one('SELECT COUNT(*) AS n FROM conversations WHERE user_id = ?', uid).n > 0,
    },
  };
}
