import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { tx } from './db.js';
import {
  COOKIE, cookieHeader, createLimiter, createSession, destroySession, fakeVerify, getSessionUser,
  hashPassword, parseCookies, validateEmail, validatePassword, verifyPassword,
} from './auth.js';
import { HttpError, addDays, isValidDate, isValidTime, nowIn, toMin } from './util.js';
import { eligibleStaff, freeSlots, isOpenNow, parseHours } from './availability.js';
import {
  bookingsOn, cancelBooking, createBooking, getBiz, getBizBySlug, getFaqs, getServices, getStaff, staffMapping,
} from './store.js';
import { greeting, handleMessage } from './bot.js';
import { dashboard } from './insights.js';
import { addDefaultFaqs, addSampleSalon, defaultHoursJson, makeSlug } from './seed.js';

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };
const CURRENCIES = ['AUD', 'USD', 'GBP', 'EUR', 'NZD', 'CAD', 'INR', 'SGD'];
const TONES = ['friendly', 'casual', 'professional'];
const DAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const OUTCOME_RANK = { chat: 0, answered: 1, cancelled: 2, message: 3, booked: 4 };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---- input helpers ----
const str = (v, max, { required = false, label = 'Field' } = {}) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (required && !s) throw new HttpError(400, `${label} is required.`);
  if (s.length > max) throw new HttpError(400, `${label} is too long (max ${max} characters).`);
  return s;
};
const int = (v, lo, hi, label) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < lo || n > hi) throw new HttpError(400, `${label} must be a whole number between ${lo} and ${hi}.`);
  return n;
};
const id = (v) => { const n = Number(v); if (!Number.isInteger(n) || n <= 0) throw new HttpError(404, 'Not found.'); return n; };
const dateOf = (v, label = 'Date') => { if (!isValidDate(v)) throw new HttpError(400, `${label} must be a valid date (YYYY-MM-DD).`); return v; };

function validHours(h) {
  if (!h || typeof h !== 'object') throw new HttpError(400, 'Opening hours are invalid.');
  const out = {};
  for (const d of DAY_KEYS) {
    const v = h[d];
    if (!v) { out[d] = null; continue; }
    if (!isValidTime(v.open) || !isValidTime(v.close) || toMin(v.open) >= toMin(v.close)) throw new HttpError(400, `Opening time must be before closing time (${d.toUpperCase()}).`);
    out[d] = { open: v.open, close: v.close };
  }
  return out;
}
function validTz(tz) {
  try { new Intl.DateTimeFormat('en-AU', { timeZone: tz }); return tz; } catch { throw new HttpError(400, 'Unknown time zone.'); }
}

const PROFILE_COLS = ['id', 'email', 'name', 'is_admin', 'business', 'slug', 'phone', 'address', 'timezone', 'currency', 'hours', 'bot_name', 'greeting', 'tone', 'brand_color', 'min_notice_hours', 'max_days_ahead', 'slot_step_min', 'cancel_hours', 'cancel_policy'];
const profile = (u) => { const o = {}; for (const c of PROFILE_COLS) o[c] = u[c]; o.is_admin = !!u.is_admin; o.hours = parseHours(u.hours); return o; };

