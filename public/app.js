// Postern owner app - vanilla JS, no build step.
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const DAYS = [['mon', 'Monday'], ['tue', 'Tuesday'], ['wed', 'Wednesday'], ['thu', 'Thursday'], ['fri', 'Friday'], ['sat', 'Saturday'], ['sun', 'Sunday']];
const TZ = ['Australia/Sydney', 'Australia/Melbourne', 'Australia/Brisbane', 'Australia/Adelaide', 'Australia/Perth', 'Australia/Darwin', 'Australia/Hobart', 'Pacific/Auckland', 'Asia/Singapore', 'Asia/Kolkata', 'Europe/London', 'Europe/Paris', 'America/New_York', 'America/Chicago', 'America/Los_Angeles', 'America/Toronto'];

const state = { user: null, dash: null, menu: { categories: [], services: [], bundles: [], specials: [], plans: [] }, members: [], outbox: { provider: 'simulated', messages: [] }, services: [], staff: [], faqs: [], bookings: [], now: null, from: null, convs: [], callbacks: [], inboxTab: 'messages', setupTab: 'menu', admin: null, authMode: 'login' };

// ---------- helpers ----------
const money = (c) => new Intl.NumberFormat(undefined, { style: 'currency', currency: state.user?.currency || 'AUD', minimumFractionDigits: c % 100 ? 2 : 0 }).format(c / 100);
const toMin = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const fromMin = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const fmtT = (t) => { let [h, m] = t.split(':').map(Number); const ap = h >= 12 ? 'pm' : 'am'; h = h % 12 || 12; return m ? `${h}:${String(m).padStart(2, '0')} ${ap}` : `${h} ${ap}`; };
const addDays = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const dayLabel = (iso, today) => {
  const d = new Date(iso + 'T00:00:00Z');
  const base = d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' });
  return iso === today ? `Today · ${base}` : iso === addDays(today, 1) ? `Tomorrow · ${base}` : base;
};
const shortDate = (iso) => new Date(iso + 'T00:00:00Z').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const dollarsToCents = (v) => Math.round(parseFloat(String(v).replace(/[^0-9.]/g, '')) * 100);
const ago = (sql) => { const d = new Date(sql.replace(' ', 'T') + 'Z'); const m = Math.round((Date.now() - d) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }); };

async function api(method, path, body) {
  const opts = { method, headers: {} };
  if (method !== 'GET') { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body ?? {}); }
  const r = await fetch('/api' + path, opts);
  let data = null;
  try { data = await r.json(); } catch { /* not json */ }
  if (!r.ok) {
    if (r.status === 401 && state.user && !path.startsWith('/auth')) { state.user = null; render(); throw new Error('Your session expired. Please log in again.'); }
    throw new Error(data?.error || `Request failed (${r.status})`);
  }
  return data;
}
function toast(msg, bad = false) {
  const el = document.createElement('div'); el.className = 'toast' + (bad ? ' bad' : ''); el.textContent = msg; $('#toasts').append(el); setTimeout(() => el.remove(), 3500);
}
const guard = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { toast(e.message, true); } };
const modal = $('#modal');
const openModal = (html) => { modal.innerHTML = `<div class="dlg">${html}</div>`; if (!modal.open) modal.showModal(); modal.querySelector('input:not([type=hidden]),textarea,select')?.focus(); };
const closeModal = () => { if (modal.open) modal.close(); };
modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });
const showErr = (form, msg) => { const el = $('.err', form); el.textContent = msg; el.hidden = false; };

// ---------- loading + routing ----------
async function loadCore() {
  const [d, m, st] = await Promise.all([api('GET', '/dashboard'), api('GET', '/menu'), api('GET', '/staff')]);
  state.dash = d; state.menu = m; state.services = m.services; state.staff = st.staff; state.now = d.now;
  if (!state.from) state.from = d.now.date;
}
const refresh = async () => { await loadCore(); await loadRoute(); renderView(); updateBadges(); };
const routes = { dashboard: viewDashboard, bookings: viewBookings, inbox: viewInbox, setup: viewSetup, texts: viewTexts, install: viewInstall, settings: viewSettings, admin: viewAdmin };
const currentRoute = () => { const r = location.hash.replace('#/', '').split('?')[0] || 'dashboard'; if (r === 'admin' && !state.user?.is_admin) return 'dashboard'; return routes[r] ? r : 'dashboard'; };

async function loadRoute() {
  const r = currentRoute();
  if (r === 'bookings') { const to = addDays(state.from, 6); const d = await api('GET', `/bookings?from=${state.from}&to=${to}`); state.bookings = d.bookings; state.now = d.now; }
  if (r === 'inbox') { const [c, cb] = await Promise.all([api('GET', '/conversations'), api('GET', '/callbacks')]); state.convs = c.conversations; state.callbacks = cb.callbacks; }
  if (r === 'setup') { const [f, m] = await Promise.all([api('GET', '/faqs'), api('GET', '/members')]); state.faqs = f.faqs; state.members = m.members; }
  if (r === 'texts') { state.outbox = await api('GET', '/outbox'); }
  if (r === 'admin') { const [s, u] = await Promise.all([api('GET', '/admin/stats'), api('GET', '/admin/users')]); state.admin = { stats: s, users: u.users }; }
}
async function go() { if (!state.user) return; highlightNav(); $('#view').innerHTML = '<div class="empty">Loading…</div>'; try { await loadCore(); await loadRoute(); } catch (e) { toast(e.message, true); } renderView(); updateBadges(); }
window.addEventListener('hashchange', () => { if (state.user) go(); else { state.authMode = location.hash === '#/signup' ? 'signup' : 'login'; renderAuth(); } });

async function boot() {
  if (location.hash === '#/signup') state.authMode = 'signup';
  try { state.user = (await api('GET', '/me')).user; await loadCore(); } catch { state.user = null; }
  render();
  if (state.user) go();
}
function render() {
  if (!state.user) return renderAuth();
  $('#root').innerHTML = `
  <div class="shell"><aside class="side">
    <a class="logo" href="/" title="Back to the website" style="text-decoration:none;color:inherit"><i>P</i> Postern</a>
    <nav class="nav">
      <a href="#/dashboard" data-r="dashboard">&#9632; Dashboard</a>
      <a href="#/bookings" data-r="bookings">&#128197; Bookings</a>
      <a href="#/inbox" data-r="inbox">&#9993; Inbox <span class="count" id="badge" hidden></span></a>
      <a href="#/setup" data-r="setup">&#9986; Menu &amp; team</a>
      <a href="#/texts" data-r="texts">&#128172; Texts</a>
      <a href="#/install" data-r="install">&#128279; Install</a>
      <a href="#/settings" data-r="settings">&#9881; Settings</a>
      ${state.user.is_admin ? '<a href="#/admin" data-r="admin">&#9733; Admin</a>' : ''}
    </nav>
    <div class="who"><b>${esc(state.user.business)}${state.user.is_admin ? ' <span class="badge blue">admin</span>' : ''}</b><span class="muted">${esc(state.user.name)}</span><br><button class="btn sm ghost" data-act="logout">Log out</button></div>
  </aside><main class="main" id="view"></main></div>`;
  highlightNav(); updateBadges();
}
const highlightNav = () => document.querySelectorAll('.nav a').forEach((a) => a.classList.toggle('on', a.dataset.r === currentRoute()));
function updateBadges() { const b = $('#badge'); if (!b) return; const n = state.dash?.open_callbacks || 0; b.hidden = !n; b.textContent = n; }
const renderView = () => { const v = $('#view'); if (v) v.innerHTML = routes[currentRoute()](); };

// ---------- auth ----------
function renderAuth() {
  const signup = state.authMode === 'signup';
  $('#root').innerHTML = `<div class="auth"><section class="auth-hero">
    <a class="logo" href="/" style="text-decoration:none;color:inherit"><i>P</i> Postern</a>
    <h1>Never miss a booking again.</h1><p>Postern is the AI front desk for your salon. It answers customers 24/7, books appointments straight into your diary, and takes messages when it can't help.</p>
    <ul><li>Customers chat on your website &mdash; no app to install</li><li>Bookings never clash: it knows your hours, services and team</li><li>See every conversation and every booking in one place</li></ul></section>
    <section class="auth-form-wrap"><div class="auth-card"><p class="small" style="margin:0 0 1rem"><a href="/">&larr; Back to home</a></p>
      <h2>${signup ? 'Set up your salon' : 'Welcome back'}</h2><p class="muted" style="margin:0">${signup ? 'Takes about two minutes. Free to try.' : 'Log in to see today’s bookings.'}</p>
      <div class="tabs"><button type="button" class="${signup ? '' : 'on'}" data-mode="login">Log in</button><button type="button" class="${signup ? 'on' : ''}" data-mode="signup">Sign up</button></div>
      <form id="authform" novalidate><div class="err" id="autherr" hidden role="alert"></div>
        ${signup ? '<label>Salon or barbershop name<input name="business" required maxlength="120" autocomplete="organization"></label><label>Your name<input name="name" required maxlength="100" autocomplete="name"></label>' : ''}
        <label>Email<input name="email" type="email" autocomplete="email" required></label>
        <label>Password ${signup ? '<span class="hint">(8+ characters)</span>' : ''}<input name="password" type="password" autocomplete="${signup ? 'new-password' : 'current-password'}" required></label>
        <button class="btn primary" style="width:100%;justify-content:center;padding:.7rem" id="authbtn">${signup ? 'Create my account' : 'Log in'}</button></form></div></section></div>`;
}

