import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { tx } from './db.js';
import {
  COOKIE, cookieHeader, createLimiter, createSession, destroySession, fakeVerify, getSessionUser,
  hashPassword, parseCookies, validateEmail, validatePassword, verifyPassword,
} from './auth.js';
import { HttpError, addDays, isValidDate, isValidTime, normalizePhone, nowIn, toMin } from './util.js';
import { eligibleStaff, freeSlots, isOpenNow, parseHours } from './availability.js';
import {
  bookingsOn, cancelBooking, createBooking, getBiz, getBizBySlug, getFaqs, getStaff, quote, staffMapping,
} from './store.js';
import { bundleSavings, describeSpecial, durationRange, loadMenu, priceRange, specialRuns } from './pricing.js';
import { getProvider, processDue } from './sms.js';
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

const PROFILE_COLS = ['id', 'email', 'name', 'is_admin', 'business', 'slug', 'phone', 'address', 'timezone', 'currency', 'hours', 'bot_name', 'greeting', 'tone', 'brand_color', 'min_notice_hours', 'max_days_ahead', 'slot_step_min', 'cancel_hours', 'cancel_policy', 'country_code', 'sms_enabled', 'sms_sender', 'reminder_enabled', 'reminder_time'];
const profile = (u) => { const o = {}; for (const c of PROFILE_COLS) o[c] = u[c]; o.is_admin = !!u.is_admin; o.sms_enabled = !!u.sms_enabled; o.reminder_enabled = !!u.reminder_enabled; o.hours = parseHours(u.hours); return o; };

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
    const cc = String(b.country_code ?? u.country_code).replace(/\D/g, '');
    if (!/^\d{1,3}$/.test(cc)) throw new HttpError(400, 'Country calling code must be 1-3 digits (Australia is 61).');
    const rt = b.reminder_time ?? u.reminder_time;
    if (!isValidTime(rt)) throw new HttpError(400, 'Reminder time must be HH:MM.');
    db.prepare('UPDATE users SET country_code = ?, sms_enabled = ?, sms_sender = ?, reminder_enabled = ?, reminder_time = ? WHERE id = ?').run(
      cc, (b.sms_enabled ?? !!u.sms_enabled) ? 1 : 0, str(b.sms_sender ?? u.sms_sender, 11, { label: 'Text sender name' }).replace(/[^A-Za-z0-9 ]/g, ''), (b.reminder_enabled ?? !!u.reminder_enabled) ? 1 : 0, rt, u.id);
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
  // ----- menu: categories, services (+ variants), bundles, specials, memberships -----
  const money = (c) => `$${(c / 100).toFixed(2).replace(/\.00$/, '')}`;
  route('GET', '/api/menu', (ctx) => ({ ...loadMenu(db, ctx.user.id, { all: true }), now: nowIn(ctx.user.timezone) }));
  route('GET', '/api/services', (ctx) => ({ services: loadMenu(db, ctx.user.id, { all: true }).services }));
  const menuView = (ctx) => ({ ...loadMenu(db, ctx.user.id, { all: true }), now: nowIn(ctx.user.timezone) });

  route('POST', '/api/categories', (ctx) => {
    const pos = db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS n FROM categories WHERE user_id = ?').get(ctx.user.id).n;
    db.prepare('INSERT INTO categories (user_id, name, position) VALUES (?, ?, ?)').run(ctx.user.id, str(ctx.body.name, 60, { required: true, label: 'Category name' }), pos);
    ctx.status = 201; return menuView(ctx);
  });
  route('PUT', '/api/categories/:id', (ctx) => {
    const c = own('categories', ctx.user.id, ctx.params.id);
    db.prepare('UPDATE categories SET name = ?, position = ? WHERE id = ?').run(str(ctx.body.name, 60, { required: true, label: 'Category name' }), int(ctx.body.position ?? c.position, 0, 999, 'Position'), c.id);
    return menuView(ctx);
  });
  route('DELETE', '/api/categories/:id', (ctx) => { const c = own('categories', ctx.user.id, ctx.params.id); db.prepare('DELETE FROM categories WHERE id = ?').run(c.id); return menuView(ctx); });

  function serviceInput(userId, b) {
    const variants = Array.isArray(b.variants) ? b.variants.slice(0, 12).map((v, i) => ({
      id: v.id ? Number(v.id) : null, name: str(v.name, 40, { required: true, label: 'Option name' }),
      duration_min: int(v.duration_min, 5, 600, 'Option duration (minutes)'), price_cents: int(v.price_cents, 0, 10_000_000, 'Option price'), position: i,
    })) : [];
    const dur = variants.length ? Math.min(...variants.map((v) => v.duration_min)) : int(b.duration_min, 5, 600, 'Duration (minutes)');
    const price = variants.length ? Math.min(...variants.map((v) => v.price_cents)) : int(b.price_cents, 0, 10_000_000, 'Price');
    return {
      name: str(b.name, 80, { required: true, label: 'Service name' }), description: str(b.description, 300, { label: 'Description' }),
      category_id: b.category_id ? own('categories', userId, b.category_id).id : null, dur, price, active: b.active === false ? 0 : 1, variants,
    };
  }
  function saveVariants(serviceId, variants) {
    const have = new Set(db.prepare('SELECT id FROM service_variants WHERE service_id = ?').all(serviceId).map((r) => r.id));
    const keep = new Set();
    for (const v of variants) {
      if (v.id && have.has(v.id)) { db.prepare('UPDATE service_variants SET name = ?, duration_min = ?, price_cents = ?, position = ? WHERE id = ?').run(v.name, v.duration_min, v.price_cents, v.position, v.id); keep.add(v.id); }
      else keep.add(Number(db.prepare('INSERT INTO service_variants (service_id, name, duration_min, price_cents, position) VALUES (?, ?, ?, ?, ?)').run(serviceId, v.name, v.duration_min, v.price_cents, v.position).lastInsertRowid));
    }
    for (const id of have) if (!keep.has(id)) db.prepare('DELETE FROM service_variants WHERE id = ?').run(id);
  }
  route('POST', '/api/services', (ctx) => tx(db, () => {
    const x = serviceInput(ctx.user.id, ctx.body);
    const r = db.prepare('INSERT INTO services (user_id, category_id, name, description, duration_min, price_cents, active) VALUES (?, ?, ?, ?, ?, ?, ?)').run(ctx.user.id, x.category_id, x.name, x.description, x.dur, x.price, x.active);
    saveVariants(Number(r.lastInsertRowid), x.variants);
    ctx.status = 201; return menuView(ctx);
  }));
  route('PUT', '/api/services/:id', (ctx) => tx(db, () => {
    const sv = own('services', ctx.user.id, ctx.params.id);
    const x = serviceInput(ctx.user.id, ctx.body);
    db.prepare('UPDATE services SET category_id = ?, name = ?, description = ?, duration_min = ?, price_cents = ?, active = ? WHERE id = ?').run(x.category_id, x.name, x.description, x.dur, x.price, x.active, sv.id);
    saveVariants(sv.id, x.variants);
    return menuView(ctx);
  }));
  route('DELETE', '/api/services/:id', (ctx) => { const sv = own('services', ctx.user.id, ctx.params.id); db.prepare('DELETE FROM services WHERE id = ?').run(sv.id); return menuView(ctx); });

  function bundleInput(userId, b) {
    const ids = [...new Set((Array.isArray(b.service_ids) ? b.service_ids : []).map(Number))];
    if (ids.length < 2) throw new HttpError(400, 'A bundle needs at least two services.');
    ids.forEach((sid) => own('services', userId, sid));
    return { name: str(b.name, 80, { required: true, label: 'Bundle name' }), description: str(b.description, 300, { label: 'Description' }), price: int(b.price_cents, 0, 10_000_000, 'Bundle price'), dur: int(b.duration_min, 5, 600, 'Bundle duration (minutes)'), active: b.active === false ? 0 : 1, ids };
  }
  const saveBundleItems = (bundleId, ids) => { db.prepare('DELETE FROM bundle_items WHERE bundle_id = ?').run(bundleId); for (const sid of ids) db.prepare('INSERT INTO bundle_items (bundle_id, service_id) VALUES (?, ?)').run(bundleId, sid); };
  route('POST', '/api/bundles', (ctx) => tx(db, () => {
    const x = bundleInput(ctx.user.id, ctx.body);
    const r = db.prepare('INSERT INTO bundles (user_id, name, description, price_cents, duration_min, active) VALUES (?, ?, ?, ?, ?, ?)').run(ctx.user.id, x.name, x.description, x.price, x.dur, x.active);
    saveBundleItems(Number(r.lastInsertRowid), x.ids);
    ctx.status = 201; return menuView(ctx);
  }));
  route('PUT', '/api/bundles/:id', (ctx) => tx(db, () => {
    const bd = own('bundles', ctx.user.id, ctx.params.id), x = bundleInput(ctx.user.id, ctx.body);
    db.prepare('UPDATE bundles SET name = ?, description = ?, price_cents = ?, duration_min = ?, active = ? WHERE id = ?').run(x.name, x.description, x.price, x.dur, x.active, bd.id);
    saveBundleItems(bd.id, x.ids);
    return menuView(ctx);
  }));
  route('DELETE', '/api/bundles/:id', (ctx) => { const bd = own('bundles', ctx.user.id, ctx.params.id); db.prepare('DELETE FROM bundles WHERE id = ?').run(bd.id); return menuView(ctx); });

  function specialInput(userId, b) {
    const kind = b.kind === 'fixed' ? 'fixed' : 'percent';
    const value = kind === 'percent' ? int(b.value, 1, 100, 'Discount (%)') : int(b.value, 1, 10_000_000, 'Discount amount');
    const applies = ['all', 'category', 'service', 'bundle'].includes(b.applies_to) ? b.applies_to : 'all';
    let target = null;
    if (applies === 'category') target = own('categories', userId, b.target_id).id;
    if (applies === 'service') target = own('services', userId, b.target_id).id;
    if (applies === 'bundle' && b.target_id) target = own('bundles', userId, b.target_id).id;
    const starts = b.starts_on ? dateOf(b.starts_on, 'Start date') : null, ends = b.ends_on ? dateOf(b.ends_on, 'End date') : null;
    if (starts && ends && starts > ends) throw new HttpError(400, 'The end date must be after the start date.');
    const wd = (Array.isArray(b.weekdays) ? b.weekdays : String(b.weekdays || '').split(',')).map((d) => String(d).trim()).filter(Boolean);
    if (wd.some((d) => !DAY_KEYS.includes(d))) throw new HttpError(400, 'Unknown weekday.');
    return [str(b.name, 80, { required: true, label: 'Special name' }), str(b.description, 300, { label: 'Description' }), kind, value, applies, target, starts, ends, [...new Set(wd)].join(','), b.members_only ? 1 : 0, b.active === false ? 0 : 1];
  }
  route('POST', '/api/specials', (ctx) => {
    db.prepare('INSERT INTO specials (user_id, name, description, kind, value, applies_to, target_id, starts_on, ends_on, weekdays, members_only, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(ctx.user.id, ...specialInput(ctx.user.id, ctx.body));
    ctx.status = 201; return menuView(ctx);
  });
  route('PUT', '/api/specials/:id', (ctx) => {
    const sp = own('specials', ctx.user.id, ctx.params.id);
    db.prepare('UPDATE specials SET name = ?, description = ?, kind = ?, value = ?, applies_to = ?, target_id = ?, starts_on = ?, ends_on = ?, weekdays = ?, members_only = ?, active = ? WHERE id = ?').run(...specialInput(ctx.user.id, ctx.body), sp.id);
    return menuView(ctx);
  });
  route('DELETE', '/api/specials/:id', (ctx) => { const sp = own('specials', ctx.user.id, ctx.params.id); db.prepare('DELETE FROM specials WHERE id = ?').run(sp.id); return menuView(ctx); });

  const planInput = (b) => [str(b.name, 60, { required: true, label: 'Plan name' }), str(b.description, 300, { label: 'Description' }), int(b.price_cents ?? 0, 0, 1_000_000, 'Monthly price'), int(b.discount_pct, 0, 100, 'Discount (%)'), b.active === false ? 0 : 1];
  route('POST', '/api/plans', (ctx) => { db.prepare('INSERT INTO membership_plans (user_id, name, description, price_cents, discount_pct, active) VALUES (?, ?, ?, ?, ?, ?)').run(ctx.user.id, ...planInput(ctx.body)); ctx.status = 201; return menuView(ctx); });
  route('PUT', '/api/plans/:id', (ctx) => { const p = own('membership_plans', ctx.user.id, ctx.params.id); db.prepare('UPDATE membership_plans SET name = ?, description = ?, price_cents = ?, discount_pct = ?, active = ? WHERE id = ?').run(...planInput(ctx.body), p.id); return menuView(ctx); });
  route('DELETE', '/api/plans/:id', (ctx) => { const p = own('membership_plans', ctx.user.id, ctx.params.id); db.prepare('DELETE FROM membership_plans WHERE id = ?').run(p.id); return menuView(ctx); });

  const memberList = (userId) => db.prepare(`SELECT m.*, p.name AS plan_name FROM members m JOIN membership_plans p ON p.id = m.plan_id WHERE m.user_id = ? ORDER BY m.active DESC, m.name COLLATE NOCASE`).all(userId).map((m) => ({ ...m, active: !!m.active }));
  const memberInput = (userId, b) => {
    const phone = str(b.phone, 40, { required: true, label: 'Phone' });
    if (phone.replace(/\D/g, '').length < 8) throw new HttpError(400, 'Enter the member\'s mobile number.');
    return [own('membership_plans', userId, b.plan_id).id, str(b.name, 80, { required: true, label: 'Member name' }), phone, b.active === false ? 0 : 1];
  };
  route('GET', '/api/members', (ctx) => ({ members: memberList(ctx.user.id) }));
  route('POST', '/api/members', (ctx) => { db.prepare('INSERT INTO members (user_id, plan_id, name, phone, active) VALUES (?, ?, ?, ?, ?)').run(ctx.user.id, ...memberInput(ctx.user.id, ctx.body)); ctx.status = 201; return { members: memberList(ctx.user.id) }; });
  route('PUT', '/api/members/:id', (ctx) => { const m = own('members', ctx.user.id, ctx.params.id); db.prepare('UPDATE members SET plan_id = ?, name = ?, phone = ?, active = ? WHERE id = ?').run(...memberInput(ctx.user.id, ctx.body), m.id); return { members: memberList(ctx.user.id) }; });
  route('DELETE', '/api/members/:id', (ctx) => { const m = own('members', ctx.user.id, ctx.params.id); db.prepare('DELETE FROM members WHERE id = ?').run(m.id); return { members: memberList(ctx.user.id) }; });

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
    if (db.prepare('SELECT 1 FROM services WHERE user_id = ?').get(ctx.user.id) || db.prepare('SELECT 1 FROM staff WHERE user_id = ?').get(ctx.user.id)) throw new HttpError(409, 'Sample data can only be added to an empty menu and team.');
    ctx.status = 201;
    return addSampleSalon(db, ctx.user.id);
  });

  // ======================= bookings =======================
  route('GET', '/api/bookings', (ctx) => {
    const now = nowIn(ctx.user.timezone);
    const from = ctx.query.get('from') ? dateOf(ctx.query.get('from'), 'From') : now.date;
    const to = ctx.query.get('to') ? dateOf(ctx.query.get('to'), 'To') : addDays(from, 14);
    const rows = db.prepare('SELECT * FROM bookings WHERE user_id = ? AND date >= ? AND date <= ? ORDER BY date, start_min').all(ctx.user.id, from, to);
    const items = rows.length ? db.prepare(`SELECT * FROM booking_items WHERE booking_id IN (${rows.map(() => '?').join(',')}) ORDER BY id`).all(...rows.map((r) => r.id)) : [];
    return { now, bookings: rows.map((r) => ({ ...r, items: items.filter((i) => i.booking_id === r.id) })) };
  });

  // A basket is [{ type: 'service' | 'bundle', id, variant_id? }]. `service_id` (+ variant_id) is accepted for a single service.
  const itemsOf = (b) => (Array.isArray(b.items) ? b.items : b.service_id ? [{ type: 'service', id: b.service_id, variant_id: b.variant_id }] : []);
  route('POST', '/api/quote', (ctx) => ({ quote: quote(db, ctx.user, itemsOf(ctx.body), { date: ctx.body.date ? dateOf(ctx.body.date) : undefined, phone: str(ctx.body.phone, 40) }) }));

  route('POST', '/api/availability', (ctx) => {
    const date = dateOf(ctx.body.date);
    const priced = quote(db, ctx.user, itemsOf(ctx.body), { date });
    const pref = ctx.body.staff_id ? Number(ctx.body.staff_id) : null;
    const people = eligibleStaff(getStaff(db, ctx.user.id), staffMapping(db, ctx.user.id), priced.service_ids, pref);
    const slots = freeSlots({ biz: ctx.user, service: { duration_min: priced.duration_min }, date, staff: people, dayBookings: bookingsOn(db, ctx.user.id, date), now: nowIn(ctx.user.timezone), preferId: pref, ignoreRules: ctx.body.all === true });
    return { slots: slots.map((x) => ({ time: x.time, staff_id: x.staff.id, staff_name: x.staff.name })), duration_min: priced.duration_min };
  });

  route('POST', '/api/bookings', (ctx) => {
    const date = dateOf(ctx.body.date);
    if (!isValidTime(ctx.body.time)) throw new HttpError(400, 'Time must be HH:MM.');
    const staffId = ctx.body.staff_id ? own('staff', ctx.user.id, ctx.body.staff_id).id : null;
    try {
      const b = createBooking(db, ctx.user, { items: itemsOf(ctx.body), staffId, date, time: ctx.body.time, name: str(ctx.body.name, 80, { required: true, label: 'Customer name' }), phone: str(ctx.body.phone, 40, { label: 'Phone' }), source: 'manual', now: nowIn(ctx.user.timezone), force: ctx.body.force === true });
      kickTexts(ctx.user.id);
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
    if (status === 'cancelled' && b.status !== 'cancelled') { cancelBooking(db, ctx.user, b, nowIn(ctx.user.timezone)); kickTexts(ctx.user.id); }
    else db.prepare('UPDATE bookings SET status = ? WHERE id = ?').run(status, b.id);
    return { booking: db.prepare('SELECT * FROM bookings WHERE id = ?').get(b.id) };
  });

  // ======================= texts (confirmations + reminders) =======================
  const kickTexts = (userId) => { processDue(db, { userId }).catch((e) => console.error('SMS:', e.message)); };
  route('GET', '/api/outbox', (ctx) => ({
    provider: getProvider().name,
    messages: db.prepare(`SELECT o.id, o.kind, o.to_phone, o.body, o.status, o.error, o.due_date, o.due_min, o.sent_at, o.created_at, b.code FROM outbox o LEFT JOIN bookings b ON b.id = o.booking_id
      WHERE o.user_id = ? ORDER BY o.id DESC LIMIT 100`).all(ctx.user.id),
  }));
  route('POST', '/api/outbox/process', async (ctx) => ({ ...(await processDue(db, { userId: ctx.user.id })), provider: getProvider().name }));
  route('POST', '/api/outbox/test', async (ctx) => {
    const to = normalizePhone(str(ctx.body.phone, 40, { required: true, label: 'Phone' }), ctx.user.country_code);
    if (!to) throw new HttpError(400, 'That does not look like a mobile number.');
    if (db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE user_id = ? AND booking_id IS NULL AND created_at >= datetime('now', '-1 hour')").get(ctx.user.id).n >= 5) throw new HttpError(429, 'Test text limit reached. Try again later.');
    const now = nowIn(ctx.user.timezone);
    db.prepare("INSERT INTO outbox (user_id, kind, to_phone, body, due_date, due_min) VALUES (?, 'confirmation', ?, ?, ?, ?)").run(ctx.user.id, to, `Test message from ${ctx.user.business}: texts are working.`, now.date, now.minutes);
    return { ...(await processDue(db, { userId: ctx.user.id })), provider: getProvider().name };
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

  route('GET', '/api/public/:slug/menu', (ctx) => {
    const biz = getBizBySlug(db, ctx.params.slug);
    if (!biz) throw new HttpError(404, 'This salon could not be found.');
    const menu = loadMenu(db, biz.id), today = nowIn(biz.timezone).date, cur = (c) => new Intl.NumberFormat('en-AU', { style: 'currency', currency: biz.currency, minimumFractionDigits: c % 100 ? 2 : 0 }).format(c / 100);
    const svc = (x) => ({ id: x.id, name: x.name, description: x.description, price: priceRange(x), duration: durationRange(x), variants: x.variants.map((v) => ({ id: v.id, name: v.name, price_cents: v.price_cents, duration_min: v.duration_min })) });
    const groups = [...menu.categories, { id: null, name: 'More' }].map((c) => ({ name: c.name, services: menu.services.filter((x) => (x.category_id ?? null) === c.id).map(svc) })).filter((g) => g.services.length);
    return {
      business: biz.business, address: biz.address, phone: biz.phone, currency: biz.currency, bot_name: biz.bot_name, brand_color: biz.brand_color, hours: parseHours(biz.hours),
      groups,
      bundles: menu.bundles.map((b) => ({ id: b.id, name: b.name, description: b.description, price_cents: b.price_cents, duration_min: b.duration_min, saving_cents: bundleSavings(menu, b), includes: b.service_ids.map((sid) => menu.services.find((x) => x.id === sid)?.name).filter(Boolean) })),
      specials: menu.specials.filter((sp) => !sp.ends_on || sp.ends_on >= today).map((sp) => ({ id: sp.id, name: sp.name, description: sp.description, text: describeSpecial(menu, sp, cur), members_only: sp.members_only, running_today: specialRuns(sp, today) })),
      plans: menu.plans.map((p) => ({ id: p.id, name: p.name, description: p.description, price_cents: p.price_cents, discount_pct: p.discount_pct })),
    };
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
      if (r.outcome === 'booked' || r.outcome === 'cancelled') setImmediate(() => kickTexts(biz.id));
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

  route('GET', '/menu/:slug', async (ctx) => {
    if (!getBizBySlug(db, ctx.params.slug)) throw new HttpError(404, 'This salon could not be found.');
    ctx.raw = { type: 'text/html; charset=utf-8', body: await readFile(join(publicDir, 'menu.html')), headers: {} };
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
