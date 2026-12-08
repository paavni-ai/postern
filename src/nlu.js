// Tiny, deterministic natural-language understanding for a salon front desk.
// No AI service, no API key, no cost - and fully unit-testable. Swap `understand()` for an LLM later.
import { addDays, dowIndex, isValidDate } from './util.js';

const WEEKDAYS = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const MONTH_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const STOP = new Set('a an the i me my we our you your to of for on in at is are am be do does can could would like want need please hi hello hey with and or it its this that what when where how much any have has there some get just im ill id ive'.split(' '));

export const norm = (s) => String(s).toLowerCase().replace(/[’']/g, "'").trim();
export const tokens = (s) => norm(s).replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
const stem = (w) => (w.length > 3 ? w.replace(/(ing|es|s)$/, '') : w);
const contentTokens = (s) => tokens(s).filter((w) => !STOP.has(w)).map(stem);

// ---------- dates ----------
function ymd(year, month, day) {
  const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return isValidDate(iso) ? iso : null;
}
function futureYmd(now, month, day) {
  const y = Number(now.slice(0, 4));
  let iso = ymd(y, month, day);
  if (iso && iso < now) iso = ymd(y + 1, month, day);
  return iso;
}

export function parseDate(text, now) {
  const t = norm(text);
  let m;
  if ((m = t.match(/\b\d{4}-\d{2}-\d{2}\b/)) && isValidDate(m[0])) return m[0];
  if (/\bday after tomorrow\b/.test(t)) return addDays(now, 2);
  if (/\b(tomorrow|tmrw|tmw|tomorow)\b/.test(t)) return addDays(now, 1);
  if (/\b(today|tonight|this (morning|afternoon|arvo|evening))\b/.test(t)) return now;

  if ((m = t.match(/\b(\d{1,2})[\/-](\d{1,2})(?:[\/-](\d{2,4}))?\b/))) {
    const [d, mo] = [Number(m[1]), Number(m[2])];
    if (m[3]) { const y = Number(m[3]) < 100 ? 2000 + Number(m[3]) : Number(m[3]); const iso = ymd(y, mo, d); if (iso) return iso; }
    else { const iso = futureYmd(now, mo, d); if (iso) return iso; }
  }
  if ((m = t.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:of\\s+)?${MONTH_RE}\\b`)))) return futureYmd(now, MONTHS[m[2].slice(0, 3)], Number(m[1]));
  if ((m = t.match(new RegExp(`\\b${MONTH_RE}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`)))) return futureYmd(now, MONTHS[m[1].slice(0, 3)], Number(m[2]));
  if ((m = t.match(/\b(sun(?:day)?|mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?)\b/))) {
    const target = WEEKDAYS[m[1].slice(0, 3)];
    let diff = (target - dowIndex(now) + 7) % 7;
    if (diff === 0) diff = 7;
    return addDays(now, diff);
  }
  if ((m = t.match(/\b(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)\b/))) {
    const day = Number(m[1]);
    const y = Number(now.slice(0, 4)), mo = Number(now.slice(5, 7));
    let iso = ymd(y, mo, day);
    if (!iso || iso < now) { const ny = mo === 12 ? y + 1 : y, nm = mo === 12 ? 1 : mo + 1; iso = ymd(ny, nm, day); }
    return iso;
  }
  return null;
}

// ---------- times ----------
const hhmm = (h, m = 0) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
function to24(h, ap) {
  if (ap) { const pm = ap.startsWith('p'); return pm ? (h % 12) + 12 : h % 12; }
  if (h >= 1 && h <= 7) return h + 12;        // "at 3" at a salon means 3pm
  return h;
}
/** -> { exact } | { from?, to? } | null.  `bare` accepts a lone number ("3") when we just asked for a time. */
export function parseTime(text, { bare = false } = {}) {
  const t = norm(text).replace(/a\.m\./g, 'am').replace(/p\.m\./g, 'pm');
  if (/\b(noon|midday)\b/.test(t)) return { exact: '12:00' };
  let m = t.match(/\b(after|from|before|by|around|about|at)?\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/);
  if (m && Number(m[2]) <= 12) return shape(m[1], to24(Number(m[2]), m[4]), Number(m[3] || 0));
  m = t.match(/\b(after|from|before|by|around|about|at)?\s*([01]?\d|2[0-3]):([0-5]\d)\b/);
  if (m) return shape(m[1], Number(m[2]), Number(m[3]));
  m = t.match(/\b(at|around|about|after|before|by|from)\s+(\d{1,2})\b(?!\s*(?:st|nd|rd|th|\/|-|:|\d))/);
  if (m && Number(m[2]) <= 23) return shape(m[1], to24(Number(m[2]), null), 0);
  if (bare && (m = t.match(/^\s*(\d{1,2})\s*$/)) && Number(m[1]) <= 23) return shape(null, to24(Number(m[1]), null), 0);
  if (/\b(morning)\b/.test(t)) return { from: '08:00', to: '12:00' };
  if (/\b(afternoon|arvo)\b/.test(t)) return { from: '12:00', to: '17:00' };
  if (/\b(evening|after work)\b/.test(t)) return { from: '17:00', to: '21:00' };
  return null;
}
function shape(mod, h, min) {
  const time = hhmm(h, min);
  if (mod === 'after' || mod === 'from') return { from: time };
  if (mod === 'before' || mod === 'by') return { to: time };
  return { exact: time };
}

// ---------- contact details ----------
export function parsePhone(text) {
  const m = String(text).match(/\+?\d[\d\s().-]{6,}\d/);
  if (!m || /^\d{4}-\d{2}-\d{2}$/.test(m[0].trim())) return null;
  const digits = m[0].replace(/\D/g, '');
  return digits.length >= 8 && digits.length <= 15 ? m[0].trim().replace(/\s+/g, ' ') : null;
}
export const digitsOnly = (s) => String(s).replace(/\D/g, '');

const NOT_NAMES = new Set('yes no yeah yep nope ok okay sure cancel stop help hi hello hey thanks thank book booking appointment hours price prices'.split(' '));
export function parseName(text, { loose = false } = {}) {
  const raw = String(text).trim();
  let m = raw.match(/\b(?:my name is|my name's|name is|this is|i am|i'm|im|it's|its|call me|name:)\s+([A-Za-z][A-Za-z'’-]*(?:\s+[A-Za-z][A-Za-z'’-]*){0,2})/i);
  let name = m ? m[1] : null;
  if (!name && loose && /^[A-Za-z][A-Za-z'’ -]{0,40}$/.test(raw) && raw.split(/\s+/).length <= 3 && !NOT_NAMES.has(norm(raw))) name = raw;
  if (!name) return null;
  name = name.replace(/\s+(and|my|phone|number|mobile|is)\b.*$/i, '').trim();
  if (!name || NOT_NAMES.has(norm(name))) return null;
  return name.split(/\s+/).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ').slice(0, 60);
}

// ---------- services ----------
const GROUPS = [
  ['cut', 'haircut', 'trim', 'fade', 'buzz', 'crop', 'clipper', 'shave'],
  ['colour', 'color', 'dye', 'tint', 'highlight', 'balayage', 'foil', 'toner', 'bleach', 'gray', 'grey'],
  ['beard', 'moustache', 'mustache', 'goatee', 'shave'],
  ['blow', 'blowdry', 'blowout', 'style', 'styling', 'updo', 'curl', 'straighten'],
  ['treatment', 'keratin', 'condition', 'conditioning', 'smoothing', 'mask', 'repair'],
  ['kid', 'child', 'children', 'junior', 'boy', 'girl'],
];
const groupsOf = (word) => GROUPS.filter((g) => g.includes(stem(word)) || g.includes(word)).map((g) => g[0]);

/** Returns { match, candidates } - match is set only when exactly one service clearly fits. */
export function matchService(text, services) {
  const words = tokens(text).filter((w) => !STOP.has(w));
  if (!words.length) return { match: null, candidates: [] };
  const joined = words.join('');
  const scored = services.map((s) => {
    const nameWords = contentTokens(s.name);
    const nameGroups = new Set(nameWords.flatMap(groupsOf));
    let score = 0;
    if (norm(text).includes(norm(s.name))) score += 10;
    for (const w of words) {
      const sw = stem(w);
      if (nameWords.includes(sw)) score += 3;
      else {
        const hit = groupsOf(w).filter((g) => nameGroups.has(g));
        if (hit.length) score += 2 + (hit.some((g) => nameWords.includes(g)) ? 1 : 0); // name literally contains the group head ("cut")
      }
    }
    if (joined.includes(nameWords.join('')) && nameWords.length) score += 2;
    return { s, score };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
  if (!scored.length) return { match: null, candidates: [] };
  const top = scored[0].score;
  const best = scored.filter((x) => x.score === top);
  return { match: best.length === 1 && (top >= 3 || scored.length === 1) ? best[0].s : null, candidates: best.map((x) => x.s) };
}

export function matchStaff(text, staff) {
  const t = ` ${tokens(text).join(' ')} `;
  return staff.find((s) => t.includes(` ${tokens(s.name).join(' ')} `)) || null;
}

// ---------- intents ----------
export function detectIntent(text) {
  const t = norm(text);
  if (/\b(cancel|call (it )?off|can'?t make it|cant make it|reschedul|change my (booking|appointment))/.test(t)) return 'cancel';
  if (/\b(human|real person|someone|speak to|talk to|owner|manager|call me back|callback|call back|leave a message|take a message|message for)\b/.test(t)) return 'message';
  if (/\b(book|booking|appointment|appt|reserve|schedule|availab|any slots?|free (time|slot)|come in|squeeze me|fit me)\b/.test(t)) return 'book';
  if (/\b(how much|price|prices|pricing|cost|costs|rates?|charge|fee|fees|cheap|expensive)\b/.test(t)) return 'price';
  if (/\b(open|opening|close|closing|closed|hours|what time|when are you|trading)\b/.test(t)) return 'hours';
  if (/\b(where|address|located|location|find you|directions|suburb|street)\b/.test(t)) return 'location';
  if (/\b(services?|offer|menu|do you do|what do you)\b/.test(t)) return 'services';
  if (/^(hi|hello|hey|hiya|howdy|g'?day|good (morning|afternoon|evening)|yo)\b/.test(t)) return 'greeting';
  if (/\b(thanks|thank you|thx|cheers|ta|appreciate)\b/.test(t)) return 'thanks';
  if (/\b(bye|goodbye|see ya|see you|that'?s all|nothing else)\b/.test(t)) return 'bye';
  return null;
}
export const isYes = (text) => /^\s*(y|yes|yeah|yep|yup|yea|sure|ok|okay|correct|confirm|confirmed|that'?s right|sounds good|perfect|please do|do it|go ahead|book it|absolutely|definitely)\b/i.test(text);
export const isNo = (text) => /^\s*(n|no|nope|nah|not really|don'?t|do not|never ?mind|nevermind|stop|forget it)\b/i.test(text);

/** Best matching FAQ for a message, or null. */
export function matchFaq(text, faqs) {
  const q = new Set(contentTokens(text));
  if (!q.size) return null;
  let best = null, bestScore = 0;
  for (const f of faqs) {
    const kw = new Set(contentTokens(`${f.keywords} ${f.keywords}`));
    const qt = new Set(contentTokens(f.question));
    let score = 0;
    for (const w of q) { if (kw.has(w)) score += 2; else if (qt.has(w)) score += 1; }
    if (score > bestScore) { best = f; bestScore = score; }
  }
  return bestScore >= 2 ? best : null;
}
