// Postern owner app - vanilla JS, no build step.
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const DAYS = [['mon', 'Monday'], ['tue', 'Tuesday'], ['wed', 'Wednesday'], ['thu', 'Thursday'], ['fri', 'Friday'], ['sat', 'Saturday'], ['sun', 'Sunday']];
const TZ = ['Australia/Sydney', 'Australia/Melbourne', 'Australia/Brisbane', 'Australia/Adelaide', 'Australia/Perth', 'Australia/Darwin', 'Australia/Hobart', 'Pacific/Auckland', 'Asia/Singapore', 'Asia/Kolkata', 'Europe/London', 'Europe/Paris', 'America/New_York', 'America/Chicago', 'America/Los_Angeles', 'America/Toronto'];

const state = { user: null, dash: null, services: [], staff: [], faqs: [], bookings: [], now: null, from: null, convs: [], callbacks: [], inboxTab: 'messages', setupTab: 'services', admin: null, authMode: 'login' };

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
  const [d, s, st] = await Promise.all([api('GET', '/dashboard'), api('GET', '/services'), api('GET', '/staff')]);
  state.dash = d; state.services = s.services; state.staff = st.staff; state.now = d.now;
  if (!state.from) state.from = d.now.date;
}
const refresh = async () => { await loadCore(); await loadRoute(); renderView(); updateBadges(); };
const routes = { dashboard: viewDashboard, bookings: viewBookings, inbox: viewInbox, setup: viewSetup, install: viewInstall, settings: viewSettings, admin: viewAdmin };
const currentRoute = () => { const r = location.hash.replace('#/', '').split('?')[0] || 'dashboard'; if (r === 'admin' && !state.user?.is_admin) return 'dashboard'; return routes[r] ? r : 'dashboard'; };

