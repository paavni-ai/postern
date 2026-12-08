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
  assert.equal(svcs.length, 6);
  assert.equal((await c.post('/api/services', { name: '', duration_min: 30, price_cents: 100 })).status, 400);
  assert.equal((await c.post('/api/services', { name: 'X', duration_min: 2, price_cents: 100 })).status, 400);
  assert.equal((await c.post('/api/services', { name: 'X', duration_min: 30, price_cents: -5 })).status, 400);
  const made = (await c.post('/api/services', { name: 'Fringe Trim', duration_min: 15, price_cents: 1500 })).data.service;
  assert.equal((await c.put(`/api/services/${made.id}`, { name: 'Fringe Trim+', duration_min: 20, price_cents: 1800 })).data.service.price_cents, 1800);
  assert.equal((await c.del(`/api/services/${made.id}`)).status, 200);

  const staff = (await c.get('/api/staff')).data.staff;
  assert.deepEqual(staff.map((s) => s.name).sort(), ['Alex', 'Jo', 'Sam']);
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
    await x.say('book a colour wednesday at 10am');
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
  const manual = { service_id: svc.id, date: '2026-06-17', time: '10:00', name: 'Walk In' };
  assert.equal((await c.post('/api/bookings', manual)).status, 409);
  assert.equal((await c.post('/api/bookings', { ...manual, force: true })).status, 201);
});

test('owner can create/complete/cancel bookings and see availability; data is isolated', async () => {
  const a = await owner(), b = await owner();
  const svc = (await a.get('/api/services')).data.services.find((s) => s.name === "Men's Cut");
  const slots = (await a.get(`/api/availability?service_id=${svc.id}&date=2026-06-16`)).data.slots;
  assert.ok(slots.length > 5);
  assert.equal((await a.get(`/api/availability?service_id=${svc.id}&date=2026-06-15`)).data.slots.length, 0, 'closed Mondays');
  const made = (await a.post('/api/bookings', { service_id: svc.id, date: '2026-06-16', time: slots[0].time, name: 'Pat', phone: '0400 000 000' })).data.booking;
  assert.equal(made.source, 'manual');
  assert.equal((await a.patch(`/api/bookings/${made.id}`, { status: 'completed' })).data.booking.status, 'completed');
  assert.equal((await a.patch(`/api/bookings/${made.id}`, { status: 'cancelled' })).data.booking.status, 'cancelled');
  assert.equal((await a.patch(`/api/bookings/${made.id}`, { status: 'weird' })).status, 400);
  // isolation
  assert.equal((await b.get('/api/bookings')).data.bookings.length, 0);
  assert.equal((await b.patch(`/api/bookings/${made.id}`, { status: 'completed' })).status, 404);
  assert.equal((await b.post('/api/bookings', { service_id: svc.id, date: '2026-06-16', time: '10:00', name: 'X' })).status, 404);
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
