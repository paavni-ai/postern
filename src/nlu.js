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
  ['colour', 'color', 'dye', 'tint', 'highlight', 'balayage', 'foil', 'toner', 'bleach', 'gray', 'grey', 'ombre', 'root', 'regrowth'],
  ['beard', 'moustache', 'mustache', 'goatee', 'shave'],
  ['blow', 'blowdry', 'blowout', 'style', 'styling', 'updo', 'curl', 'straighten'],
  ['treatment', 'keratin', 'condition', 'conditioning', 'smoothing', 'mask', 'repair', 'spa', 'scalp'],
  ['wax', 'waxing', 'hair removal', 'brazilian', 'hollywood', 'bikini'],
  ['brow', 'eyebrow', 'lash', 'lashes', 'threading', 'thread'],
  ['nail', 'manicure', 'pedicure', 'mani', 'pedi', 'gel', 'shellac', 'acrylic', 'polish'],
  ['massage', 'facial', 'scrub', 'relaxation', 'body'],
  ['kid', 'child', 'children', 'junior', 'boy', 'girl'],
];
// Words customers use for a variant (hair length etc). Matched against variant names.
const VARIANT_SYNONYMS = [
  ['short', 'pixie', 'bob', 'chin', 'buzz'], ['medium', 'mid', 'shoulder', 'midlength', 'regular'], ['long', 'waist', 'past shoulder', 'extra'],
  ['full', 'whole'], ['half', 'partial'],
];

/** Optimal-string-alignment distance (adjacent swaps count as one edit, so "hiarcut" ~ "haircut"). */
export function editDistance(a, b) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > 2) return 3;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const c = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + c);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}
/** Same word, allowing a typo (1 edit for 5+ letters, 2 for 8+). */
function typoWord(a, b) {
  if (a === b) return true;
  const n = Math.min(a.length, b.length);
  if (n < 5) return false;
  return editDistance(a, b) <= (n >= 8 ? 2 : 1);
}
/** `name` is the word on the menu, `typed` what the customer wrote: a typo of it, or a clear abbreviation ("pedi" -> pedicure). */
export function closeWord(name, typed) {
  if (typoWord(name, typed)) return true;
  return typed.length >= 4 && name.length - typed.length <= 5 && name.startsWith(typed);
}
const groupsOf = (word) => {
  const w = stem(word);
  return GROUPS.filter((g) => g.some((x) => x === w || x === word || typoWord(x, w))).map((g) => g[0]);
};

function scoreName(words, text, name) {
  const nameWords = contentTokens(name);
  if (!nameWords.length) return 0;
  const nameGroups = new Set(nameWords.flatMap(groupsOf));
  let score = 0;
  if (norm(text).includes(norm(name))) score += 10;
  for (const w of words) {
    const sw = stem(w);
    if (nameWords.some((nw) => closeWord(nw, sw))) score += 4; // the customer used the service's own word (typos allowed)
    else {
      const hit = groupsOf(w).filter((g) => nameGroups.has(g));
      if (hit.length) score += 2 + (hit.some((g) => nameWords.includes(g)) ? 1 : 0); // name literally contains the group head ("cut")
    }
  }
  if (words.join('').includes(nameWords.join(''))) score += 2;
  return score;
}

function pickBest(scored) {
  scored = scored.filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
  if (!scored.length) return { match: null, candidates: [] };
  const top = scored[0].score;
  const best = scored.filter((x) => x.score === top);
  return { match: best.length === 1 && (top >= 3 || scored.length === 1) ? best[0].s : null, candidates: best.map((x) => x.s) };
}

/** Returns { match, candidates } - match is set only when exactly one service clearly fits. */
export function matchService(text, services) {
  const words = tokens(text).filter((w) => !STOP.has(w));
  if (!words.length) return { match: null, candidates: [] };
  return pickBest(services.map((s) => ({ s, score: scoreName(words, text, s.name) })));
}