async function loadRoute() {
  const r = currentRoute();
  if (r === 'bookings') { const to = addDays(state.from, 6); const d = await api('GET', `/bookings?from=${state.from}&to=${to}`); state.bookings = d.bookings; state.now = d.now; }
  if (r === 'inbox') { const [c, cb] = await Promise.all([api('GET', '/conversations'), api('GET', '/callbacks')]); state.convs = c.conversations; state.callbacks = cb.callbacks; }
  if (r === 'setup') { state.faqs = (await api('GET', '/faqs')).faqs; }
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
      <a href="#/setup" data-r="setup">&#9986; Services &amp; team</a>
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
  const steps = [['services', 'Add your services', '#/setup'], ['hours', 'Set your opening hours', '#/settings'], ['address', 'Add your address & phone', '#/settings'], ['faqs', 'Review the common questions Posy can answer', '#/setup'], ['tested', 'Try Posy yourself', '#/install']];
  const left = steps.filter(([k]) => !d.setup[k]);
  const link = `${location.origin}/b/${u.slug}`;
  return `<div class="page-head"><div><h1>Good ${new Date().getHours() < 12 ? 'morning' : 'day'}, ${esc(u.name.split(' ')[0])}</h1><span class="muted">${esc(dayLabel(d.now.date, d.now.date))}</span></div>
    <div class="actions"><button class="btn amber" data-act="new-booking">+ New booking</button></div></div>
  ${left.length ? `<section class="card" style="margin-bottom:1rem"><h2>Get ${esc(u.bot_name)} ready</h2><p class="sub">${5 - left.length} of 5 done.</p><ul class="checklist">${steps.map(([k, t, h]) => `<li class="${d.setup[k] ? 'ok' : ''}"><span class="dot">${d.setup[k] ? '&#10003;' : ''}</span><span>${d.setup[k] ? esc(t) : `<a href="${h}">${esc(t)}</a>`}</span></li>`).join('')}</ul>
    ${!d.setup.services ? '<p style="margin:.9rem 0 0"><button class="btn sm" data-act="sample">Load sample services &amp; team</button></p>' : ''}</section>` : ''}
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
      <span>${esc(b.service_name)}${b.staff_name ? ` · ${esc(b.staff_name)}` : ''} · ${money(b.price_cents)}${b.customer_phone ? ` · <a href="tel:${esc(b.customer_phone)}">${esc(b.customer_phone)}</a>` : ''} · ${esc(b.code)}</span></div>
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
function bookingForm() {
  if (!state.services.some((s) => s.active)) return toast('Add a service first (Services & team).', true);
  openModal(`<h2>New booking</h2><form data-form="booking"><div class="err" hidden role="alert"></div>
    <div class="row"><label>Service<select name="service_id" id="bk-svc">${state.services.filter((s) => s.active).map((s) => `<option value="${s.id}">${esc(s.name)} · ${s.duration_min} min</option>`).join('')}</select></label>
      <label>With<select name="staff_id" id="bk-staff"></select></label></div>
    <div class="row"><label>Date<input name="date" id="bk-date" type="date" required value="${state.now.date}"></label><label>Time<select name="time" id="bk-time"></select></label></div>
    <label id="bk-custom" hidden>Custom time <span class="hint">(overrides availability)</span><input name="custom_time" type="time"></label>
    <div class="row"><label>Customer name<input name="name" required maxlength="80"></label><label>Phone<input name="phone" maxlength="40" inputmode="tel"></label></div>
    <div class="foot"><button type="button" class="btn" data-act="close">Cancel</button><button class="btn primary">Create booking</button></div></form>`);
  refreshSlots();
}
async function refreshSlots() {
  const svc = $('#bk-svc'), staffSel = $('#bk-staff'), date = $('#bk-date'), time = $('#bk-time');
  if (!svc) return;
  const sid = Number(svc.value);
  const eligible = state.staff.filter((p) => p.active && (!p.service_ids || p.service_ids.includes(sid)));
  const keep = staffSel.value;
  staffSel.innerHTML = `<option value="">Anyone free</option>${eligible.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}`;
  if ([...staffSel.options].some((o) => o.value === keep)) staffSel.value = keep;
  if (!date.value) return;
  try {
    const r = await api('GET', `/availability?service_id=${sid}&date=${date.value}${staffSel.value ? `&staff_id=${staffSel.value}` : ''}`);
    time.innerHTML = r.slots.map((s) => `<option value="${s.time}" data-staff="${s.staff_id ?? ''}">${fmtT(s.time)}${!staffSel.value && s.staff_name ? ` · ${esc(s.staff_name)}` : ''}</option>`).join('') + '<option value="__custom">Other time…</option>';
    if (!r.slots.length) time.value = '__custom';
    $('#bk-custom').hidden = time.value !== '__custom';
  } catch (e) { toast(e.message, true); }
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

// ---------- services, team, FAQs ----------
function viewSetup() {
  const tab = state.setupTab;
  const head = `<div class="page-head"><h1>Services &amp; team</h1></div><div class="tabs2"><button class="${tab === 'services' ? 'on' : ''}" data-stab="services">Services</button><button class="${tab === 'team' ? 'on' : ''}" data-stab="team">Team</button><button class="${tab === 'faqs' ? 'on' : ''}" data-stab="faqs">Questions Posy can answer</button></div>`;
  if (tab === 'services') return head + `<p><button class="btn primary" data-act="new-service">+ Add service</button> ${!state.services.length ? '<button class="btn" data-act="sample">Load sample services &amp; team</button>' : ''}</p>
    <div class="card" style="padding:.3rem .6rem"><div class="tablewrap"><table><thead><tr><th>Service</th><th>Duration</th><th class="right">Price</th><th>Bookable</th><th></th></tr></thead><tbody>
    ${state.services.map((s) => `<tr><td><b>${esc(s.name)}</b></td><td>${s.duration_min} min</td><td class="right">${money(s.price_cents)}</td><td>${s.active ? '<span class="badge green">Yes</span>' : '<span class="badge grey">Hidden</span>'}</td><td><div class="acts"><button class="btn sm ghost" data-act="edit-service" data-id="${s.id}">&#9998;</button><button class="btn sm ghost danger" data-act="del-service" data-id="${s.id}">&#10005;</button></div></td></tr>`).join('') || '<tr><td colspan="5" class="empty">No services yet.</td></tr>'}</tbody></table></div></div>`;
  if (tab === 'team') return head + `<p><button class="btn primary" data-act="new-staff">+ Add team member</button></p><p class="muted small">Postern books each customer with someone who is free. With no team members it treats the salon as one chair.</p>
    <div class="team">${state.staff.map((p) => `<div class="member"><h3>${esc(p.name)} ${p.active ? '' : '<span class="badge grey">inactive</span>'}</h3><div class="tags">${p.service_ids ? p.service_ids.map((id) => `<span class="badge grey">${esc(state.services.find((s) => s.id === id)?.name || '?')}</span>`).join('') : '<span class="badge blue">Does every service</span>'}</div>
      <div class="acts" style="justify-content:flex-start"><button class="btn sm" data-act="edit-staff" data-id="${p.id}">Edit</button><button class="btn sm ghost danger" data-act="del-staff" data-id="${p.id}">Remove</button></div></div>`).join('') || '<div class="card empty">No team members yet.</div>'}</div>`;
  return head + `<p><button class="btn primary" data-act="new-faq">+ Add question</button></p><p class="muted small">Posy matches customers’ questions to these using the keywords. Add the things people always ask.</p>
    <div class="card" style="padding:.3rem .8rem">${state.faqs.map((f) => `<div class="convrow" style="cursor:default"><div class="who"><b>${esc(f.question)}</b><span>${esc(f.answer)}</span></div><div class="acts"><button class="btn sm ghost" data-act="edit-faq" data-id="${f.id}">&#9998;</button><button class="btn sm ghost danger" data-act="del-faq" data-id="${f.id}">&#10005;</button></div></div>`).join('') || '<div class="empty">No questions yet.</div>'}</div>`;
}
const serviceForm = (s) => openModal(`<h2>${s ? 'Edit service' : 'Add service'}</h2><form data-form="service" data-id="${s?.id || ''}"><div class="err" hidden role="alert"></div>
  <label>Name<input name="name" required maxlength="80" value="${esc(s?.name || '')}" placeholder="e.g. Women's Cut"></label>
  <div class="row"><label>Duration (minutes)<input name="duration_min" type="number" min="5" max="600" step="5" required value="${s?.duration_min || 30}"></label><label>Price (${esc(state.user.currency)})<input name="price" inputmode="decimal" required value="${s ? (s.price_cents / 100).toFixed(2) : ''}" placeholder="0.00"></label></div>
  <label style="display:flex;gap:.5rem;align-items:center"><input type="checkbox" name="active" style="width:auto;margin:0" ${!s || s.active ? 'checked' : ''}> Customers can book this</label>
  <div class="foot"><button type="button" class="btn" data-act="close">Cancel</button><button class="btn primary">Save</button></div></form>`);
const staffForm = (p) => openModal(`<h2>${p ? 'Edit team member' : 'Add team member'}</h2><form data-form="staff" data-id="${p?.id || ''}"><div class="err" hidden role="alert"></div>
  <label>Name<input name="name" required maxlength="60" value="${esc(p?.name || '')}"></label>
  <label style="display:flex;gap:.5rem;align-items:center"><input type="checkbox" name="all" style="width:auto;margin:0" ${!p || !p.service_ids ? 'checked' : ''}> Does every service</label>
  <div class="checks" id="svc-checks">${state.services.map((s) => `<label><input type="checkbox" name="svc" value="${s.id}" ${p?.service_ids?.includes(s.id) ? 'checked' : ''}> ${esc(s.name)}</label>`).join('') || '<span class="muted small">Add services first.</span>'}</div>
  <label style="display:flex;gap:.5rem;align-items:center"><input type="checkbox" name="active" style="width:auto;margin:0" ${!p || p.active ? 'checked' : ''}> Taking bookings</label>
  <div class="foot"><button type="button" class="btn" data-act="close">Cancel</button><button class="btn primary">Save</button></div></form>`);
const faqForm = (f) => openModal(`<h2>${f ? 'Edit question' : 'Add question'}</h2><form data-form="faq" data-id="${f?.id || ''}"><div class="err" hidden role="alert"></div>
  <label>Question<input name="question" required maxlength="200" value="${esc(f?.question || '')}" placeholder="Do you do bridal hair?"></label>
  <label>Answer<textarea name="answer" required maxlength="800">${esc(f?.answer || '')}</textarea></label>
  <label>Keywords <span class="hint">(words customers might use, separated by spaces)</span><input name="keywords" maxlength="200" value="${esc(f?.keywords || '')}" placeholder="bridal wedding bride"></label>
  <div class="foot"><button type="button" class="btn" data-act="close">Cancel</button><button class="btn primary">Save</button></div></form>`);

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
    try { await api('POST', '/bookings', { service_id: Number(f.service_id), staff_id: staffId ? Number(staffId) : null, date: f.date, time: custom ? f.custom_time : f.time, name: f.name, phone: f.phone, force: custom }); }
    catch (e) { return showErr(form, e.message); }
    closeModal(); await refresh(); toast('Booking created');
  }),
  service: guard(async (form) => {
    const f = Object.fromEntries(new FormData(form)); const cents = dollarsToCents(f.price);
    if (!Number.isInteger(cents)) return showErr(form, 'Enter a valid price.');
    try { await api(form.dataset.id ? 'PUT' : 'POST', form.dataset.id ? `/services/${form.dataset.id}` : '/services', { name: f.name, duration_min: Number(f.duration_min), price_cents: cents, active: !!f.active }); }
    catch (e) { return showErr(form, e.message); }
    closeModal(); await refresh(); toast('Service saved');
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
    try { state.user = (await api('PATCH', '/business', { ...f, hours, min_notice_hours: Number(f.min_notice_hours), max_days_ahead: Number(f.max_days_ahead), slot_step_min: Number(f.slot_step_min), cancel_hours: Number(f.cancel_hours) })).user; }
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
  sample: async () => { await api('POST', '/sample'); await refresh(); toast('Sample services and team added'); },
  'new-booking': bookingForm,
  bk: async (el) => { if (el.dataset.s === 'cancelled' && !confirm('Cancel this booking?')) return; await api('PATCH', `/bookings/${el.dataset.id}`, { status: el.dataset.s }); await refresh(); toast('Updated'); },
  week: async (el) => { const n = Number(el.dataset.n); state.from = n === 0 ? state.now.date : addDays(state.from, n); await go(); },
  cb: async (el) => { await api('POST', `/callbacks/${el.dataset.id}/handled`, { handled: el.dataset.h === '1' }); await refresh(); },
  conv: async (el) => {
    const d = await api('GET', `/conversations/${el.dataset.id}`);
    openModal(`<h2>${esc(d.conversation.customer_name || 'Visitor')} ${outcomeBadge(d.conversation.outcome)}</h2><div class="tr">${d.messages.map((m) => `<div class="m ${m.role}">${esc(m.body)}</div>`).join('')}</div><div class="foot"><button class="btn" data-act="close">Close</button></div>`);
  },
  'new-service': () => serviceForm(), 'edit-service': (el) => serviceForm(byId(state.services, el.dataset.id)),
  'del-service': async (el) => { const s = byId(state.services, el.dataset.id); if (confirm(`Delete "${s.name}"? Existing bookings keep their details.`)) { await api('DELETE', `/services/${s.id}`); await refresh(); toast('Service deleted'); } },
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
  if (t.matches('#bk-svc, #bk-date, #bk-staff')) refreshSlots();
  if (t.id === 'bk-time') $('#bk-custom').hidden = t.value !== '__custom';
  if (t.id === 'jump' && t.value) { state.from = t.value; go(); }
  if (t.dataset?.day) { const k = t.dataset.day; for (const n of ['open_', 'close_']) { const i = t.closest('.hrow').querySelector(`[name=${n}${k}]`); i.disabled = !t.checked; } }
  if (t.name === 'all') $$checks(t.form);
});
function $$checks(form) { const all = form.querySelector('[name=all]').checked; form.querySelectorAll('[name=svc]').forEach((c) => { c.disabled = all; }); }
document.addEventListener('DOMContentLoaded', () => {});
new MutationObserver(() => { const f = modal.querySelector('form[data-form=staff]'); if (f) $$checks(f); }).observe(modal, { childList: true, subtree: true });

boot();