// ---------- dashboard ----------
function viewDashboard() {
  const d = state.dash, u = state.user;
  const steps = [['services', 'Build your menu', '#/setup'], ['hours', 'Set your opening hours', '#/settings'], ['address', 'Add your address & phone', '#/settings'], ['faqs', 'Review the common questions Posy can answer', '#/setup'], ['tested', 'Try Posy yourself', '#/install']];
  const left = steps.filter(([k]) => !d.setup[k]);
  const link = `${location.origin}/b/${u.slug}`;
  return `<div class="page-head"><div><h1>Good ${new Date().getHours() < 12 ? 'morning' : 'day'}, ${esc(u.name.split(' ')[0])}</h1><span class="muted">${esc(dayLabel(d.now.date, d.now.date))}</span></div>
    <div class="actions"><button class="btn amber" data-act="new-booking">+ New booking</button></div></div>
  ${left.length ? `<section class="card" style="margin-bottom:1rem"><h2>Get ${esc(u.bot_name)} ready</h2><p class="sub">${5 - left.length} of 5 done.</p><ul class="checklist">${steps.map(([k, t, h]) => `<li class="${d.setup[k] ? 'ok' : ''}"><span class="dot">${d.setup[k] ? '&#10003;' : ''}</span><span>${d.setup[k] ? esc(t) : `<a href="${h}">${esc(t)}</a>`}</span></li>`).join('')}</ul>
    ${!d.setup.services ? '<p style="margin:.9rem 0 0"><button class="btn sm" data-act="sample">Load a sample menu &amp; team</button></p>' : ''}</section>` : ''}
  <div class="stats">
    <div class="card stat"><div class="k">Booked by ${esc(u.bot_name)}</div><div class="v">${d.bookings_30d}</div><div class="d">last 30 days</div></div>
    <div class="card stat"><div class="k">Booked value</div><div class="v">${money(d.revenue_30d_cents)}</div><div class="d">from chat bookings</div></div>
    <div class="card stat"><div class="k">While you were closed</div><div class="v">${d.after_hours_30d}</div><div class="d">after-hours bookings</div></div>
    <div class="card stat"><div class="k">Conversations</div><div class="v">${d.conversations_30d}</div><div class="d">${d.conversion_pct == null ? 'none yet' : `${d.conversion_pct}% ended in a booking`}</div></div>
  </div>
  <div class="grid2">
    <section class="card"><h2>Today</h2><p class="sub">${d.today.length ? `${d.today.length} appointment${d.today.length === 1 ? '' : 's'}` : 'Nothing booked yet today.'}</p>
      ${d.today.map((b) => bookingRow(b, true)).join('') || '<div class="empty-day">A quiet day — or a chance to share your booking link.</div>'}</section>
    <section class="card"><h2>Next 7 days</h2><p class="sub">${d.upcoming} upcoming booking${d.upcoming === 1 ? '' : 's'}</p>
      <div class="minibars">${(() => { const max = Math.max(1, ...d.week.map((w) => w.count)); return d.week.map((w) => `<div title="${esc(shortDate(w.date))}: ${w.count}"><b>${w.count || ''}</b><i style="height:${Math.round((w.count / max) * 70)}%"></i>${esc(shortDate(w.date).split(' ')[0])}</div>`).join(''); })()}</div>
      ${d.open_callbacks ? `<p style="margin:1rem 0 0"><a href="#/inbox"><b>${d.open_callbacks}</b> message${d.open_callbacks === 1 ? '' : 's'} waiting for a reply &rarr;</a></p>` : ''}</section>
  </div>
  <section class="card"><h2>Your booking link</h2><p class="sub">Share it on Instagram, Google Business, or your website.</p>
    <div class="code">${esc(link)}</div><p style="margin:.7rem 0 0;display:flex;gap:.5rem;flex-wrap:wrap"><button class="btn sm" data-act="copy" data-text="${esc(link)}">Copy link</button><a class="btn sm" href="/b/${esc(u.slug)}" target="_blank" rel="noopener">Open chat</a><a class="btn sm" href="#/install">Add to my website</a></p></section>`;
}

// ---------- bookings ----------
const STATUS = { confirmed: ['grey', 'Confirmed'], completed: ['green', 'Done'], no_show: ['red', 'No-show'], cancelled: ['grey', 'Cancelled'] };
function bookingRow(b, compact = false) {
  const [cls, label] = STATUS[b.status];
  return `<div class="bk ${b.status}"><div class="t">${fmtT(fromMin(b.start_min))}<small>${b.duration_min} min</small></div>
    <div class="who"><b>${esc(b.customer_name)} <span class="badge ${b.status === 'confirmed' ? 'blue' : cls}">${esc(b.status === 'confirmed' ? (b.source === 'chat' ? 'via Posy' : 'manual') : label)}</span>${b.after_hours ? ' <span class="badge amber" title="Booked while you were closed">after hours</span>' : ''}${b.late_cancel && b.status === 'cancelled' ? ' <span class="badge red">late cancel</span>' : ''}</b>
      <span>${esc(b.service_name)}${b.staff_name ? ` · ${esc(b.staff_name)}` : ''} · ${b.discount_cents ? `<s class="muted">${money(b.list_price_cents)}</s> ` : ''}${money(b.price_cents)}${b.discount_note ? ` <span class="badge green" title="Discount applied">${esc(b.discount_note)}</span>` : ''}${b.customer_phone ? ` · <a href="tel:${esc(b.customer_phone)}">${esc(b.customer_phone)}</a>` : ''} · ${esc(b.code)}</span></div>
    <div class="acts">${b.status === 'confirmed' ? `<button class="btn sm" data-act="bk" data-s="completed" data-id="${b.id}">Done</button><button class="btn sm ghost" data-act="bk" data-s="no_show" data-id="${b.id}">No-show</button><button class="btn sm ghost danger" data-act="bk" data-s="cancelled" data-id="${b.id}">Cancel</button>`
      : `<button class="btn sm ghost" data-act="bk" data-s="confirmed" data-id="${b.id}">Reopen</button>`}</div></div>`;
}
function viewBookings() {
  const today = state.now.date;
  const days = Array.from({ length: 7 }, (_, i) => addDays(state.from, i));
  return `<div class="page-head"><h1>Bookings</h1><div class="actions"><button class="btn amber" data-act="new-booking">+ New booking</button></div></div>
  <div class="daynav"><button class="btn sm" data-act="week" data-n="-7">&larr; Prev</button><button class="btn sm" data-act="week" data-n="0">Today</button><button class="btn sm" data-act="week" data-n="7">Next &rarr;</button>
    <input type="date" id="jump" value="${state.from}" aria-label="Jump to date"><span class="muted small">${esc(shortDate(days[0]))} – ${esc(shortDate(days[6]))}</span></div>
  ${days.map((d) => { const list = state.bookings.filter((b) => b.date === d); const n = list.filter((b) => b.status !== 'cancelled').length;
    return `<section class="day"><h3 class="${d === today ? 'today' : ''}"><span>${esc(dayLabel(d, today))}</span><span>${n ? `${n} booked` : ''}</span></h3>${list.map((b) => bookingRow(b)).join('') || '<div class="empty-day">No bookings</div>'}</section>`; }).join('')}`;
}
// A basket line is a select of services/bundles (+ an options select when the service has hair-length style options).
const menuOptions = () => {
  const m = state.menu, opt = (v, t) => `<option value="${v}">${esc(t)}</option>`;
  const groups = [...m.categories, { id: null, name: 'More' }].map((c) => ({ c, list: m.services.filter((x) => x.active && (x.category_id ?? null) === c.id) })).filter((g) => g.list.length);
  return groups.map((g) => `<optgroup label="${esc(g.c.name)}">${g.list.map((x) => opt(`s:${x.id}`, `${x.name} · ${priceText(x)}`)).join('')}</optgroup>`).join('')
    + (m.bundles.some((x) => x.active) ? `<optgroup label="Bundles">${m.bundles.filter((x) => x.active).map((x) => opt(`b:${x.id}`, `${x.name} · ${money(x.price_cents)}`)).join('')}</optgroup>` : '');
};
const bkLine = () => `<div class="bkline"><select class="bk-item" aria-label="Service">${menuOptions()}</select><select class="bk-var" hidden aria-label="Option"></select><button type="button" class="btn sm ghost danger" data-act="rm-line" aria-label="Remove">&#10005;</button></div>`;
function bookingForm() {
  if (!state.menu.services.some((s) => s.active)) return toast('Add a service first (Menu & team).', true);
  openModal(`<h2>New booking</h2><form data-form="booking"><div class="err" hidden role="alert"></div>
    <div id="bk-lines">${bkLine()}</div><p style="margin:-.2rem 0 .8rem"><button type="button" class="btn sm" data-act="add-line">+ Add another service</button></p>
    <div class="row"><label>With<select name="staff_id" id="bk-staff"></select></label><label>Date<input name="date" id="bk-date" type="date" required value="${state.now.date}"></label></div>
    <div class="row"><label>Time<select name="time" id="bk-time"></select></label><label id="bk-custom" hidden>Custom time <span class="hint">(overrides availability)</span><input name="custom_time" type="time"></label></div>
    <div class="row"><label>Customer name<input name="name" required maxlength="80"></label><label>Phone <span class="hint">(for confirmation and reminder texts)</span><input name="phone" maxlength="40" inputmode="tel" id="bk-phone"></label></div>
    <p class="small" id="bk-quote" style="margin:0 0 .5rem"></p>
    <div class="foot"><button type="button" class="btn" data-act="close">Cancel</button><button class="btn primary">Create booking</button></div></form>`);
  syncLines(); refreshSlots();
}
function syncLines() {
  document.querySelectorAll('#bk-lines .bkline').forEach((row) => {
    const [kind, id] = row.querySelector('.bk-item').value.split(':'); const v = row.querySelector('.bk-var');
    const svc = kind === 's' ? state.menu.services.find((x) => x.id === Number(id)) : null;
    if (svc?.variants.length) { const keep = v.value; v.innerHTML = svc.variants.map((x) => `<option value="${x.id}">${esc(x.name)} · ${money(x.price_cents)} · ${x.duration_min} min</option>`).join(''); if ([...v.options].some((o) => o.value === keep)) v.value = keep; v.hidden = false; }
    else { v.hidden = true; v.innerHTML = ''; }
  });
}
const basket = () => [...document.querySelectorAll('#bk-lines .bkline')].map((row) => { const [kind, id] = row.querySelector('.bk-item').value.split(':'); const v = row.querySelector('.bk-var'); return { type: kind === 'b' ? 'bundle' : 'service', id: Number(id), variant_id: v.hidden ? null : Number(v.value) }; });
async function refreshSlots() {
  const staffSel = $('#bk-staff'), date = $('#bk-date'), time = $('#bk-time');
  if (!staffSel) return;
  const items = basket();
  try {
    const q = await api('POST', '/quote', { items, date: date.value || undefined, phone: $('#bk-phone')?.value || '' });
    const x = q.quote;
    $('#bk-quote').innerHTML = `<b>${money(x.total_cents)}</b> · ${x.duration_min} min${x.discount_cents ? ` · <span class="badge green">saving ${money(x.discount_cents)}${x.discount_note ? ` (${esc(x.discount_note)})` : ''}</span>` : ''}`;
    const need = new Set(x.service_ids);
    const eligible = state.staff.filter((p) => p.active && (!p.service_ids || [...need].every((id) => p.service_ids.includes(id))));
    const keep = staffSel.value;
    staffSel.innerHTML = `<option value="">Anyone free</option>${eligible.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}`;
    if ([...staffSel.options].some((o) => o.value === keep)) staffSel.value = keep;
    if (!date.value) return;
    const r = await api('POST', '/availability', { items, date: date.value, staff_id: staffSel.value ? Number(staffSel.value) : null });
    time.innerHTML = r.slots.map((sl) => `<option value="${sl.time}" data-staff="${sl.staff_id ?? ''}">${fmtT(sl.time)}${!staffSel.value && sl.staff_name ? ` · ${esc(sl.staff_name)}` : ''}</option>`).join('') + '<option value="__custom">Other time…</option>';
    if (!r.slots.length) time.value = '__custom';
    $('#bk-custom').hidden = time.value !== '__custom';
  } catch (e) { $('#bk-quote').textContent = e.message; }
}

