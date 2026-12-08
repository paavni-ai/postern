import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { ensureAdmin } from '../src/admin.js';
import { ensureDemoSalon, pruneDemo } from '../src/demo.js';

process.env.POSTERN_NOW = '2026-06-15T10:00'; // Monday 10am
let server, base, db;
before(async () => {
  db = openDb(':memory:');
  server = createServer(createApp(db, { publicDir: new URL('../public', import.meta.url).pathname, limits: { signup: 1000, chat: 100000 } }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

function client() {
  let cookie = '';
  const call = async (method, path, body, headers = {}) => {
    const res = await fetch(base + path, {
      method, headers: { ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers },
      body: method !== 'GET' ? JSON.stringify(body ?? {}) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0].endsWith('=') ? '' : set.split(';')[0];
    const type = res.headers.get('content-type') || '';
    return { status: res.status, data: type.includes('json') ? await res.json() : await res.text(), res };
  };
  return { call, get: (p) => call('GET', p), post: (p, b) => call('POST', p, b), put: (p, b) => call('PUT', p, b), patch: (p, b) => call('PATCH', p, b), del: (p, b) => call('DELETE', p, b) };
}
let n = 0;
async function owner(extra = {}) {
  const c = client();
  const r = await c.post('/api/auth/signup', { email: `owner${++n}@example.com`, password: 'correct horse', name: 'Sam Owner', business: `Studio ${n}`, ...extra });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  c.slug = r.data.user.slug;
  await c.post('/api/sample');
  return c;
}
/** a customer talking to a salon's public chat */
function customer(slug) {
  const c = client(); let token;
  const say = async (message) => { const r = await c.post(`/api/public/${slug}/chat`, { token, message }); assert.equal(r.status, 200, JSON.stringify(r.data)); token = r.data.token; return r.data; };
  return { say };
}

test('signup creates salon with slug + default FAQs; login/logout/me', async () => {
  const c = client();
  assert.equal((await c.post('/api/auth/signup', { email: 'bad', password: 'longenough', name: 'X', business: 'Y' })).status, 400);
  assert.equal((await c.post('/api/auth/signup', { email: 'a@b.co', password: 'short', name: 'X', business: 'Y' })).status, 400);
  assert.equal((await c.post('/api/auth/signup', { email: 'a@b.co', password: 'longenough', name: 'X' })).status, 400, 'salon name required');
  const r = await c.post('/api/auth/signup', { email: 'Hair@Example.com', password: 'correct horse', name: 'Hana', business: "Hana's Hair & Co!" });
  assert.equal(r.status, 201);
  assert.match(r.res.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
  assert.equal(r.data.user.slug, 'hana-s-hair-co');
  assert.equal(r.data.user.hours.tue.open, '09:00');
  assert.ok(!('pw' in r.data.user));
  assert.ok((await c.get('/api/faqs')).data.faqs.length >= 4);
  const dupe = await client().post('/api/auth/signup', { email: 'hair@example.com', password: 'correct horse', name: 'H', business: "Hana's Hair & Co" });
  assert.equal(dupe.status, 409);
  const other = await client().post('/api/auth/signup', { email: 'h2@example.com', password: 'correct horse', name: 'H', business: "Hana's Hair & Co" });
  assert.equal(other.data.user.slug, 'hana-s-hair-co-2', 'slugs are unique');
  await c.post('/api/auth/logout');
  assert.equal((await c.get('/api/me')).status, 401);
  assert.equal((await c.post('/api/auth/login', { email: 'hair@example.com', password: 'nope nope' })).status, 401);
  assert.equal((await c.post('/api/auth/login', { email: 'HAIR@example.com', password: 'correct horse' })).status, 200);
});

test('login rate limiting, auth required, JSON-only writes, origin check', async () => {
  await owner();
  const c = client(); let last;
  for (let i = 0; i < 12; i++) last = await c.post('/api/auth/login', { email: 'owner1@example.com', password: 'guess' + i });
  assert.equal(last.status, 429);
  const anon = client();
  for (const p of ['/api/services', '/api/bookings', '/api/dashboard', '/api/conversations', '/api/admin/users']) assert.equal((await anon.get(p)).status, 401, p);
  assert.equal((await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' })).status, 415);
  assert.equal((await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: '{}' })).status, 403);
});

test('services, staff and FAQ CRUD with validation', async () => {
  const c = await owner();
  const svcs = (await c.get('/api/services')).data.services;
  assert.equal(svcs.length, 21);
  assert.equal((await c.post('/api/services', { name: '', duration_min: 30, price_cents: 100 })).status, 400);
  assert.equal((await c.post('/api/services', { name: 'X', duration_min: 2, price_cents: 100 })).status, 400);
  assert.equal((await c.post('/api/services', { name: 'X', duration_min: 30, price_cents: -5 })).status, 400);
  const made = (await c.post('/api/services', { name: 'Fringe Trim', duration_min: 15, price_cents: 1500 })).data.services.find((x) => x.name === 'Fringe Trim');
  assert.equal((await c.put(`/api/services/${made.id}`, { name: 'Fringe Trim+', duration_min: 20, price_cents: 1800 })).data.services.find((x) => x.id === made.id).price_cents, 1800);
  assert.equal((await c.del(`/api/services/${made.id}`)).status, 200);

  const staff = (await c.get('/api/staff')).data.staff;
  assert.deepEqual(staff.map((s) => s.name).sort(), ['Alex', 'Jo', 'Mia', 'Sam']);
  const added = (await c.post('/api/staff', { name: 'Kit', service_ids: [svcs[0].id] })).data.staff.find((s) => s.name === 'Kit');
  assert.deepEqual(added.service_ids, [svcs[0].id]);
  assert.equal((await c.put(`/api/staff/${added.id}`, { name: 'Kit', service_ids: [] })).status, 400, 'must pick services or all');
  assert.equal((await c.put(`/api/staff/${added.id}`, { name: 'Kit', service_ids: null })).data.staff.find((s) => s.id === added.id).service_ids, null);

  const faq = (await c.post('/api/faqs', { question: 'Do you do bridal?', answer: 'Yes!', keywords: 'bridal wedding' })).data.faq;
  assert.equal((await c.put(`/api/faqs/${faq.id}`, { question: 'Bridal?', answer: 'Yes, book a trial.', keywords: 'bridal' })).data.faq.answer, 'Yes, book a trial.');
  assert.equal((await c.post('/api/faqs', { question: '', answer: 'x' })).status, 400);
  assert.equal((await c.post('/api/sample')).status, 409, 'sample data only once');
});

test('settings: hours, bot, validation', async () => {
  const c = await owner();
  const u = (await c.get('/api/me')).data.user;
  const hours = { ...u.hours, mon: { open: '10:00', close: '14:00' } };
  const ok = await c.patch('/api/business', { ...u, hours, tone: 'casual', brand_color: '#ff6600', bot_name: 'Daisy', address: '1 Test St', timezone: 'Australia/Perth' });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.user.hours.mon.open, '10:00');
  assert.equal(ok.data.user.tone, 'casual');
  assert.equal(ok.data.user.brand_color, '#ff6600');
  assert.equal((await c.patch('/api/business', { ...u, hours: { ...u.hours, tue: { open: '17:00', close: '09:00' } } })).status, 400);
  assert.equal((await c.patch('/api/business', { ...u, timezone: 'Mars/Olympus' })).status, 400);
  assert.equal((await c.patch('/api/business', { ...u, min_notice_hours: 9999 })).status, 400);
  const evil = await c.patch('/api/business', { ...u, brand_color: 'red;}</style><script>' });
  assert.notEqual(evil.data.user.brand_color, 'red;}</style><script>', 'invalid colours are ignored');
});

test('public chat: greeting, FAQ, booking end-to-end shows up for the owner', async () => {
  const c = await owner();
  const info = (await client().get(`/api/public/${c.slug}/info`)).data;
  assert.equal(info.bot_name, 'Posy');
  assert.equal((await client().get('/api/public/nope/info')).status, 404);

  const cust = customer(c.slug);
  const g = await cust.say('');
  assert.match(g.replies[0], /virtual receptionist/);
  assert.ok(g.quick.includes('Book an appointment'));
  assert.match((await cust.say('how much is a beard trim')).replies[0], /\$25/);
  await cust.say('book a beard trim tomorrow at 2pm');
  await cust.say('Priya Nair'); await cust.say('0412 345 678');
  const done = await cust.say('yes please');
  assert.match(done.replies.join(' '), /PST-/);

  const bookings = (await c.get('/api/bookings')).data.bookings;
  assert.equal(bookings.length, 1);
  assert.equal(bookings[0].customer_name, 'Priya Nair');
  assert.equal(bookings[0].source, 'chat');
  assert.equal(bookings[0].after_hours, 1, 'booked while closed (Monday)');

  const convs = (await c.get('/api/conversations')).data.conversations;
  assert.equal(convs.length, 1);
  assert.equal(convs[0].outcome, 'booked');
  assert.ok(!('token' in convs[0]) || convs[0].token === undefined, 'chat tokens never leak to the inbox');
  const detail = (await c.get(`/api/conversations/${convs[0].id}`)).data;
  assert.equal(detail.messages[0].role, 'bot');
  assert.ok(detail.messages.some((m) => m.role === 'customer' && /beard trim/.test(m.body)));

  const dash = (await c.get('/api/dashboard')).data;
  assert.equal(dash.bookings_30d, 1);
  assert.equal(dash.after_hours_30d, 1);
  assert.equal(dash.revenue_30d_cents, 2500);
  assert.equal(dash.conversion_pct, 100);
  assert.equal(dash.setup.services, true);
});

test('two customers cannot take the same slot (API level)', async () => {
  const c = await owner();
  const svc = (await c.get('/api/services')).data.services.find((s) => s.name === 'Colour');
  const book = async () => {
    const x = customer(c.slug);
    await x.say('');
    await x.say('book a medium colour wednesday at 10am');
    await x.say('Name Here'); await x.say('0411 000 000');
    return x.say('yes');
  };
  const a = await book();
  assert.match(a.replies.join(' '), /PST-/);
  const b = await book();
  assert.doesNotMatch(b.replies.join(' '), /PST-/);
  const all = (await c.get('/api/bookings?from=2026-06-17&to=2026-06-17')).data.bookings.filter((x) => x.service_id === svc.id);
  assert.equal(all.length, 1);
  // Jo (only colourist) is booked; a manual booking must also be refused unless forced
  const manual = { service_id: svc.id, variant_id: svc.variants[1].id, date: '2026-06-17', time: '10:00', name: 'Walk In' };
  assert.equal((await c.post('/api/bookings', manual)).status, 409);
  assert.equal((await c.post('/api/bookings', { ...manual, force: true })).status, 201);
});

test('owner can create/complete/cancel bookings and see availability; data is isolated', async () => {
  const a = await owner(), b = await owner();
  const svc = (await a.get('/api/services')).data.services.find((s) => s.name === "Men's Cut");
  const slots = (await a.post('/api/availability', { service_id: svc.id, date: '2026-06-16' })).data.slots;
  assert.ok(slots.length > 5);
  assert.equal((await a.post('/api/availability', { service_id: svc.id, date: '2026-06-15' })).data.slots.length, 0, 'closed Mondays');
  const made = (await a.post('/api/bookings', { service_id: svc.id, date: '2026-06-16', time: slots[0].time, name: 'Pat', phone: '0400 000 000' })).data.booking;
  assert.equal(made.source, 'manual');
  assert.equal((await a.patch(`/api/bookings/${made.id}`, { status: 'completed' })).data.booking.status, 'completed');
  assert.equal((await a.patch(`/api/bookings/${made.id}`, { status: 'cancelled' })).data.booking.status, 'cancelled');
  assert.equal((await a.patch(`/api/bookings/${made.id}`, { status: 'weird' })).status, 400);
  // isolation
  assert.equal((await b.get('/api/bookings')).data.bookings.length, 0);
  assert.equal((await b.patch(`/api/bookings/${made.id}`, { status: 'completed' })).status, 404);
  assert.equal((await b.post('/api/bookings', { service_id: svc.id, date: '2026-06-16', time: '10:00', name: 'X' })).status, 400, "another salon's service cannot be booked");
  assert.equal((await b.del(`/api/services/${svc.id}`)).status, 404);
});

test('messages for the owner land in the inbox and can be marked handled', async () => {
  const c = await owner();
  const x = customer(c.slug);
  await x.say(''); await x.say('can I speak to the owner'); await x.say('Mo Lee'); await x.say('0433 222 111');
  await x.say('Do you do bridal trials?');
  const cbs = (await c.get('/api/callbacks')).data.callbacks;
  assert.equal(cbs.length, 1);
  assert.equal(cbs[0].name, 'Mo Lee');
  assert.equal((await c.get('/api/dashboard')).data.open_callbacks, 1);
  await c.post(`/api/callbacks/${cbs[0].id}/handled`, { handled: true });
  assert.equal((await c.get('/api/dashboard')).data.open_callbacks, 0);
  assert.equal((await owner().then((o) => o.get('/api/callbacks'))).data.callbacks.length, 0);
});

test('chat input is sanitised: forged tokens, huge messages, XSS stored but never executed server-side', async () => {
  const c = await owner();
  const forged = await client().post(`/api/public/${c.slug}/chat`, { token: 'a'.repeat(32), message: 'hi' });
  assert.equal(forged.status, 200, 'unknown token just starts a new conversation');
  const x = customer(c.slug); await x.say('');
  const r = await x.say('<script>alert(1)</script> ' + 'x'.repeat(5000));
  assert.ok(r.replies.length >= 1);
  const m = db.prepare("SELECT body FROM messages WHERE role = 'customer' ORDER BY id DESC LIMIT 1").get();
  assert.ok(m.body.length <= 500);
  // a token from salon A can't be replayed against salon B
  const other = await owner();
  const t = customer(c.slug); await t.say(''); const tok = db.prepare('SELECT token FROM conversations ORDER BY id DESC LIMIT 1').get().token;
  const replay = await client().post(`/api/public/${other.slug}/chat`, { token: tok, message: 'hello' });
  assert.notEqual(replay.data.token, tok);
});

test('chat page is embeddable; the app itself is not', async () => {
  const c = await owner();
  const chat = await fetch(`${base}/b/${c.slug}`);
  assert.equal(chat.status, 200);
  assert.equal(chat.headers.get('x-frame-options'), null);
  assert.match(chat.headers.get('content-security-policy'), /frame-ancestors \*/);
  const app = await fetch(`${base}/app`);
  assert.equal(app.headers.get('x-frame-options'), 'DENY');
  assert.equal((await fetch(`${base}/b/doesnotexist`)).status, 404);
});

test('admin: guarded, stats, users, promote/demote, delete, last-admin protection', async () => {
  const admin = await owner(); const member = await owner();
  const adminId = (await admin.get('/api/me')).data.user.id, memberId = (await member.get('/api/me')).data.user.id;
  db.prepare('UPDATE users SET is_admin = 1 WHERE id = ?').run(adminId);
  assert.equal((await member.get('/api/admin/users')).status, 403);
  assert.equal((await member.get('/api/admin/stats')).status, 403);
  assert.equal((await member.del(`/api/admin/users/${adminId}`)).status, 403);
  const users = (await admin.get('/api/admin/users')).data.users;
  assert.ok(users.find((u) => u.id === memberId));
  assert.ok(!('pw' in users[0]));
  assert.ok((await admin.get('/api/admin/stats')).data.salons >= 2);
  assert.equal((await admin.post(`/api/admin/users/${memberId}/admin`, { is_admin: true })).status, 200);
  assert.equal((await admin.post(`/api/admin/users/${memberId}/admin`, { is_admin: false })).status, 200);
  assert.equal((await admin.del(`/api/admin/users/${adminId}`)).status, 400);
  db.prepare('UPDATE users SET is_admin = 0 WHERE is_admin = 1 AND id != ?').run(adminId);
  assert.equal((await admin.post(`/api/admin/users/${adminId}/admin`, { is_admin: false })).status, 409);
  assert.equal((await admin.del('/api/me', { password: 'correct horse' })).status, 409);
  // deleting a salon with bookings and chats removes everything
  const cust = customer(member.slug); await cust.say(''); await cust.say('book a mens cut friday at 11am'); await cust.say('Z Z'); await cust.say('0411 111 111'); await cust.say('yes');
  assert.ok(db.prepare('SELECT COUNT(*) AS n FROM bookings WHERE user_id = ?').get(memberId).n >= 1);
  assert.equal((await admin.del(`/api/admin/users/${memberId}`)).status, 200);
  for (const t of ['bookings', 'services', 'staff', 'faqs', 'conversations']) assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE user_id = ?`).get(memberId).n, 0, t);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM messages WHERE conversation_id NOT IN (SELECT id FROM conversations)').get().n, 0);
});

test('password change + account deletion + ensureAdmin', async () => {
  const c = await owner({ email: 'pw@example.com' });
  assert.equal((await c.post('/api/me/password', { current: 'wrong', next: 'another long one' })).status, 403);
  assert.equal((await c.post('/api/me/password', { current: 'correct horse', next: 'another long one' })).status, 200);
  assert.equal((await c.get('/api/me')).status, 200);
  assert.equal((await client().post('/api/auth/login', { email: 'pw@example.com', password: 'correct horse' })).status, 401);
  assert.equal((await c.del('/api/me', { password: 'nope' })).status, 403);
  assert.equal((await c.del('/api/me', { password: 'another long one' })).status, 200);
  assert.equal((await c.get('/api/me')).status, 401);
  assert.equal(ensureAdmin(db, 'root@example.com', 'a-long-password').created, true);
  assert.equal((await client().post('/api/auth/login', { email: 'root@example.com', password: 'a-long-password' })).data.user.is_admin, true);
  assert.throws(() => ensureAdmin(db, 'root@example.com', 'short'));
});

test('demo salon exists, is chat-able, cannot be logged into, and old demo data is pruned', async () => {
  ensureDemoSalon(db); ensureDemoSalon(db);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE slug = 'demo'").get().n, 1);
  const x = customer('demo'); const g = await x.say('');
  assert.match(g.replies[0], /Willow & Co Hair/);
  assert.equal((await client().post('/api/auth/login', { email: 'demo@postern.invalid', password: 'anything at all' })).status, 401);
  const demo = db.prepare("SELECT id FROM users WHERE slug = 'demo'").get();
  db.prepare("INSERT INTO callbacks (user_id, name, note, created_at) VALUES (?, 'Old', 'old', datetime('now', '-3 days'))").run(demo.id);
  pruneDemo(db);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM callbacks WHERE user_id = ?').get(demo.id).n, 0);
});

test('static pages and path traversal', async () => {
  for (const p of ['/', '/app', '/chat.css', '/widget.js']) { const r = await fetch(base + p); assert.ok([200, 404].includes(r.status)); }
  assert.equal((await fetch(base + '/..%2f..%2fpackage.json')).status, 404);
  assert.equal((await fetch(base + '/%2e%2e/package.json')).status, 404);
});

test('menu management: categories, services with options, bundles, specials, memberships', async () => {
  const c = await owner(), other = await owner();
  let menu = (await c.get('/api/menu')).data;
  assert.equal(menu.categories.length, 6); assert.equal(menu.bundles.length, 4); assert.equal(menu.plans.length, 1);
  // category + service with options (updated in place so ids stay stable)
  menu = (await c.post('/api/categories', { name: 'Barbering' })).data;
  const cat = menu.categories.find((x) => x.name === 'Barbering');
  assert.equal((await c.post('/api/categories', { name: ' ' })).status, 400);
  menu = (await c.post('/api/services', { name: 'Skin Fade', category_id: cat.id, variants: [{ name: 'Standard', duration_min: 30, price_cents: 4500 }, { name: 'With beard', duration_min: 45, price_cents: 6500 }] })).data;
  const fade = menu.services.find((x) => x.name === 'Skin Fade');
  assert.equal(fade.variants.length, 2); assert.equal(fade.price_cents, 4500, 'base price = cheapest option'); assert.equal(fade.duration_min, 30);
  const keepId = fade.variants[0].id;
  menu = (await c.put(`/api/services/${fade.id}`, { name: 'Skin Fade', category_id: cat.id, variants: [{ id: keepId, name: 'Standard', duration_min: 30, price_cents: 4800 }] })).data;
  const fade2 = menu.services.find((x) => x.id === fade.id);
  assert.deepEqual(fade2.variants.map((v) => [v.id, v.price_cents]), [[keepId, 4800]]);
  assert.equal((await c.post('/api/services', { name: 'Bad', variants: [{ name: 'X', duration_min: 1, price_cents: 5 }] })).status, 400);
  assert.equal((await other.post('/api/services', { name: 'Steal', category_id: cat.id, duration_min: 30, price_cents: 100 })).status, 404, 'cannot use another salon\'s category');
  // bundles
  const [a, b] = menu.services.filter((x) => ['Manicure', 'Pedicure'].includes(x.name));
  assert.equal((await c.post('/api/bundles', { name: 'Solo', price_cents: 100, duration_min: 30, service_ids: [a.id] })).status, 400, 'a bundle needs two services');
  assert.equal((await other.post('/api/bundles', { name: 'Steal', price_cents: 100, duration_min: 30, service_ids: [a.id, b.id] })).status, 404);
  menu = (await c.post('/api/bundles', { name: 'Spa Hands & Feet', price_cents: 8500, duration_min: 105, service_ids: [a.id, b.id] })).data;
  assert.equal(menu.bundles.length, 5);
  // specials
  assert.equal((await c.post('/api/specials', { name: 'Bad', kind: 'percent', value: 150 })).status, 400);
  assert.equal((await c.post('/api/specials', { name: 'Bad', kind: 'percent', value: 10, starts_on: '2026-07-02', ends_on: '2026-07-01' })).status, 400);
  assert.equal((await c.post('/api/specials', { name: 'Bad', kind: 'percent', value: 10, weekdays: ['funday'] })).status, 400);
  menu = (await c.post('/api/specials', { name: 'Nail Fridays', kind: 'fixed', value: 500, applies_to: 'category', target_id: menu.categories.find((x) => x.name === 'Nails').id, weekdays: ['fri'] })).data;
  assert.equal(menu.specials.find((x) => x.name === 'Nail Fridays').weekdays, 'fri');
  // memberships
  const plan = menu.plans[0];
  assert.equal((await c.post('/api/members', { plan_id: plan.id, name: 'Priya', phone: '12' })).status, 400);
  const members = (await c.post('/api/members', { plan_id: plan.id, name: 'Priya', phone: '0412 345 678' })).data.members;
  assert.equal(members.length, 1); assert.equal(members[0].plan_name, 'Glow Club');
  const q = (await c.post('/api/quote', { items: [{ type: 'service', id: menu.services.find((x) => x.name === "Men's Cut").id }], date: '2026-06-18', phone: '0412 345 678' })).data.quote;
  assert.equal(q.total_cents, 4050, 'member price shown in the quote');
  assert.equal((await other.put(`/api/members/${members[0].id}`, { plan_id: plan.id, name: 'X', phone: '0412 345 678' })).status, 404);
  assert.equal((await c.del(`/api/categories/${cat.id}`)).status, 200);
});

test('public menu page data: services, options, bundle savings, running specials, plans', async () => {
  const c = await owner();
  const r = await customerGet(`/api/public/${c.slug}/menu`);
  assert.equal(r.status, 200);
  const hair = r.data.groups.find((g) => g.name === 'Hair');
  assert.ok(hair.services.find((s) => s.name === 'Hair Spa').variants.length === 3);
  const wax = r.data.bundles.find((x) => x.name.startsWith('Arms'));
  assert.equal(wax.saving_cents, 2000); assert.deepEqual(wax.includes.sort(), ['Arms Wax', 'Legs Wax', 'Underarm Wax']);
  assert.ok(r.data.specials.some((s) => /15% off Waxing on Tue/.test(s.text)));
  assert.equal(r.data.plans[0].name, 'Glow Club');
  assert.equal((await customerGet('/api/public/nope/menu')).status, 404);
  const page = await fetch(`${base}/menu/${c.slug}`);
  assert.equal(page.status, 200); assert.match(await page.text(), /<html/);
  assert.equal((await fetch(`${base}/menu/nope`)).status, 404);
});
async function customerGet(path) { const res = await fetch(base + path); return { status: res.status, data: await res.json() }; }

test('texts: confirmations land in the outbox, are simulated, and a test text works', async () => {
  const c = await owner();
  const x = customer(c.slug);
  await x.say('');
  await x.say('book a mens cut wednesday at 11am'); await x.say('Dev Patel'); await x.say('0412 345 678');
  const done = await x.say('yes');
  assert.match(done.replies.join(' '), /texting a confirmation/);
  await new Promise((r) => setTimeout(r, 50)); // the confirmation is sent right after booking
  const out = (await c.get('/api/outbox')).data;
  assert.equal(out.provider, 'simulated');
  const conf = out.messages.find((m) => m.kind === 'confirmation');
  assert.equal(conf.status, 'simulated'); assert.equal(conf.to_phone, '+61412345678'); assert.match(conf.body, /Men's Cut/);
  assert.equal(out.messages.find((m) => m.kind === 'reminder').status, 'queued', 'the reminder waits for the morning of the appointment');
  assert.equal((await c.post('/api/outbox/test', { phone: 'nope' })).status, 400);
  assert.equal((await c.post('/api/outbox/test', { phone: '0400 111 222' })).data.processed, 1);
  assert.equal((await c.patch('/api/business', { name: 'Sam', business: 'S', bot_name: 'Posy', reminder_time: '25:00' })).status, 400);
  const s = (await c.patch('/api/business', { name: 'Sam', business: 'S', bot_name: 'Posy', sms_enabled: false, reminder_time: '07:30', sms_sender: 'My Salon!' })).data.user;
  assert.equal(s.sms_enabled, false); assert.equal(s.reminder_time, '07:30'); assert.equal(s.sms_sender, 'My Salon');
  const other = await owner();
  assert.equal((await other.get('/api/outbox')).data.messages.length, 0, 'texts are private to each salon');
});
