import { addDays, dayKey, daysBetween, fromMin, toMin } from './util.js';

export const parseHours = (json) => { try { return JSON.parse(json || '{}'); } catch { return {}; } };

/** Opening window for a date: { open, close } in minutes, or null if closed. */
export function dayWindow(biz, date) {
  const h = parseHours(biz.hours)[dayKey(date)];
  return h && h.open && h.close ? { open: toMin(h.open), close: toMin(h.close) } : null;
}
export const isOpenNow = (biz, now) => {
  const w = dayWindow(biz, now.date);
  return !!w && now.minutes >= w.open && now.minutes < w.close;
};

/** People who can perform this service. If a salon has no staff set up, it's a single anonymous chair. */
export function eligibleStaff(allStaff, mapping, serviceIds, preferId = null) {
  if (!allStaff.length) return [{ id: null, name: '' }];
  const need = [].concat(serviceIds);
  let list = allStaff.filter((s) => s.active && (!mapping.has(s.id) || need.every((id) => mapping.get(s.id).has(id))));
  if (preferId) list = list.filter((s) => s.id === preferId);
  return list;
}

/**
 * Free start times on a date.
 * @returns [{ time: 'HH:MM', staff: {id,name} }]  (one entry per start time; first free person assigned)
 */
export function freeSlots({ biz, service, date, staff, dayBookings, now, preferId = null, ignoreRules = false }) {
  const win = dayWindow(biz, date);
  if (!win) return [];
  if (!ignoreRules) {
    if (daysBetween(now.date, date) < 0 || daysBetween(now.date, date) > biz.max_days_ahead) return [];
  }
  const step = biz.slot_step_min || 30;
  const earliest = ignoreRules ? -1 : (date === now.date ? now.minutes + biz.min_notice_hours * 60 : (date < now.date ? Infinity : -1));
  const out = [];
  for (let t = Math.ceil(win.open / step) * step; t + service.duration_min <= win.close; t += step) {
    if (t < earliest) continue;
    const free = staff.find((p) => !dayBookings.some((b) => b.status !== 'cancelled' && (b.staff_id ?? null) === (p.id ?? null) && b.start_min < t + service.duration_min && b.end_min > t));
    if (free) out.push({ time: fromMin(t), staff: free });
  }
  return out;
}

/** Pick up to `n` representative times, spread across the day. */
export function spread(slots, n = 6) {
  if (slots.length <= n) return slots;
  const out = [];
  for (let i = 0; i < n; i++) out.push(slots[Math.round((i * (slots.length - 1)) / (n - 1))]);
  return out;
}

export function applyPreference(slots, pref) {
  if (!pref) return slots;
  if (pref.exact) return slots.filter((s) => s.time === pref.exact);
  return slots.filter((s) => (!pref.from || s.time >= pref.from) && (!pref.to || s.time < pref.to));
}

export function nearest(slots, exact, n = 3) {
  const target = toMin(exact);
  return [...slots].sort((a, b) => Math.abs(toMin(a.time) - target) - Math.abs(toMin(b.time) - target)).slice(0, n).sort((a, b) => a.time.localeCompare(b.time));
}

/** First days (from `from`, inclusive) that have any availability. */
export function nextAvailableDays({ biz, service, from, staff, bookingsByDate, now, preferId, limit = 3, horizon = 21 }) {
  const days = [];
  for (let i = 0; i < horizon && days.length < limit; i++) {
    const date = addDays(from, i);
    const slots = freeSlots({ biz, service, date, staff, dayBookings: bookingsByDate(date), now, preferId });
    if (slots.length) days.push({ date, slots });
  }
  return days;
}