export function createApp(db, { publicDir = resolve('public'), limits = {} } = {}) {
  const routes = [];
  const route = (method, path, handler, { auth = true } = {}) => {
    const keys = [];
    const re = new RegExp('^' + path.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '/?$');
    routes.push({ method, re, keys, handler, auth });
  };
  const authLimiter = createLimiter(10, 15 * 60 * 1000);
  const signupLimiter = createLimiter(limits.signup ?? 20, 60 * 60 * 1000);
  const chatLimiter = createLimiter(limits.chat ?? 120, 10 * 60 * 1000);

  const own = (table, userId, rowId) => {
    const row = db.prepare(`SELECT * FROM ${table} WHERE id = ? AND user_id = ?`).get(id(rowId), userId);
    if (!row) throw new HttpError(404, 'Not found.');
    return row;
  };
  const startSession = (ctx, userId) => { const s = createSession(db, userId); ctx.setCookie = cookieHeader(s.token, s.maxAge, ctx.secure); };

  // ======================= auth =======================
  route('POST', '/api/auth/signup', (ctx) => {
    signupLimiter.check(ctx.ip);
    const email = validateEmail(ctx.body.email);
    validatePassword(ctx.body.password);
    const name = str(ctx.body.name, 100, { required: true, label: 'Name' });
    const business = str(ctx.body.business, 120, { required: true, label: 'Salon name' });
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) throw new HttpError(409, 'An account with that email already exists. Try logging in.');
    const uid = tx(db, () => {
      const r = db.prepare(`INSERT INTO users (email, name, pw, business, slug, hours, cancel_policy) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(email, name, hashPassword(ctx.body.password), business, makeSlug(db, business), defaultHoursJson(), 'Please give at least 24 hours notice to cancel or change a booking. Late cancellations may incur a fee.');
      addDefaultFaqs(db, Number(r.lastInsertRowid));
      return Number(r.lastInsertRowid);
    });
    startSession(ctx, uid);
    ctx.status = 201;
    return { user: profile(getBiz(db, uid)) };
  }, { auth: false });

  route('POST', '/api/auth/login', (ctx) => {
    const email = String(ctx.body.email || '').trim().toLowerCase();
    const password = String(ctx.body.password || '');
    const key = `${ctx.ip}|${email}`;
    authLimiter.check(key);
    const u = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    if (!u) { fakeVerify(password); throw new HttpError(401, 'Incorrect email or password.'); }
    if (!verifyPassword(password, u.pw)) throw new HttpError(401, 'Incorrect email or password.');
    authLimiter.reset(key);
    startSession(ctx, u.id);
    return { user: profile(u) };
  }, { auth: false });

  route('POST', '/api/auth/logout', (ctx) => { destroySession(db, ctx.token); ctx.setCookie = cookieHeader('', 0, ctx.secure); return { ok: true }; }, { auth: false });
  route('GET', '/api/me', (ctx) => ({ user: profile(ctx.user) }));

  route('PATCH', '/api/business', (ctx) => {
    const b = ctx.body, u = ctx.user;
    const tone = TONES.includes(b.tone) ? b.tone : u.tone;
    const currency = CURRENCIES.includes(b.currency) ? b.currency : u.currency;
    const color = /^#[0-9a-fA-F]{6}$/.test(b.brand_color || '') ? b.brand_color : u.brand_color;
    const step = [15, 30, 60].includes(Number(b.slot_step_min)) ? Number(b.slot_step_min) : u.slot_step_min;
    db.prepare(`UPDATE users SET name = ?, business = ?, phone = ?, address = ?, timezone = ?, currency = ?, hours = ?, bot_name = ?, greeting = ?, tone = ?, brand_color = ?,
      min_notice_hours = ?, max_days_ahead = ?, slot_step_min = ?, cancel_hours = ?, cancel_policy = ? WHERE id = ?`).run(
      str(b.name, 100, { required: true, label: 'Your name' }), str(b.business, 120, { required: true, label: 'Salon name' }), str(b.phone, 40, { label: 'Phone' }), str(b.address, 200, { label: 'Address' }),
      b.timezone ? validTz(b.timezone) : u.timezone, currency, JSON.stringify(b.hours ? validHours(b.hours) : parseHours(u.hours)),
      str(b.bot_name, 30, { required: true, label: 'Assistant name' }), str(b.greeting, 300, { label: 'Greeting' }), tone, color,
      int(b.min_notice_hours ?? u.min_notice_hours, 0, 168, 'Minimum notice'), int(b.max_days_ahead ?? u.max_days_ahead, 1, 365, 'Booking window'), step,
      int(b.cancel_hours ?? u.cancel_hours, 0, 168, 'Cancellation window'), str(b.cancel_policy, 400, { label: 'Cancellation policy' }), u.id);
    return { user: profile(getBiz(db, u.id)) };
  });

  route('POST', '/api/me/password', (ctx) => {
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(ctx.user.id);
    if (!verifyPassword(String(ctx.body.current || ''), u.pw)) throw new HttpError(403, 'Current password is incorrect.');
    validatePassword(ctx.body.next);
    db.prepare('UPDATE users SET pw = ? WHERE id = ?').run(hashPassword(ctx.body.next), u.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
    startSession(ctx, u.id);
    return { ok: true };
  });

  const adminCount = () => db.prepare('SELECT COUNT(*) AS n FROM users WHERE is_admin = 1').get().n;
  route('DELETE', '/api/me', (ctx) => {
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(ctx.user.id);
    if (!verifyPassword(String(ctx.body.password || ''), u.pw)) throw new HttpError(403, 'Password is incorrect.');
    if (u.is_admin && adminCount() <= 1) throw new HttpError(409, 'You are the only admin. Make someone else an admin first.');
    db.prepare('DELETE FROM users WHERE id = ?').run(u.id);
    ctx.setCookie = cookieHeader('', 0, ctx.secure);
    return { ok: true };
  });

  // ======================= admin =======================
  const adminOnly = (ctx) => { if (!ctx.user.is_admin) throw new HttpError(403, 'Admins only.'); };
  route('GET', '/api/admin/stats', (ctx) => {
    adminOnly(ctx);
    const n = (sql) => db.prepare(sql).get().n;
    return {
      salons: n("SELECT COUNT(*) AS n FROM users WHERE slug != 'demo' OR slug IS NULL"), admins: adminCount(),
      new_7d: n("SELECT COUNT(*) AS n FROM users WHERE created_at >= datetime('now', '-7 days') AND slug != 'demo'"),
      bookings: n("SELECT COUNT(*) AS n FROM bookings WHERE source = 'chat'"), conversations: n('SELECT COUNT(*) AS n FROM conversations'),
      messages: n('SELECT COUNT(*) AS n FROM callbacks'), booked_value_cents: n("SELECT COALESCE(SUM(price_cents), 0) AS n FROM bookings WHERE status != 'cancelled'"),
    };
  });
  route('GET', '/api/admin/users', (ctx) => {
    adminOnly(ctx);
    return { users: db.prepare(`SELECT u.id, u.email, u.name, u.business, u.slug, u.is_admin, u.created_at,
      (SELECT COUNT(*) FROM bookings b WHERE b.user_id = u.id) AS bookings, (SELECT COUNT(*) FROM conversations c WHERE c.user_id = u.id) AS conversations
      FROM users u WHERE u.slug IS NOT 'demo' ORDER BY u.created_at DESC, u.id DESC`).all().map((u) => ({ ...u, is_admin: !!u.is_admin })) };
  });
  route('POST', '/api/admin/users/:id/admin', (ctx) => {
    adminOnly(ctx);
    const t = db.prepare('SELECT * FROM users WHERE id = ?').get(id(ctx.params.id));
    if (!t) throw new HttpError(404, 'User not found.');
    const make = ctx.body.is_admin === true;
    if (!make && t.is_admin && adminCount() <= 1) throw new HttpError(409, 'There must always be at least one admin.');
    db.prepare('UPDATE users SET is_admin = ? WHERE id = ?').run(make ? 1 : 0, t.id);
    return { ok: true };
  });
  route('DELETE', '/api/admin/users/:id', (ctx) => {
    adminOnly(ctx);
    const t = db.prepare('SELECT * FROM users WHERE id = ?').get(id(ctx.params.id));
    if (!t) throw new HttpError(404, 'User not found.');
    if (t.id === ctx.user.id) throw new HttpError(400, 'Use Settings to delete your own account.');
    if (t.is_admin && adminCount() <= 1) throw new HttpError(409, 'There must always be at least one admin.');
    db.prepare('DELETE FROM users WHERE id = ?').run(t.id);
    return { ok: true };
  });

  // ======================= services / staff / FAQs =======================
  route('GET', '/api/services', (ctx) => ({ services: getServices(db, ctx.user.id, false) }));
  const serviceFields = (b) => [str(b.name, 80, { required: true, label: 'Service name' }), int(b.duration_min, 5, 600, 'Duration (minutes)'), int(b.price_cents, 0, 10_000_000, 'Price'), b.active === false ? 0 : 1];
  route('POST', '/api/services', (ctx) => {
    const r = db.prepare('INSERT INTO services (user_id, name, duration_min, price_cents, active) VALUES (?, ?, ?, ?, ?)').run(ctx.user.id, ...serviceFields(ctx.body));
    ctx.status = 201;
    return { service: db.prepare('SELECT * FROM services WHERE id = ?').get(r.lastInsertRowid) };
  });
  route('PUT', '/api/services/:id', (ctx) => {
    const s = own('services', ctx.user.id, ctx.params.id);
    db.prepare('UPDATE services SET name = ?, duration_min = ?, price_cents = ?, active = ? WHERE id = ?').run(...serviceFields(ctx.body), s.id);
    return { service: db.prepare('SELECT * FROM services WHERE id = ?').get(s.id) };
  });
  route('DELETE', '/api/services/:id', (ctx) => { const s = own('services', ctx.user.id, ctx.params.id); db.prepare('DELETE FROM services WHERE id = ?').run(s.id); return { ok: true }; });

  const staffView = (userId) => {
    const map = staffMapping(db, userId);
    return getStaff(db, userId).map((s) => ({ ...s, active: !!s.active, service_ids: map.has(s.id) ? [...map.get(s.id)] : null }));
  };
  const saveStaffServices = (userId, staffId, ids) => {
    db.prepare('DELETE FROM staff_services WHERE staff_id = ?').run(staffId);
    if (!Array.isArray(ids)) return; // null/undefined = does every service
    const ins = db.prepare('INSERT OR IGNORE INTO staff_services (staff_id, service_id) VALUES (?, ?)');
    for (const sid of ids) { own('services', userId, sid); ins.run(staffId, Number(sid)); }
    if (!ids.length) throw new HttpError(400, 'Choose at least one service for this team member, or set them to do every service.');
  };
  route('GET', '/api/staff', (ctx) => ({ staff: staffView(ctx.user.id) }));
  route('POST', '/api/staff', (ctx) => tx(db, () => {
    const r = db.prepare('INSERT INTO staff (user_id, name) VALUES (?, ?)').run(ctx.user.id, str(ctx.body.name, 60, { required: true, label: 'Name' }));
    saveStaffServices(ctx.user.id, Number(r.lastInsertRowid), ctx.body.service_ids);
    ctx.status = 201;
    return { staff: staffView(ctx.user.id) };
  }));
  route('PUT', '/api/staff/:id', (ctx) => tx(db, () => {
    const s = own('staff', ctx.user.id, ctx.params.id);
    db.prepare('UPDATE staff SET name = ?, active = ? WHERE id = ?').run(str(ctx.body.name, 60, { required: true, label: 'Name' }), ctx.body.active === false ? 0 : 1, s.id);
    saveStaffServices(ctx.user.id, s.id, ctx.body.service_ids);
    return { staff: staffView(ctx.user.id) };
  }));
  route('DELETE', '/api/staff/:id', (ctx) => { const s = own('staff', ctx.user.id, ctx.params.id); db.prepare('DELETE FROM staff WHERE id = ?').run(s.id); return { staff: staffView(ctx.user.id) }; });

  route('GET', '/api/faqs', (ctx) => ({ faqs: getFaqs(db, ctx.user.id) }));
  const faqFields = (b) => [str(b.question, 200, { required: true, label: 'Question' }), str(b.answer, 800, { required: true, label: 'Answer' }), str(b.keywords, 200, { label: 'Keywords' })];
  route('POST', '/api/faqs', (ctx) => {
    const r = db.prepare('INSERT INTO faqs (user_id, question, answer, keywords) VALUES (?, ?, ?, ?)').run(ctx.user.id, ...faqFields(ctx.body));
    ctx.status = 201;
    return { faq: db.prepare('SELECT * FROM faqs WHERE id = ?').get(r.lastInsertRowid) };
  });
  route('PUT', '/api/faqs/:id', (ctx) => {
    const f = own('faqs', ctx.user.id, ctx.params.id);
    db.prepare('UPDATE faqs SET question = ?, answer = ?, keywords = ? WHERE id = ?').run(...faqFields(ctx.body), f.id);
    return { faq: db.prepare('SELECT * FROM faqs WHERE id = ?').get(f.id) };
  });
  route('DELETE', '/api/faqs/:id', (ctx) => { const f = own('faqs', ctx.user.id, ctx.params.id); db.prepare('DELETE FROM faqs WHERE id = ?').run(f.id); return { ok: true }; });

  route('POST', '/api/sample', (ctx) => {
    if (db.prepare('SELECT 1 FROM services WHERE user_id = ?').get(ctx.user.id)) throw new HttpError(409, 'Sample services can only be added when you have no services yet.');
    ctx.status = 201;
    return addSampleSalon(db, ctx.user.id);
  });

  // ======================= bookings =======================
  route('GET', '/api/bookings', (ctx) => {
    const now = nowIn(ctx.user.timezone);
    const from = ctx.query.get('from') ? dateOf(ctx.query.get('from'), 'From') : now.date;
    const to = ctx.query.get('to') ? dateOf(ctx.query.get('to'), 'To') : addDays(from, 14);
    return { now, bookings: db.prepare('SELECT * FROM bookings WHERE user_id = ? AND date >= ? AND date <= ? ORDER BY date, start_min').all(ctx.user.id, from, to) };
  });

  route('GET', '/api/availability', (ctx) => {
    const svc = own('services', ctx.user.id, ctx.query.get('service_id'));
    const date = dateOf(ctx.query.get('date'));
    const pref = ctx.query.get('staff_id') ? Number(ctx.query.get('staff_id')) : null;
    const people = eligibleStaff(getStaff(db, ctx.user.id), staffMapping(db, ctx.user.id), svc, pref);
    const slots = freeSlots({ biz: ctx.user, service: svc, date, staff: people, dayBookings: bookingsOn(db, ctx.user.id, date), now: nowIn(ctx.user.timezone), preferId: pref, ignoreRules: ctx.query.get('all') === '1' });
    return { slots: slots.map((s) => ({ time: s.time, staff_id: s.staff.id, staff_name: s.staff.name })) };
  });

  route('POST', '/api/bookings', (ctx) => {
    const svc = own('services', ctx.user.id, ctx.body.service_id);
    const date = dateOf(ctx.body.date);
    if (!isValidTime(ctx.body.time)) throw new HttpError(400, 'Time must be HH:MM.');
    const staffId = ctx.body.staff_id ? own('staff', ctx.user.id, ctx.body.staff_id).id : null;
    try {
      const b = createBooking(db, ctx.user, { service: svc, staffId, date, time: ctx.body.time, name: str(ctx.body.name, 80, { required: true, label: 'Customer name' }), phone: str(ctx.body.phone, 40, { label: 'Phone' }), source: 'manual', now: nowIn(ctx.user.timezone), force: ctx.body.force === true });
      ctx.status = 201;
      return { booking: b };
    } catch (e) {
      if (e.message === 'slot_taken') throw new HttpError(409, 'That time is no longer free. Pick another time (or tick "override" to double-book).');
      throw e;
    }
  });

  route('PATCH', '/api/bookings/:id', (ctx) => {
    const b = own('bookings', ctx.user.id, ctx.params.id);
    const status = ctx.body.status;
    if (!['confirmed', 'completed', 'no_show', 'cancelled'].includes(status)) throw new HttpError(400, 'Unknown status.');
    if (status === 'cancelled' && b.status !== 'cancelled') cancelBooking(db, ctx.user, b, nowIn(ctx.user.timezone));
    else db.prepare('UPDATE bookings SET status = ? WHERE id = ?').run(status, b.id);
    return { booking: db.prepare('SELECT * FROM bookings WHERE id = ?').get(b.id) };
  });

  // ======================= inbox =======================
  route('GET', '/api/conversations', (ctx) => ({
    conversations: db.prepare(`SELECT c.*, (SELECT body FROM messages m WHERE m.conversation_id = c.id AND m.role = 'customer' ORDER BY m.id DESC LIMIT 1) AS last_customer_message,
      (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count FROM conversations c WHERE c.user_id = ?
      AND EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.role = 'customer') ORDER BY c.updated_at DESC, c.id DESC LIMIT 100`).all(ctx.user.id).map((c) => ({ ...c, token: undefined, state: undefined })),
  }));
  route('GET', '/api/conversations/:id', (ctx) => {
    const c = own('conversations', ctx.user.id, ctx.params.id);
    return { conversation: { ...c, token: undefined, state: undefined }, messages: db.prepare('SELECT role, body, created_at FROM messages WHERE conversation_id = ? ORDER BY id').all(c.id) };
  });
  route('GET', '/api/callbacks', (ctx) => ({ callbacks: db.prepare('SELECT * FROM callbacks WHERE user_id = ? ORDER BY handled, id DESC LIMIT 200').all(ctx.user.id).map((c) => ({ ...c, handled: !!c.handled })) }));
  route('POST', '/api/callbacks/:id/handled', (ctx) => {
    const c = own('callbacks', ctx.user.id, ctx.params.id);
    db.prepare('UPDATE callbacks SET handled = ? WHERE id = ?').run(ctx.body.handled === false ? 0 : 1, c.id);
    return { ok: true };
  });
  route('GET', '/api/dashboard', (ctx) => dashboard(db, ctx.user));

  // ======================= public chat (no login) =======================
  route('GET', '/api/public/:slug/info', (ctx) => {
    const biz = getBizBySlug(db, ctx.params.slug);
    if (!biz) throw new HttpError(404, 'This salon could not be found.');
    return { business: biz.business, bot_name: biz.bot_name, brand_color: biz.brand_color, open_now: isOpenNow(biz, nowIn(biz.timezone)) };
  }, { auth: false });

  route('POST', '/api/public/:slug/chat', (ctx) => {
    chatLimiter.check(ctx.ip);
    const biz = getBizBySlug(db, ctx.params.slug);
    if (!biz) throw new HttpError(404, 'This salon could not be found.');
    const now = nowIn(biz.timezone);
    const text = typeof ctx.body.message === 'string' ? ctx.body.message.trim().slice(0, 500) : '';
    let conv = typeof ctx.body.token === 'string' && /^[0-9a-f]{32}$/.test(ctx.body.token)
      ? db.prepare('SELECT * FROM conversations WHERE token = ? AND user_id = ?').get(ctx.body.token, biz.id) : null;
    const isNew = !conv;
    if (!conv) {
      const token = randomBytes(16).toString('hex');
      const r = db.prepare('INSERT INTO conversations (user_id, token, after_hours) VALUES (?, ?, ?)').run(biz.id, token, isOpenNow(biz, now) ? 0 : 1);
      conv = db.prepare('SELECT * FROM conversations WHERE id = ?').get(r.lastInsertRowid);
    }
    const addMsg = db.prepare('INSERT INTO messages (conversation_id, role, body) VALUES (?, ?, ?)');
    if (!text) {
      if (!isNew) return { token: conv.token, replies: [], quick: [] };
      const g = greeting(biz, now);
      addMsg.run(conv.id, 'bot', g.text);
      return { token: conv.token, replies: [g.text], quick: g.quick };
    }
    if (db.prepare('SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ?').get(conv.id).n > 300) throw new HttpError(429, 'This chat is getting long. Please call us instead.');
    return tx(db, () => {
      addMsg.run(conv.id, 'customer', text);
      const r = handleMessage({ db, biz, conv: { ...conv, state: JSON.parse(conv.state || '{}') }, text, now });
      for (const reply of r.replies) addMsg.run(conv.id, 'bot', reply);
      const outcome = r.outcome && OUTCOME_RANK[r.outcome] > OUTCOME_RANK[conv.outcome] ? r.outcome : conv.outcome;
      db.prepare(`UPDATE conversations SET state = ?, outcome = ?, customer_name = ?, customer_phone = ?, updated_at = datetime('now') WHERE id = ?`).run(
        JSON.stringify(r.state), outcome, r.customer?.name || conv.customer_name, r.customer?.phone || conv.customer_phone, conv.id);
      return { token: conv.token, replies: r.replies, quick: r.quick };
    });
  }, { auth: false });

  // The embeddable chat page (allowed to be framed by any site, unlike the rest of the app)
  route('GET', '/b/:slug', async (ctx) => {
    const biz = getBizBySlug(db, ctx.params.slug);
    if (!biz) throw new HttpError(404, 'This salon could not be found.');
    ctx.raw = {
      type: 'text/html; charset=utf-8',
      body: await readFile(join(publicDir, 'chat.html')),
      headers: { 'X-Frame-Options': null, 'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors *; base-uri 'self'; form-action 'self'" },
    };
  }, { auth: false });

  // ======================= request pipeline =======================
  async function readBody(req) {
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > 1_000_000) throw new HttpError(413, 'Request too large.'); chunks.push(c); }
    if (!size) return {};
    try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8')); return v && typeof v === 'object' ? v : {}; }
    catch { throw new HttpError(400, 'Invalid JSON.'); }
  }
  const SECURITY = {
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  };
  async function serveStatic(pathname, res) {
    const rel = pathname === '/' ? '/index.html' : pathname === '/app' ? '/app.html' : pathname;
    const file = normalize(join(publicDir, rel));
    if (file !== publicDir && !file.startsWith(publicDir + sep)) throw new HttpError(404, 'Not found.');
    try {
      const data = await readFile(file);
      res.writeHead(200, { ...SECURITY, 'Content-Type': MIME[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(data);
    } catch { throw new HttpError(404, 'Not found.'); }
  }

  return async function handler(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const send = (status, type, body, extra = {}) => {
      const headers = { ...SECURITY, 'Content-Type': type, 'Cache-Control': 'no-store', ...extra };
      for (const k of Object.keys(headers)) if (headers[k] === null) delete headers[k];
      res.writeHead(status, headers);
      res.end(body);
    };
    try {
      const secure = req.headers['x-forwarded-proto'] === 'https' || !!req.socket.encrypted || process.env.COOKIE_SECURE === '1';
      const ctx = { req, res, url, query: url.searchParams, params: {}, body: {}, status: 200, secure, ip: req.socket.remoteAddress || '?' };
      ctx.token = parseCookies(req.headers.cookie)[COOKIE];
      let matched = null;
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = r.re.exec(url.pathname);
        if (m) { matched = r; r.keys.forEach((k, i) => (ctx.params[k] = decodeURIComponent(m[i + 1]))); break; }
      }
      if (!matched) {
        if (url.pathname.startsWith('/api/')) throw new HttpError(404, 'Not found.');
        if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed.');
        return await serveStatic(decodeURIComponent(url.pathname), res);
      }
      if (!['GET', 'HEAD'].includes(req.method)) {
        if (!/^application\/json/i.test(req.headers['content-type'] || '')) throw new HttpError(415, 'Content-Type must be application/json.');
        const origin = req.headers.origin;
        if (origin && new URL(origin).host !== req.headers.host) throw new HttpError(403, 'Cross-origin request blocked.');
        ctx.body = await readBody(req);
      }
      if (matched.auth) {
        ctx.user = getSessionUser(db, ctx.token);
        if (!ctx.user) throw new HttpError(401, 'Please log in.');
      }
      const out = await matched.handler(ctx);
      const extra = ctx.setCookie ? { 'Set-Cookie': ctx.setCookie } : {};
      if (ctx.raw) return send(ctx.status, ctx.raw.type, ctx.raw.body, { ...ctx.raw.headers, ...extra });
      return send(ctx.status, 'application/json; charset=utf-8', JSON.stringify(out ?? {}), extra);
    } catch (e) {
      if (e instanceof HttpError) {
        const wantsHtml = !url.pathname.startsWith('/api/') && req.method === 'GET';
        if (wantsHtml) return send(e.status, 'text/html; charset=utf-8', `<!doctype html><meta charset="utf-8"><title>${e.status}</title><link rel="stylesheet" href="/style.css"><body class="center-body"><main class="center-card"><h1>${e.status}</h1><p>${esc(e.message)}</p><a href="/">Back to Postern</a></main>`);
        return send(e.status, 'application/json; charset=utf-8', JSON.stringify({ error: e.message }));
      }
      console.error(e);
      return send(500, 'application/json; charset=utf-8', JSON.stringify({ error: 'Something went wrong on our side.' }));
    }
  };
}
