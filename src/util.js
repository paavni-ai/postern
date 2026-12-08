// Date/time/money helpers. Dates are "YYYY-MM-DD", times are "HH:MM" - both in the BUSINESS's local time.

const pad = (n) => String(n).padStart(2, '0');
export const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
export const DAY_NAMES = { sun: 'Sunday', mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The business's current local date and time. POSTERN_NOW="YYYY-MM-DDTHH:MM" pins it for tests/demos. */
export function nowIn(tz = 'Australia/Sydney') {
  if (process.env.POSTERN_NOW) {
    const [date, time] = process.env.POSTERN_NOW.split('T');
    return { date, time, minutes: toMin(time) };
  }
  let parts;
  try {
    parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date()).map((p) => [p.type, p.value]));
  } catch {
    return nowIn('Australia/Sydney');
  }
  const time = `${parts.hour}:${parts.minute}`;
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time, minutes: toMin(time) };
}

export const toMin = (hhmm) => { const [h, m] = String(hhmm).split(':').map(Number); return h * 60 + m; };
export const fromMin = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
export const isValidTime = (s) => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);

export function isValidDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = Date.parse(s + 'T00:00:00Z');
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s;
}
export const addDays = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
export const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
export const dayKey = (iso) => DAYS[new Date(iso + 'T00:00:00Z').getUTCDay()];
export const dowIndex = (iso) => new Date(iso + 'T00:00:00Z').getUTCDay();

export function fmtTime(hhmm) {
  let [h, m] = hhmm.split(':').map(Number);
  const ap = h >= 12 ? 'pm' : 'am';
  h = h % 12 || 12;
  return m ? `${h}:${pad(m)} ${ap}` : `${h} ${ap}`;
}
export function fmtDate(iso, now) {
  const d = new Date(iso + 'T00:00:00Z');
  const base = `${DAY_NAMES[DAYS[d.getUTCDay()]].slice(0, 3)} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
  if (now) {
    const diff = daysBetween(now, iso);
    if (diff === 0) return `today (${base})`;
    if (diff === 1) return `tomorrow (${base})`;
  }
  return base;
}
export function fmtMoney(cents, currency = 'AUD') {
  try { return new Intl.NumberFormat('en-AU', { style: 'currency', currency, minimumFractionDigits: cents % 100 ? 2 : 0 }).format(cents / 100); }
  catch { return `${(cents / 100).toFixed(2)} ${currency}`; }
}

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
export const slugify = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'salon';

export const DEFAULT_HOURS = {
  mon: null, tue: { open: '09:00', close: '17:00' }, wed: { open: '09:00', close: '17:00' }, thu: { open: '09:00', close: '19:00' },
  fri: { open: '09:00', close: '19:00' }, sat: { open: '09:00', close: '15:00' }, sun: null,
};

export const roundUp = (n, step) => Math.ceil(n / step) * step;

/** "0412 345 678" -> "+61412345678" (country code without '+', default Australia). null if it can't be a phone number. */
export function normalizePhone(raw, cc = '61') {
  let d = String(raw || '').replace(/[^\d+]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  else if (d.startsWith('00')) d = d.slice(2);
  else if (d.startsWith('0')) d = cc + d.slice(1);
  else if (d.length <= 10 && !d.startsWith(cc)) d = cc + d;
  return /^\d{9,15}$/.test(d) ? '+' + d : null;
}