/** Which of a service's variants does the text name? ("long hair", "shoulder length", "mid") */
export function matchVariant(text, service) {
  if (!service.variants?.length) return null;
  const words = tokens(text).map(stem).concat(tokens(text));
  const scored = service.variants.map((v) => {
    const vw = tokens(v.name).map(stem);
    let score = 0;
    for (const w of words) {
      if (vw.some((x) => closeWord(x, w))) score += 3;
      else for (const g of VARIANT_SYNONYMS) if (g.includes(w) && vw.some((x) => g.includes(x))) score += 2;
    }
    return { v, score };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
  if (!scored.length) return null;
  return scored.length === 1 || scored[0].score > scored[1].score ? scored[0].v : null;
}

const JOINERS = /\s*(?:,|&|\+|\band\b|\bplus\b|\bwith a\b|\balso\b|\bthen\b)\s*/;
/**
 * Understand "arms and legs wax", "long haircut", "the full body bundle", "nails".
 * -> { items: [{type, id, variant_id}], category, candidates }
 *  - bundles win when the text clearly names one
 *  - several services in one message are each picked up
 */
export function matchMenu(text, menu) {
  const out = { items: [], category: null, candidates: [] };
  const words = tokens(text).filter((w) => !STOP.has(w));
  if (!words.length) return out;
  // 1. a bundle the customer names
  const bundle = pickBest(menu.bundles.map((b) => ({ s: b, score: scoreName(words, text, b.name) + (/\b(bundle|package|combo|deal)\b/.test(norm(text)) ? 1 : 0) })));
  const bundleWanted = bundle.match && (norm(text).includes(norm(bundle.match.name)) || /\b(bundle|package|combo|deal)\b/.test(norm(text)));
  if (bundleWanted) { out.items.push({ type: 'bundle', id: bundle.match.id, variant_id: null }); return out; }
  // 2a. every service whose own distinguishing words all appear ("arms legs and underarms wax" -> three waxes).
  //     Words shared by 3+ services ("cut", "wax") don't distinguish anything, so they are not required.
  const textWords = tokens(text).map(stem);
  const freq = new Map();
  for (const sv of menu.services) for (const w of new Set(contentTokens(sv.name).filter((x) => x.length > 1))) freq.set(w, (freq.get(w) || 0) + 1);
  const whole = menu.services.filter((sv) => {
    const specific = [...new Set(contentTokens(sv.name).filter((x) => x.length > 1))].filter((w) => freq.get(w) < 3);
    return specific.length > 0 && specific.every((w) => textWords.some((t) => closeWord(w, t)));
  });
  if (whole.length) {
    out.items = whole.map((sv) => ({ type: 'service', id: sv.id, variant_id: matchVariant(text, sv)?.id ?? null }));
    return out;
  }
  // 2b. services, one segment at a time ("arms and legs wax" -> "arms", "legs wax")
  const segments = norm(text).split(JOINERS).filter((x) => contentTokens(x).length);
  const seen = new Set();
  const pushService = (svc, segText) => {
    if (seen.has(svc.id)) return;
    seen.add(svc.id);
    out.items.push({ type: 'service', id: svc.id, variant_id: matchVariant(segText, svc)?.id ?? matchVariant(text, svc)?.id ?? null });
  };
  for (const seg of segments.length ? segments : [text]) {
    let r = matchService(seg, menu.services);
    // "arms and legs wax": the segment "arms" alone is ambiguous - borrow the rest of the message ("wax")
    if (!r.match && segments.length > 1) r = matchService(`${seg} ${text}`, menu.services.filter((s) => r.candidates.includes(s)));
    if (r.match) pushService(r.match, seg);
    else for (const c of r.candidates) out.candidates.push(c);
  }
  if (out.items.length) { out.candidates = []; return out; }
  // 3. a whole category ("what nails do you do")
  const cat = pickBest(menu.categories.map((c) => ({ s: c, score: scoreName(words, text, c.name) }))).match;
  if (cat) out.category = cat;
  return out;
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
  if (/\b(deals?|specials?|discounts?|promos?|promotions?|bundles?|packages?|combos?|members?|memberships?|loyalty|vouchers?)\b/.test(t)) return 'deals';
  if (/\b(services?|offer|menu|do you do|what do you|categories)\b/.test(t)) return 'services';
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