// ---------- inbox ----------
function viewInbox() {
  const open = state.callbacks.filter((c) => !c.handled).length;
  const tab = state.inboxTab;
  return `<div class="page-head"><h1>Inbox</h1></div>
  <div class="tabs2"><button class="${tab === 'messages' ? 'on' : ''}" data-tab="messages">Messages${open ? ` (${open})` : ''}</button><button class="${tab === 'chats' ? 'on' : ''}" data-tab="chats">All conversations</button></div>
  ${tab === 'messages' ? (state.callbacks.map((c) => `<div class="cb ${c.handled ? 'done' : ''}"><div class="body"><b>${esc(c.name)}</b> <span class="muted small">${esc(ago(c.created_at))}</span>${c.phone ? ` · <a href="tel:${esc(c.phone)}">${esc(c.phone)}</a>` : ''}<p>${esc(c.note)}</p></div>
      <button class="btn sm ${c.handled ? '' : 'primary'}" data-act="cb" data-id="${c.id}" data-h="${c.handled ? 0 : 1}">${c.handled ? 'Reopen' : 'Mark handled'}</button></div>`).join('') || '<div class="card empty"><h3>No messages</h3><p>When a customer asks for something Posy can’t do, it takes a message and it appears here.</p></div>')
    : `<div class="card" style="padding:.3rem .8rem">${state.convs.map((c) => `<div class="convrow" data-act="conv" data-id="${c.id}"><div class="who"><b>${esc(c.customer_name || 'Visitor')} ${outcomeBadge(c.outcome)}${c.after_hours ? ' <span class="badge amber">after hours</span>' : ''}</b><span>${esc(c.last_customer_message || '')}</span></div><span class="muted small nowrap">${esc(ago(c.updated_at))}</span></div>`).join('') || '<div class="empty"><h3>No conversations yet</h3><p>Try your booking link, then come back to see the transcript.</p></div>'}</div>`}`;
}
const outcomeBadge = (o) => ({ booked: '<span class="badge green">booked</span>', message: '<span class="badge blue">message</span>', cancelled: '<span class="badge red">cancelled</span>', answered: '<span class="badge grey">answered</span>', chat: '<span class="badge grey">chat</span>' }[o]);

// ---------- menu, deals, members, team, FAQs ----------
const priceText = (sv) => { const p = sv.variants.length ? sv.variants.map((v) => v.price_cents) : [sv.price_cents]; const lo = Math.min(...p), hi = Math.max(...p); return lo === hi ? money(lo) : `${money(lo)}–${money(hi)}`; };
const durText = (m) => (m >= 60 ? `${Math.floor(m / 60)} hr${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`);
const durRange = (sv) => { const d = sv.variants.length ? sv.variants.map((v) => v.duration_min) : [sv.duration_min]; const lo = Math.min(...d), hi = Math.max(...d); return lo === hi ? durText(lo) : `${durText(lo)}–${durText(hi)}`; };
const svcName = (id) => state.menu.services.find((x) => x.id === id)?.name || '?';
const specialTarget = (sp) => sp.applies_to === 'all' ? 'everything' : sp.applies_to === 'category' ? state.menu.categories.find((c) => c.id === sp.target_id)?.name : sp.applies_to === 'service' ? svcName(sp.target_id) : (state.menu.bundles.find((x) => x.id === sp.target_id)?.name || 'all bundles');
const specialSummary = (sp) => `${sp.kind === 'percent' ? `${sp.value}% off` : `${money(sp.value)} off`} ${specialTarget(sp) || ''}${sp.weekdays ? ` · ${sp.weekdays.split(',').map((d) => DAYS.find((x) => x[0] === d)?.[1].slice(0, 3)).join(', ')}` : ' · every day'}${sp.starts_on || sp.ends_on ? ` · ${sp.starts_on ? shortDate(sp.starts_on) : 'now'} → ${sp.ends_on ? shortDate(sp.ends_on) : 'ongoing'}` : ''}${sp.members_only ? ' · members only' : ''}`;
function viewSetup() {
  const tab = state.setupTab, m = state.menu;
  const T = (k, label) => `<button class="${tab === k ? 'on' : ''}" data-stab="${k}">${label}</button>`;
  const head = `<div class="page-head"><h1>Menu &amp; team</h1></div><div class="tabs2">${T('menu', 'Services')}${T('deals', 'Bundles &amp; specials')}${T('members', 'Memberships')}${T('team', 'Team')}${T('faqs', 'Questions Posy can answer')}</div>`;
  if (tab === 'menu') {
    const groups = [...m.categories.map((c) => ({ c, list: m.services.filter((x) => x.category_id === c.id) })), { c: null, list: m.services.filter((x) => !m.categories.some((c) => c.id === x.category_id)) }].filter((g) => g.c || g.list.length);
    return head + `<p style="display:flex;gap:.5rem;flex-wrap:wrap"><button class="btn primary" data-act="new-service">+ Add service</button><button class="btn" data-act="new-category">+ Add category</button>${!m.services.length ? '<button class="btn" data-act="sample">Load a sample menu &amp; team</button>' : ''}</p>
    <p class="muted small">Group services into categories (Hair, Waxing, Nails&hellip;). For services that depend on hair length or size, add <b>options</b> &mdash; each with its own price and time. Appointments are booked in the sum of the durations.</p>
    ${groups.map((g) => `<section class="card" style="padding:.3rem .6rem;margin-bottom:1rem"><div class="cathead"><h3>${g.c ? esc(g.c.name) : 'Uncategorised'}</h3>${g.c ? `<div class="acts"><button class="btn sm ghost" data-act="edit-category" data-id="${g.c.id}">&#9998; Rename</button><button class="btn sm ghost danger" data-act="del-category" data-id="${g.c.id}">&#10005;</button></div>` : ''}</div>
      <div class="tablewrap"><table><thead><tr><th>Service</th><th>Time</th><th class="right">Price</th><th>Bookable</th><th></th></tr></thead><tbody>
      ${g.list.map((x) => `<tr><td><b>${esc(x.name)}</b>${x.variants.length ? ` <span class="badge blue">${x.variants.length} options</span>` : ''}${x.description ? `<div class="sub">${esc(x.description)}</div>` : ''}${x.variants.length ? `<div class="sub">${x.variants.map((v) => `${esc(v.name)} ${money(v.price_cents)}`).join(' · ')}</div>` : ''}</td><td class="nowrap">${durRange(x)}</td><td class="right nowrap">${x.variants.length ? 'from ' : ''}${money(Math.min(...(x.variants.length ? x.variants.map((v) => v.price_cents) : [x.price_cents])))}</td><td>${x.active ? '<span class="badge green">Yes</span>' : '<span class="badge grey">Hidden</span>'}</td><td><div class="acts"><button class="btn sm ghost" data-act="edit-service" data-id="${x.id}">&#9998;</button><button class="btn sm ghost danger" data-act="del-service" data-id="${x.id}">&#10005;</button></div></td></tr>`).join('') || '<tr><td colspan="5" class="empty-day">No services in this category yet.</td></tr>'}</tbody></table></div></section>`).join('') || '<div class="card empty"><h3>No services yet</h3><p>Add your first service, or load a sample menu to see how it works.</p></div>'}`;
  }
  if (tab === 'deals') return head + `<p style="display:flex;gap:.5rem;flex-wrap:wrap"><button class="btn primary" data-act="new-bundle">+ Add bundle</button><button class="btn" data-act="new-special">+ Add special</button></p>
    <p class="muted small">A <b>bundle</b> is a fixed price for several services together (Posy offers it when a customer asks for those services separately). A <b>special</b> is a discount that can run on certain days or dates, for everyone or members only. Only one discount applies per service &mdash; the best one.</p>
    <section class="card" style="padding:.3rem .6rem;margin-bottom:1rem"><h3 style="padding:.6rem .4rem 0">Bundles</h3><div class="tablewrap"><table><thead><tr><th>Bundle</th><th>Includes</th><th>Time</th><th class="right">Price</th><th></th></tr></thead><tbody>
    ${m.bundles.map((b) => `<tr><td><b>${esc(b.name)}</b>${b.active ? '' : ' <span class="badge grey">hidden</span>'}</td><td class="sub" style="max-width:20rem">${b.service_ids.map(svcName).map(esc).join(', ')}</td><td class="nowrap">${durText(b.duration_min)}</td><td class="right nowrap">${money(b.price_cents)}</td><td><div class="acts"><button class="btn sm ghost" data-act="edit-bundle" data-id="${b.id}">&#9998;</button><button class="btn sm ghost danger" data-act="del-bundle" data-id="${b.id}">&#10005;</button></div></td></tr>`).join('') || '<tr><td colspan="5" class="empty-day">No bundles yet.</td></tr>'}</tbody></table></div></section>
    <section class="card" style="padding:.3rem .6rem"><h3 style="padding:.6rem .4rem 0">Specials</h3><div class="tablewrap"><table><thead><tr><th>Special</th><th>What</th><th></th></tr></thead><tbody>
    ${m.specials.map((sp) => `<tr><td><b>${esc(sp.name)}</b>${sp.active ? '' : ' <span class="badge grey">paused</span>'}${sp.members_only ? ' <span class="badge amber">members</span>' : ''}</td><td class="sub">${esc(specialSummary(sp))}</td><td><div class="acts"><button class="btn sm ghost" data-act="edit-special" data-id="${sp.id}">&#9998;</button><button class="btn sm ghost danger" data-act="del-special" data-id="${sp.id}">&#10005;</button></div></td></tr>`).join('') || '<tr><td colspan="3" class="empty-day">No specials yet.</td></tr>'}</tbody></table></div></section>`;
  if (tab === 'members') return head + `<p style="display:flex;gap:.5rem;flex-wrap:wrap"><button class="btn primary" data-act="new-plan">+ Add plan</button><button class="btn" data-act="new-member" ${m.plans.length ? '' : 'disabled'}>+ Add member</button></p>
    <p class="muted small">Members get their plan's discount automatically when they book with the phone number you've saved for them &mdash; in the chat and when you book for them. Payment is handled by you for now.</p>
    <div class="team">${m.plans.map((p) => `<div class="member"><h3>${esc(p.name)} ${p.active ? '' : '<span class="badge grey">inactive</span>'}</h3><p class="sub" style="margin:0">${p.price_cents ? `${money(p.price_cents)}/month` : 'Free'} · ${p.discount_pct}% off services${p.description ? `<br>${esc(p.description)}` : ''}</p><div class="acts" style="justify-content:flex-start;margin-top:.6rem"><button class="btn sm" data-act="edit-plan" data-id="${p.id}">Edit</button><button class="btn sm ghost danger" data-act="del-plan" data-id="${p.id}">Remove</button></div></div>`).join('') || '<div class="card empty">No membership plans yet.</div>'}</div>
    <section class="card" style="padding:.3rem .8rem;margin-top:1rem"><h3 style="padding:.6rem 0 0">Members (${state.members.filter((x) => x.active).length})</h3>${state.members.map((x) => `<div class="convrow" style="cursor:default"><div class="who"><b>${esc(x.name)} ${x.active ? '' : '<span class="badge grey">inactive</span>'}</b><span>${esc(x.plan_name)} · ${esc(x.phone)}</span></div><div class="acts"><button class="btn sm ghost" data-act="edit-member" data-id="${x.id}">&#9998;</button><button class="btn sm ghost danger" data-act="del-member" data-id="${x.id}">&#10005;</button></div></div>`).join('') || '<div class="empty-day">No members yet.</div>'}</section>`;
  if (tab === 'team') return head + `<p><button class="btn primary" data-act="new-staff">+ Add team member</button></p><p class="muted small">Postern books each customer with someone who is free <b>and</b> can do every service in the booking. With no team members it treats the salon as one chair.</p>
    <div class="team">${state.staff.map((p) => `<div class="member"><h3>${esc(p.name)} ${p.active ? '' : '<span class="badge grey">inactive</span>'}</h3><div class="tags">${p.service_ids ? (p.service_ids.length > 8 ? `<span class="badge grey">${p.service_ids.length} services</span>` : p.service_ids.map((id) => `<span class="badge grey">${esc(svcName(id))}</span>`).join('')) : '<span class="badge blue">Does every service</span>'}</div>
      <div class="acts" style="justify-content:flex-start"><button class="btn sm" data-act="edit-staff" data-id="${p.id}">Edit</button><button class="btn sm ghost danger" data-act="del-staff" data-id="${p.id}">Remove</button></div></div>`).join('') || '<div class="card empty">No team members yet.</div>'}</div>`;
  return head + `<p><button class="btn primary" data-act="new-faq">+ Add question</button></p><p class="muted small">Posy matches customers’ questions to these using the keywords. Add the things people always ask.</p>
    <div class="card" style="padding:.3rem .8rem">${state.faqs.map((f) => `<div class="convrow" style="cursor:default"><div class="who"><b>${esc(f.question)}</b><span>${esc(f.answer)}</span></div><div class="acts"><button class="btn sm ghost" data-act="edit-faq" data-id="${f.id}">&#9998;</button><button class="btn sm ghost danger" data-act="del-faq" data-id="${f.id}">&#10005;</button></div></div>`).join('') || '<div class="empty">No questions yet.</div>'}</div>`;
}
const FOOT = '<div class="foot"><button type="button" class="btn" data-act="close">Cancel</button><button class="btn primary">Save</button></div>';
const checkRow = (name, label, on, extra = '') => `<label style="display:flex;gap:.5rem;align-items:center"><input type="checkbox" name="${name}" style="width:auto;margin:0" ${on ? 'checked' : ''} ${extra}> ${label}</label>`;
const variantRow = (v = {}) => `<div class="vrow"><input type="hidden" name="vid" value="${v.id || ''}"><input name="vname" placeholder="e.g. Long" maxlength="40" required value="${esc(v.name || '')}" aria-label="Option name"><input name="vdur" type="number" min="5" max="600" step="5" required value="${v.duration_min || 60}" aria-label="Minutes" title="Minutes"><input name="vprice" inputmode="decimal" required placeholder="0.00" value="${v.price_cents != null ? (v.price_cents / 100).toFixed(2) : ''}" aria-label="Price" title="Price"><button type="button" class="btn sm ghost danger" data-act="rm-row" aria-label="Remove option">&#10005;</button></div>`;
const catSelect = (cur) => `<select name="category_id"><option value="">No category</option>${state.menu.categories.map((c) => `<option value="${c.id}" ${c.id === cur ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>`;
const serviceForm = (s) => openModal(`<h2>${s ? 'Edit service' : 'Add service'}</h2><form data-form="service" data-id="${s?.id || ''}"><div class="err" hidden role="alert"></div>
  <div class="row"><label>Name<input name="name" required maxlength="80" value="${esc(s?.name || '')}" placeholder="e.g. Women's Cut"></label><label>Category${catSelect(s?.category_id)}</label></div>
  <label>Description <span class="hint">(optional - shown on your menu)</span><input name="description" maxlength="300" value="${esc(s?.description || '')}"></label>
  ${checkRow('has_variants', 'Price and time depend on hair length or size', !!s?.variants.length)}
  <div id="simple-fields" ${s?.variants.length ? 'hidden' : ''} style="margin-top:.7rem"><div class="row"><label>Duration (minutes)<input name="duration_min" type="number" min="5" max="600" step="5" required ${s?.variants.length ? 'disabled' : ''} value="${s?.duration_min || 30}"></label><label>Price (${esc(state.user.currency)})<input name="price" inputmode="decimal" required ${s?.variants.length ? 'disabled' : ''} value="${s ? (s.price_cents / 100).toFixed(2) : ''}" placeholder="0.00"></label></div></div>
  <div id="variant-fields" ${s?.variants.length ? '' : 'hidden'} style="margin-top:.7rem"><div class="vhead"><span>Option</span><span>Minutes</span><span>Price</span><span></span></div><div id="vrows">${(s?.variants || []).map(variantRow).join('')}</div>
    <button type="button" class="btn sm" data-act="add-variant">+ Add option</button></div>
  ${checkRow('active', 'Customers can book this', !s || s.active)}${FOOT}</form>`);
const categoryForm = (c) => openModal(`<h2>${c ? 'Rename category' : 'Add category'}</h2><form data-form="category" data-id="${c?.id || ''}"><div class="err" hidden role="alert"></div><label>Name<input name="name" required maxlength="60" value="${esc(c?.name || '')}" placeholder="e.g. Waxing"></label>${FOOT}</form>`);
const bundleForm = (b) => openModal(`<h2>${b ? 'Edit bundle' : 'Add bundle'}</h2><form data-form="bundle" data-id="${b?.id || ''}"><div class="err" hidden role="alert"></div>
  <label>Name<input name="name" required maxlength="80" value="${esc(b?.name || '')}" placeholder="e.g. Arms, Legs &amp; Underarms"></label>
  <label>Includes <span class="hint">(pick two or more)</span></label><div class="checks" id="bundle-svcs">${state.menu.services.map((x) => `<label><input type="checkbox" name="svc" value="${x.id}" data-p="${Math.min(...(x.variants.length ? x.variants.map((v) => v.price_cents) : [x.price_cents]))}" data-d="${x.variants.length ? Math.min(...x.variants.map((v) => v.duration_min)) : x.duration_min}" ${b?.service_ids.includes(x.id) ? 'checked' : ''}> ${esc(x.name)} <span class="muted small">${priceText(x)}</span></label>`).join('')}</div>
  <p class="small muted" id="bundle-sum" style="margin:.4rem 0 .8rem"></p>
  <div class="row"><label>Bundle price (${esc(state.user.currency)})<input name="price" inputmode="decimal" required value="${b ? (b.price_cents / 100).toFixed(2) : ''}"></label><label>Total time (minutes)<input name="duration_min" type="number" min="5" max="600" step="5" required value="${b?.duration_min || 60}"></label></div>
  <label>Description <span class="hint">(optional)</span><input name="description" maxlength="300" value="${esc(b?.description || '')}"></label>${checkRow('active', 'Customers can book this', !b || b.active)}${FOOT}</form>`);
const targetOptions = (applies, cur) => {
  const m = state.menu, o = (id, t) => `<option value="${id}" ${id === cur ? 'selected' : ''}>${esc(t)}</option>`;
  if (applies === 'category') return m.categories.map((c) => o(c.id, c.name)).join('');
  if (applies === 'service') return m.services.map((x) => o(x.id, x.name)).join('');
  if (applies === 'bundle') return `<option value="">All bundles</option>${m.bundles.map((x) => o(x.id, x.name)).join('')}`;
  return '';
};
const specialForm = (sp) => openModal(`<h2>${sp ? 'Edit special' : 'Add special'}</h2><form data-form="special" data-id="${sp?.id || ''}"><div class="err" hidden role="alert"></div>
  <label>Name<input name="name" required maxlength="80" value="${esc(sp?.name || '')}" placeholder="e.g. Tuesday Wax Day"></label>
  <div class="row"><label>Discount<select name="kind"><option value="percent" ${sp?.kind !== 'fixed' ? 'selected' : ''}>Percent off</option><option value="fixed" ${sp?.kind === 'fixed' ? 'selected' : ''}>Dollars off</option></select></label><label>Amount<input name="value" inputmode="decimal" required value="${sp ? (sp.kind === 'percent' ? sp.value : (sp.value / 100).toFixed(2)) : ''}" placeholder="15"></label></div>
  <div class="row"><label>Applies to<select name="applies_to" id="sp-applies">${[['all', 'Everything'], ['category', 'A category'], ['service', 'One service'], ['bundle', 'Bundles']].map(([v, t]) => `<option value="${v}" ${(sp?.applies_to || 'all') === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label><label>Which<select name="target_id" id="sp-target" ${(sp?.applies_to || 'all') === 'all' ? 'disabled' : ''}>${targetOptions(sp?.applies_to || 'all', sp?.target_id)}</select></label></div>
  <label>Days it runs <span class="hint">(none ticked = every day)</span></label><div class="checks" style="grid-template-columns:repeat(4,1fr)">${DAYS.map(([k, n]) => `<label><input type="checkbox" name="wd" value="${k}" ${sp?.weekdays.split(',').includes(k) ? 'checked' : ''}> ${n.slice(0, 3)}</label>`).join('')}</div>
  <div class="row" style="margin-top:.7rem"><label>Starts <span class="hint">(optional)</span><input name="starts_on" type="date" value="${sp?.starts_on || ''}"></label><label>Ends <span class="hint">(optional)</span><input name="ends_on" type="date" value="${sp?.ends_on || ''}"></label></div>
  <label>Description <span class="hint">(optional)</span><input name="description" maxlength="300" value="${esc(sp?.description || '')}"></label>
  ${checkRow('members_only', 'Members only', sp?.members_only)}${checkRow('active', 'Running', !sp || sp.active)}${FOOT}</form>`);
const planForm = (p) => openModal(`<h2>${p ? 'Edit plan' : 'Add membership plan'}</h2><form data-form="plan" data-id="${p?.id || ''}"><div class="err" hidden role="alert"></div>
  <label>Name<input name="name" required maxlength="60" value="${esc(p?.name || '')}" placeholder="e.g. Glow Club"></label>
  <div class="row"><label>Monthly price (${esc(state.user.currency)}) <span class="hint">(0 = free)</span><input name="price" inputmode="decimal" required value="${p ? (p.price_cents / 100).toFixed(2) : '0.00'}"></label><label>Discount on services (%)<input name="discount_pct" type="number" min="0" max="100" required value="${p?.discount_pct ?? 10}"></label></div>
  <label>Description <span class="hint">(optional)</span><input name="description" maxlength="300" value="${esc(p?.description || '')}"></label>${checkRow('active', 'Open to members', !p || p.active)}${FOOT}</form>`);
const memberForm = (x) => openModal(`<h2>${x ? 'Edit member' : 'Add member'}</h2><form data-form="member" data-id="${x?.id || ''}"><div class="err" hidden role="alert"></div>
  <label>Plan<select name="plan_id">${state.menu.plans.map((p) => `<option value="${p.id}" ${p.id === x?.plan_id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
  <div class="row"><label>Name<input name="name" required maxlength="80" value="${esc(x?.name || '')}"></label><label>Mobile <span class="hint">(how we recognise them)</span><input name="phone" required maxlength="40" inputmode="tel" value="${esc(x?.phone || '')}"></label></div>
  ${checkRow('active', 'Active member', !x || x.active)}${FOOT}</form>`);
const staffForm = (p) => openModal(`<h2>${p ? 'Edit team member' : 'Add team member'}</h2><form data-form="staff" data-id="${p?.id || ''}"><div class="err" hidden role="alert"></div>
  <label>Name<input name="name" required maxlength="60" value="${esc(p?.name || '')}"></label>
  ${checkRow('all', 'Does every service', !p || !p.service_ids)}
  <div class="checks" id="svc-checks">${state.menu.services.map((s) => `<label><input type="checkbox" name="svc" value="${s.id}" ${p?.service_ids?.includes(s.id) ? 'checked' : ''}> ${esc(s.name)}</label>`).join('') || '<span class="muted small">Add services first.</span>'}</div>
  ${checkRow('active', 'Taking bookings', !p || p.active)}${FOOT}</form>`);
const faqForm = (f) => openModal(`<h2>${f ? 'Edit question' : 'Add question'}</h2><form data-form="faq" data-id="${f?.id || ''}"><div class="err" hidden role="alert"></div>
  <label>Question<input name="question" required maxlength="200" value="${esc(f?.question || '')}" placeholder="Do you do bridal hair?"></label>
  <label>Answer<textarea name="answer" required maxlength="800">${esc(f?.answer || '')}</textarea></label>
  <label>Keywords <span class="hint">(words customers might use, separated by spaces)</span><input name="keywords" maxlength="200" value="${esc(f?.keywords || '')}" placeholder="bridal wedding bride"></label>${FOOT}</form>`);

// ---------- texts ----------
const KIND = { confirmation: 'Confirmation', reminder: 'Reminder', cancellation: 'Cancellation' };
const SBADGE = { queued: ['amber', 'Scheduled'], sent: ['green', 'Sent'], simulated: ['blue', 'Simulated'], failed: ['red', 'Failed'], skipped: ['grey', 'Skipped'] };
function viewTexts() {
  const o = state.outbox, u = state.user, live = o.provider === 'twilio';
  const when = (m) => (m.status === 'queued' ? `${shortDate(m.due_date)} ${fmtT(fromMin(m.due_min))}` : ago(m.created_at));
  return `<div class="page-head"><div><h1>Texts</h1><span class="muted">Confirmations and reminders sent to customers</span></div><div class="actions"><button class="btn" data-act="test-text">Send a test text</button><button class="btn" data-act="process-texts">Send what’s due now</button></div></div>
  <section class="card" style="margin-bottom:1rem"><h2>${live ? 'Sending through Twilio' : 'Preview mode — no real texts are sent yet'}</h2>
    <p class="sub" style="margin:0">${live ? 'Messages below were delivered to customers’ phones.' : 'Everything below is exactly what customers <i>would</i> receive. To send for real, set <code>TWILIO_ACCOUNT_SID</code>, <code>TWILIO_AUTH_TOKEN</code> and <code>TWILIO_FROM</code> where Postern runs, then restart it.'}</p>
    <p class="small muted" style="margin:.6rem 0 0">${u.sms_enabled ? `On: a confirmation as soon as someone books${u.reminder_enabled ? `, and a reminder at ${esc(fmtT(u.reminder_time))} on the day (2 hours before for early appointments)` : ''}.` : 'Texts are switched off — turn them on in Settings.'} <a href="#/settings">Change in Settings</a></p></section>
  <section class="card" style="padding:.3rem .6rem"><div class="tablewrap"><table><thead><tr><th>When</th><th>To</th><th>Type</th><th>Message</th><th>Status</th></tr></thead><tbody>
  ${o.messages.map((m) => { const [c, l] = SBADGE[m.status] || ['grey', m.status]; return `<tr><td class="nowrap small">${esc(when(m))}</td><td class="nowrap small">${esc(m.to_phone)}</td><td class="nowrap">${esc(KIND[m.kind])}</td><td class="small" style="min-width:16rem">${esc(m.body)}${m.error ? `<div class="sub" style="color:var(--red)">${esc(m.error)}</div>` : ''}</td><td><span class="badge ${c}">${l}</span></td></tr>`; }).join('') || '<tr><td colspan="5" class="empty-day">No texts yet. They appear here when a customer books.</td></tr>'}</tbody></table></div></section>`;
}

// ---------- install ----------
function viewInstall() {
  const u = state.user, link = `${location.origin}/b/${u.slug}`;
  const snippet = `<script src="${location.origin}/widget.js" data-salon="${u.slug}" data-color="${u.brand_color}" defer></script>`;
  return `<div class="page-head"><h1>Install ${esc(u.bot_name)}</h1></div>
  <div class="grid2" style="align-items:start"><div style="display:grid;gap:1rem">
    <section class="card"><h2>1. Share your link</h2><p class="sub">A full-page chat. Put it in your Instagram bio, Google Business profile, or text it to customers.</p><div class="code">${esc(link)}</div>
      <p style="margin:.7rem 0 0"><button class="btn sm" data-act="copy" data-text="${esc(link)}">Copy link</button> <a class="btn sm" href="/b/${esc(u.slug)}" target="_blank" rel="noopener">Open</a></p></section>
    <section class="card"><h2>2. Add a chat bubble to your website</h2><p class="sub">Paste this just before <code>&lt;/body&gt;</code> on your site (works with Squarespace, Wix, WordPress, Shopify&hellip;).</p><div class="code">${esc(snippet)}</div>
      <p style="margin:.7rem 0 0"><button class="btn sm" data-act="copy" data-text="${esc(snippet)}">Copy code</button></p>
      <p class="small muted">Your site must be able to reach this Postern server on the internet. While running locally on your own computer, only you can use the link.</p></section>
    <section class="card"><h2>3. Try it yourself</h2><p class="sub">Chat with ${esc(u.bot_name)} as a customer would. Everything you do here appears in Bookings and Inbox.</p><p class="muted small">Tip: try "book a haircut tomorrow at 3pm", "how much is a colour?", or "can I speak to someone".</p></section></div>
  <iframe class="preview" src="/b/${esc(u.slug)}" title="Chat preview"></iframe></div>`;
}

// ---------- settings ----------
function viewSettings() {
  const u = state.user;
  const opt = (v, cur, label) => `<option value="${v}" ${String(v) === String(cur) ? 'selected' : ''}>${label}</option>`;
  const tzList = TZ.includes(u.timezone) ? TZ : [u.timezone, ...TZ];
  return `<div class="page-head"><h1>Settings</h1></div>
  <form data-form="business"><div class="err" hidden role="alert"></div><div class="grid2" style="align-items:start">
  <div style="display:grid;gap:1rem">
    <section class="card"><h2>Your salon</h2><p class="sub">Posy uses this to answer "where are you?" and "what's your number?".</p>
      <div class="row"><label>Salon name<input name="business" required maxlength="120" value="${esc(u.business)}"></label><label>Your name<input name="name" required maxlength="100" value="${esc(u.name)}"></label></div>
      <div class="row"><label>Phone<input name="phone" maxlength="40" value="${esc(u.phone)}"></label><label>Currency<select name="currency">${['AUD', 'USD', 'GBP', 'EUR', 'NZD', 'CAD', 'INR', 'SGD'].map((c) => opt(c, u.currency, c)).join('')}</select></label></div>
      <label>Address<input name="address" maxlength="200" value="${esc(u.address)}" placeholder="12 High Street, Newtown"></label>
      <label>Time zone<select name="timezone">${tzList.map((z) => opt(z, u.timezone, z)).join('')}</select></label></section>
    <section class="card"><h2>Opening hours</h2><p class="sub">Customers can only book inside these hours.</p><div class="hoursgrid">${DAYS.map(([k, n]) => { const h = u.hours[k]; return `<div class="hrow"><b>${n}</b><label><input type="checkbox" data-day="${k}" ${h ? 'checked' : ''}> Open</label><span><input type="time" name="open_${k}" value="${h?.open || '09:00'}" ${h ? '' : 'disabled'}> to <input type="time" name="close_${k}" value="${h?.close || '17:00'}" ${h ? '' : 'disabled'}></span></div>`; }).join('')}</div></section>
  </div><div style="display:grid;gap:1rem">
    <section class="card"><h2>Your assistant</h2><p class="sub">Give it a name and a voice that suits your brand.</p>
      <div class="row"><label>Name<input name="bot_name" required maxlength="30" value="${esc(u.bot_name)}"></label><label>Tone<select name="tone">${opt('friendly', u.tone, 'Friendly')}${opt('casual', u.tone, 'Casual')}${opt('professional', u.tone, 'Professional')}</select></label></div>
      <label>Custom greeting <span class="hint">(optional - leave blank for the default)</span><textarea name="greeting" maxlength="300" rows="2">${esc(u.greeting)}</textarea></label>
      <label>Brand colour<input name="brand_color" type="color" value="${esc(u.brand_color)}" style="height:2.6rem;padding:.2rem"></label></section>
    <section class="card"><h2>Booking rules</h2>
      <div class="row"><label>Minimum notice (hours)<input name="min_notice_hours" type="number" min="0" max="168" value="${u.min_notice_hours}"></label><label>Book up to (days ahead)<input name="max_days_ahead" type="number" min="1" max="365" value="${u.max_days_ahead}"></label></div>
      <div class="row"><label>Appointment slots every<select name="slot_step_min">${opt(15, u.slot_step_min, '15 minutes')}${opt(30, u.slot_step_min, '30 minutes')}${opt(60, u.slot_step_min, '1 hour')}</select></label><label>Free cancellation until (hours before)<input name="cancel_hours" type="number" min="0" max="168" value="${u.cancel_hours}"></label></div>
      <label>Cancellation policy <span class="hint">(shown after booking and on late cancels)</span><textarea name="cancel_policy" maxlength="400" rows="2">${esc(u.cancel_policy)}</textarea></label></section>
    <section class="card"><h2>Texts to customers</h2><p class="sub">A confirmation when they book, a reminder on the day, and a note if they cancel.</p>
      ${checkRow('sms_enabled', 'Send texts to customers', u.sms_enabled)}${checkRow('reminder_enabled', 'Send a reminder on the day', u.reminder_enabled)}
      <div class="row" style="margin-top:.7rem"><label>Reminder time<input name="reminder_time" type="time" value="${esc(u.reminder_time)}"></label><label>Country code<input name="country_code" maxlength="3" value="${esc(u.country_code)}" title="61 = Australia, 64 = New Zealand, 44 = UK, 1 = US/Canada"></label></div>
      <label>Sender name <span class="hint">(up to 11 letters/numbers; some countries need this registered)</span><input name="sender" maxlength="11" value="${esc(u.sms_sender)}" placeholder="${esc(u.business.replace(/[^A-Za-z0-9 ]/g, '').slice(0, 11))}"></label></section>
    <button class="btn primary" style="justify-self:start">Save settings</button>
  </div></div></form>
  <div class="grid2" style="margin-top:1rem;align-items:start"><section class="card"><h2>Change password</h2><p class="sub">Other devices will be signed out.</p><form data-form="password"><div class="err" hidden role="alert"></div>
    <label>Current password<input name="current" type="password" autocomplete="current-password" required></label><label>New password<input name="next" type="password" autocomplete="new-password" minlength="8" required></label><button class="btn">Update password</button></form></section>
  <section class="card"><h2>Delete account</h2><p class="sub">Permanently removes your salon, bookings and conversations.</p><button class="btn danger" data-act="delete-account">Delete my account…</button></section></div>`;
}

// ---------- admin ----------
function viewAdmin() {
  const a = state.admin; if (!a) return '<div class="empty">Loading…</div>';
  const s = a.stats, card = (k, v, d) => `<div class="card stat"><div class="k">${k}</div><div class="v">${v}</div><div class="d">${d}</div></div>`;
  return `<div class="page-head"><div><h1>Admin</h1><span class="muted">Every salon on this Postern</span></div></div>
  <div class="stats">${card('Salons', s.salons, `${s.new_7d} new in 7 days · ${s.admins} admin${s.admins === 1 ? '' : 's'}`)}${card('Chat bookings', s.bookings, 'booked by the assistant')}${card('Conversations', s.conversations, `${s.messages} messages left for owners`)}${card('Booked value', money(s.booked_value_cents), 'across all salons')}</div>
  <section class="card" style="padding:.4rem .6rem"><div class="tablewrap"><table><thead><tr><th>Owner</th><th>Salon</th><th>Joined</th><th class="right">Bookings</th><th class="right">Chats</th><th>Role</th><th></th></tr></thead><tbody>
  ${a.users.map((u) => { const me = u.id === state.user.id; return `<tr><td><b>${esc(u.name)}</b>${me ? ' <span class="badge grey">you</span>' : ''}<div class="sub">${esc(u.email)}</div></td><td>${esc(u.business || '-')}${u.slug ? `<div class="sub"><a href="/b/${esc(u.slug)}" target="_blank" rel="noopener">/b/${esc(u.slug)}</a></div>` : ''}</td><td class="nowrap">${esc(u.created_at.slice(0, 10))}</td><td class="right">${u.bookings}</td><td class="right">${u.conversations}</td>
    <td>${u.is_admin ? '<span class="badge blue">Admin</span>' : '<span class="badge grey">Owner</span>'}</td><td><div class="acts"><button class="btn sm" data-act="admin-toggle" data-id="${u.id}">${u.is_admin ? 'Remove admin' : 'Make admin'}</button>${me ? '' : `<button class="btn sm ghost danger" data-act="admin-delete" data-id="${u.id}">&#10005;</button>`}</div></td></tr>`; }).join('')}</tbody></table></div></section>`;
}

// ---------- forms ----------
const forms = {
  booking: guard(async (form) => {
    const f = Object.fromEntries(new FormData(form)); const custom = f.time === '__custom';
    if (custom && !f.custom_time) return showErr(form, 'Pick a time.');
    const opt = $('#bk-time').selectedOptions[0];
    const staffId = f.staff_id || (!custom && opt?.dataset.staff) || null;
    try { await api('POST', '/bookings', { items: basket(), staff_id: staffId ? Number(staffId) : null, date: f.date, time: custom ? f.custom_time : f.time, name: f.name, phone: f.phone, force: custom }); }
    catch (e) { return showErr(form, e.message); }
    closeModal(); await refresh(); toast('Booking created');
  }),
  service: guard(async (form) => {
    const fd = new FormData(form), f = Object.fromEntries(fd);
    const body = { name: f.name, description: f.description, category_id: f.category_id ? Number(f.category_id) : null, active: !!f.active };
    if (f.has_variants) {
      const [id, name, dur, price] = ['vid', 'vname', 'vdur', 'vprice'].map((k) => fd.getAll(k));
      if (!name.length) return showErr(form, 'Add at least one option, or untick the box.');
      body.variants = name.map((n, i) => ({ id: id[i] ? Number(id[i]) : undefined, name: n, duration_min: Number(dur[i]), price_cents: dollarsToCents(price[i]) }));
      if (body.variants.some((v) => !Number.isInteger(v.price_cents))) return showErr(form, 'Enter a valid price for every option.');
    } else {
      body.duration_min = Number(f.duration_min); body.price_cents = dollarsToCents(f.price);
      if (!Number.isInteger(body.price_cents)) return showErr(form, 'Enter a valid price.');
    }
    try { state.menu = await api(form.dataset.id ? 'PUT' : 'POST', form.dataset.id ? `/services/${form.dataset.id}` : '/services', body); }
    catch (e) { return showErr(form, e.message); }
    closeModal(); await refresh(); toast('Service saved');
  }),
  category: guard(async (form) => {
    try { await api(form.dataset.id ? 'PUT' : 'POST', form.dataset.id ? `/categories/${form.dataset.id}` : '/categories', { name: new FormData(form).get('name') }); }
    catch (e) { return showErr(form, e.message); }
    closeModal(); await refresh(); toast('Category saved');
  }),
  bundle: guard(async (form) => {
    const fd = new FormData(form), cents = dollarsToCents(fd.get('price'));
    if (!Number.isInteger(cents)) return showErr(form, 'Enter a valid price.');
    try { await api(form.dataset.id ? 'PUT' : 'POST', form.dataset.id ? `/bundles/${form.dataset.id}` : '/bundles', { name: fd.get('name'), description: fd.get('description'), price_cents: cents, duration_min: Number(fd.get('duration_min')), service_ids: fd.getAll('svc').map(Number), active: !!fd.get('active') }); }
    catch (e) { return showErr(form, e.message); }
    closeModal(); await refresh(); toast('Bundle saved');
  }),
  special: guard(async (form) => {
    const fd = new FormData(form), kind = fd.get('kind');
    const value = kind === 'percent' ? Number(fd.get('value')) : dollarsToCents(fd.get('value'));
    try { await api(form.dataset.id ? 'PUT' : 'POST', form.dataset.id ? `/specials/${form.dataset.id}` : '/specials', { name: fd.get('name'), description: fd.get('description'), kind, value, applies_to: fd.get('applies_to'), target_id: fd.get('target_id') ? Number(fd.get('target_id')) : null, weekdays: fd.getAll('wd'), starts_on: fd.get('starts_on') || null, ends_on: fd.get('ends_on') || null, members_only: !!fd.get('members_only'), active: !!fd.get('active') }); }
    catch (e) { return showErr(form, e.message); }
    closeModal(); await refresh(); toast('Special saved');
  }),
  plan: guard(async (form) => {
    const fd = new FormData(form), cents = dollarsToCents(fd.get('price'));
    if (!Number.isInteger(cents)) return showErr(form, 'Enter a valid price (0 for free).');
    try { await api(form.dataset.id ? 'PUT' : 'POST', form.dataset.id ? `/plans/${form.dataset.id}` : '/plans', { name: fd.get('name'), description: fd.get('description'), price_cents: cents, discount_pct: Number(fd.get('discount_pct')), active: !!fd.get('active') }); }
    catch (e) { return showErr(form, e.message); }
    closeModal(); await refresh(); toast('Plan saved');
  }),
  member: guard(async (form) => {
    const fd = new FormData(form);
    try { await api(form.dataset.id ? 'PUT' : 'POST', form.dataset.id ? `/members/${form.dataset.id}` : '/members', { plan_id: Number(fd.get('plan_id')), name: fd.get('name'), phone: fd.get('phone'), active: !!fd.get('active') }); }
    catch (e) { return showErr(form, e.message); }
    closeModal(); await refresh(); toast('Member saved');
  }),
  staff: guard(async (form) => {
    const fd = new FormData(form); const all = fd.get('all'); const ids = fd.getAll('svc').map(Number);
    try { await api(form.dataset.id ? 'PUT' : 'POST', form.dataset.id ? `/staff/${form.dataset.id}` : '/staff', { name: fd.get('name'), active: !!fd.get('active'), service_ids: all ? null : ids }); }
    catch (e) { return showErr(form, e.message); }
    closeModal(); await refresh(); toast('Team member saved');
  }),
  faq: guard(async (form) => {
    try { await api(form.dataset.id ? 'PUT' : 'POST', form.dataset.id ? `/faqs/${form.dataset.id}` : '/faqs', Object.fromEntries(new FormData(form))); }
    catch (e) { return showErr(form, e.message); }
    closeModal(); await refresh(); toast('Saved');
  }),
  business: guard(async (form) => {
    const f = Object.fromEntries(new FormData(form)); const hours = {};
    for (const [k] of DAYS) hours[k] = form.querySelector(`[data-day=${k}]`).checked ? { open: f[`open_${k}`], close: f[`close_${k}`] } : null;
    try { state.user = (await api('PATCH', '/business', { ...f, sms_enabled: !!f.sms_enabled, reminder_enabled: !!f.reminder_enabled, sms_sender: f.sender, hours, min_notice_hours: Number(f.min_notice_hours), max_days_ahead: Number(f.max_days_ahead), slot_step_min: Number(f.slot_step_min), cancel_hours: Number(f.cancel_hours) })).user; }
    catch (e) { return showErr(form, e.message); }
    render(); await go(); toast('Settings saved');
  }),
  password: guard(async (form) => {
    try { await api('POST', '/me/password', Object.fromEntries(new FormData(form))); } catch (e) { return showErr(form, e.message); }
    form.reset(); toast('Password updated');
  }),
  deleteaccount: guard(async (form) => {
    try { await api('DELETE', '/me', Object.fromEntries(new FormData(form))); } catch (e) { return showErr(form, e.message); }
    closeModal(); state.user = null; state.authMode = 'signup'; render(); toast('Your account has been deleted');
  }),
};

// ---------- events ----------
const byId = (list, id) => list.find((x) => x.id === Number(id));
const actions = {
  logout: async () => { await api('POST', '/auth/logout'); state.user = null; state.authMode = 'login'; render(); },
  close: closeModal,
  copy: async (el) => { await navigator.clipboard.writeText(el.dataset.text); toast('Copied'); },
  sample: async () => { await api('POST', '/sample'); await refresh(); toast('Sample menu and team added'); },
  'new-booking': bookingForm,
  bk: async (el) => { if (el.dataset.s === 'cancelled' && !confirm('Cancel this booking?')) return; await api('PATCH', `/bookings/${el.dataset.id}`, { status: el.dataset.s }); await refresh(); toast('Updated'); },
  week: async (el) => { const n = Number(el.dataset.n); state.from = n === 0 ? state.now.date : addDays(state.from, n); await go(); },
  cb: async (el) => { await api('POST', `/callbacks/${el.dataset.id}/handled`, { handled: el.dataset.h === '1' }); await refresh(); },
  conv: async (el) => {
    const d = await api('GET', `/conversations/${el.dataset.id}`);
    openModal(`<h2>${esc(d.conversation.customer_name || 'Visitor')} ${outcomeBadge(d.conversation.outcome)}</h2><div class="tr">${d.messages.map((m) => `<div class="m ${m.role}">${esc(m.body)}</div>`).join('')}</div><div class="foot"><button class="btn" data-act="close">Close</button></div>`);
  },
  'new-service': () => serviceForm(), 'edit-service': (el) => serviceForm(byId(state.menu.services, el.dataset.id)),
  'del-service': async (el) => { const x = byId(state.menu.services, el.dataset.id); if (confirm(`Delete "${x.name}"? It is also removed from any bundle. Existing bookings keep their details.`)) { await api('DELETE', `/services/${x.id}`); await refresh(); toast('Service deleted'); } },
  'new-category': () => categoryForm(), 'edit-category': (el) => categoryForm(byId(state.menu.categories, el.dataset.id)),
  'del-category': async (el) => { const c = byId(state.menu.categories, el.dataset.id); if (confirm(`Delete the "${c.name}" category? Its services are kept, just uncategorised.`)) { await api('DELETE', `/categories/${c.id}`); await refresh(); } },
  'new-bundle': () => bundleForm(), 'edit-bundle': (el) => bundleForm(byId(state.menu.bundles, el.dataset.id)),
  'del-bundle': async (el) => { const x = byId(state.menu.bundles, el.dataset.id); if (confirm(`Delete the "${x.name}" bundle?`)) { await api('DELETE', `/bundles/${x.id}`); await refresh(); } },
  'new-special': () => specialForm(), 'edit-special': (el) => specialForm(byId(state.menu.specials, el.dataset.id)),
  'del-special': async (el) => { const x = byId(state.menu.specials, el.dataset.id); if (confirm(`Delete "${x.name}"?`)) { await api('DELETE', `/specials/${x.id}`); await refresh(); } },
  'new-plan': () => planForm(), 'edit-plan': (el) => planForm(byId(state.menu.plans, el.dataset.id)),
  'del-plan': async (el) => { const x = byId(state.menu.plans, el.dataset.id); if (confirm(`Delete the "${x.name}" plan? Its members are removed too.`)) { await api('DELETE', `/plans/${x.id}`); await refresh(); } },
  'new-member': () => memberForm(), 'edit-member': (el) => memberForm(byId(state.members, el.dataset.id)),
  'del-member': async (el) => { const x = byId(state.members, el.dataset.id); if (confirm(`Remove ${x.name} as a member?`)) { await api('DELETE', `/members/${x.id}`); await refresh(); } },
  'add-variant': () => { $('#vrows').insertAdjacentHTML('beforeend', variantRow()); $('#vrows .vrow:last-child [name=vname]').focus(); },
  'rm-row': (el) => el.closest('.vrow').remove(),
  'add-line': () => { $('#bk-lines').insertAdjacentHTML('beforeend', bkLine()); syncLines(); refreshSlots(); },
  'rm-line': (el) => { if (document.querySelectorAll('#bk-lines .bkline').length > 1) { el.closest('.bkline').remove(); refreshSlots(); } },
  'test-text': () => { const p = prompt('Send a test text to which mobile number?'); if (p) return api('POST', '/outbox/test', { phone: p }).then(async (r) => { await refresh(); toast(r.provider === 'twilio' ? 'Test text sent' : 'Test text created (preview mode: not sent to a phone)'); }); },
  'process-texts': async () => { const r = await api('POST', '/outbox/process'); await refresh(); toast(r.processed ? `${r.processed} text${r.processed === 1 ? '' : 's'} processed` : 'Nothing is due right now'); },
  'new-staff': () => staffForm(), 'edit-staff': (el) => staffForm(byId(state.staff, el.dataset.id)),
  'del-staff': async (el) => { const p = byId(state.staff, el.dataset.id); if (confirm(`Remove ${p.name}?`)) { await api('DELETE', `/staff/${p.id}`); await refresh(); } },
  'new-faq': () => faqForm(), 'edit-faq': (el) => faqForm(byId(state.faqs, el.dataset.id)),
  'del-faq': async (el) => { await api('DELETE', `/faqs/${el.dataset.id}`); await refresh(); },
  'admin-toggle': async (el) => { const u = byId(state.admin.users, el.dataset.id); await api('POST', `/admin/users/${u.id}/admin`, { is_admin: !u.is_admin }); if (u.id === state.user.id) { state.user = (await api('GET', '/me')).user; render(); } await go(); toast('Updated'); },
  'admin-delete': async (el) => { const u = byId(state.admin.users, el.dataset.id); if (confirm(`Permanently delete ${u.business || u.name} (${u.email}) and ALL their data?`)) { await api('DELETE', `/admin/users/${u.id}`); await go(); toast('Account deleted'); } },
  'delete-account': () => openModal(`<h2>Delete your account?</h2><form data-form="deleteaccount"><div class="err" hidden role="alert"></div><p>This permanently deletes your salon, bookings and conversations. Enter your password to confirm.</p><label>Password<input name="password" type="password" autocomplete="current-password" required></label><div class="foot"><button type="button" class="btn" data-act="close">Cancel</button><button class="btn danger">Delete everything</button></div></form>`),
};

document.addEventListener('click', guard(async (e) => {
  const mode = e.target.closest('[data-mode]');
  if (mode) { state.authMode = mode.dataset.mode; history.replaceState(null, '', '#/' + state.authMode); return renderAuth(); }
  const tab = e.target.closest('[data-tab]'); if (tab) { state.inboxTab = tab.dataset.tab; return renderView(); }
  const stab = e.target.closest('[data-stab]'); if (stab) { state.setupTab = stab.dataset.stab; return renderView(); }
  const el = e.target.closest('[data-act]');
  if (el) { e.preventDefault(); await actions[el.dataset.act]?.(el); }
}));
document.addEventListener('submit', async (e) => {
  const form = e.target;
  if (form.id === 'authform') {
    e.preventDefault();
    const btn = $('#authbtn'), err = $('#autherr'); err.hidden = true; btn.disabled = true;
    try {
      state.user = (await api('POST', `/auth/${state.authMode}`, Object.fromEntries(new FormData(form)))).user;
      await loadCore(); location.hash = '#/dashboard'; render(); go();
      if (state.authMode === 'signup') toast(`Welcome to Postern, ${state.user.name.split(' ')[0]}!`);
    } catch (ex) { err.textContent = ex.message; err.hidden = false; btn.disabled = false; }
  } else if (form.dataset.form) { e.preventDefault(); $('.err', form) && ($('.err', form).hidden = true); forms[form.dataset.form]?.(form); }
});
document.addEventListener('change', (e) => {
  const t = e.target;
  if (t.matches('#bk-date, #bk-staff, #bk-phone')) refreshSlots();
  if (t.matches('.bk-item, .bk-var')) { syncLines(); refreshSlots(); }
  if (t.name === 'has_variants') { const on = t.checked, simple = $('#simple-fields'), vf = $('#variant-fields'); simple.hidden = on; vf.hidden = !on; simple.querySelectorAll('input').forEach((i) => { i.disabled = on; }); vf.querySelectorAll('input').forEach((i) => { i.disabled = !on; }); if (on && !$('#vrows').children.length) { const base = Number(t.form.price.value) || 0, d = Number(t.form.duration_min.value) || 60; $('#vrows').innerHTML = [['Short', d, base], ['Medium', d + 15, base], ['Long', d + 30, base]].map(([n, dd, pp]) => variantRow({ name: n, duration_min: dd, price_cents: Math.round(pp * 100) })).join(''); } }
  if (t.id === 'sp-applies') { const tg = $('#sp-target'); tg.innerHTML = targetOptions(t.value); tg.disabled = t.value === 'all'; }
  if (t.closest('#bundle-svcs')) bundleSum(t.form);
  if (t.id === 'bk-time') $('#bk-custom').hidden = t.value !== '__custom';
  if (t.id === 'jump' && t.value) { state.from = t.value; go(); }
  if (t.dataset?.day) { const k = t.dataset.day; for (const n of ['open_', 'close_']) { const i = t.closest('.hrow').querySelector(`[name=${n}${k}]`); i.disabled = !t.checked; } }
  if (t.name === 'all') $$checks(t.form);
});
function bundleSum(form) {
  const on = [...form.querySelectorAll('[name=svc]:checked')]; const p = on.reduce((a, c) => a + Number(c.dataset.p), 0), d = on.reduce((a, c) => a + Number(c.dataset.d), 0);
  const el = $('#bundle-sum'), txt = on.length ? `Bought separately: ${money(p)} (cheapest options) · about ${durText(Math.ceil(d / 15) * 15)} in total` : '';
  if (el && el.textContent !== txt) el.textContent = txt; // only when changed: the modal MutationObserver calls this too
}
function $$checks(form) { const all = form.querySelector('[name=all]').checked; form.querySelectorAll('[name=svc]').forEach((c) => { c.disabled = all; }); }
document.addEventListener('DOMContentLoaded', () => {});
new MutationObserver(() => { const f = modal.querySelector('form[data-form=staff]'); if (f) $$checks(f); const b = modal.querySelector('form[data-form=bundle]'); if (b) bundleSum(b); const v = modal.querySelector('#variant-fields'); if (v && v.hidden) v.querySelectorAll('input').forEach((i) => { i.disabled = true; }); }).observe(modal, { childList: true, subtree: true });

boot();
