// Public menu page: every service, hair-length option, bundle, special and membership. Built with textContent only.
const slug = decodeURIComponent(location.pathname.split('/').filter(Boolean)[1] || '');
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
let money = (c) => `$${(c / 100).toFixed(2)}`;
const dur = (m) => (m >= 60 ? `${Math.floor(m / 60)} hr${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`);
const range = (lo, hi, f) => (lo === hi ? f(lo) : `${f(lo)}–${f(hi)}`);
const chatLink = (q) => `/b/${encodeURIComponent(slug)}${q ? `?q=${encodeURIComponent(q)}` : ''}`;
const t12 = (t) => { const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'am' : 'pm'}`; };

function onBrand(hex) { const n = parseInt(hex.slice(1), 16); return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) > 165 ? '#111827' : '#ffffff'; }

function serviceCard(s) {
  const c = el('article', 'card');
  const top = el('div', 'top');
  top.append(el('h3', '', s.name));
  top.append(el('span', 'price', s.price.varies ? `from ${money(s.price.lo)}` : money(s.price.lo)));
  c.append(top);
  c.append(el('p', 'meta', range(s.duration.lo, s.duration.hi, dur)));
  if (s.description) c.append(el('p', 'desc', s.description));
  if (s.variants.length) {
    const ul = el('ul', 'variants');
    for (const v of s.variants) { const li = el('li'); li.append(el('span', '', `${v.name} · ${dur(v.duration_min)}`), el('b', '', money(v.price_cents))); ul.append(li); }
    c.append(ul);
  }
  const a = el('a', 'btn sm', 'Book this'); a.href = chatLink(`Book ${s.name}`);
  const w = el('div', 'actions'); w.append(a); c.append(w);
  return c;
}

function section(id, title) { const s = el('section'); s.id = id; s.append(el('h2', '', title)); return s; }

(async function init() {
  let m;
  try {
    const r = await fetch(`/api/public/${encodeURIComponent(slug)}/menu`);
    if (!r.ok) throw new Error();
    m = await r.json();
  } catch { $('main').textContent = 'Sorry, this menu link isn’t valid.'; return; }
  money = (c) => new Intl.NumberFormat('en-AU', { style: 'currency', currency: m.currency, minimumFractionDigits: c % 100 ? 2 : 0 }).format(c / 100);
  if (/^#[0-9a-f]{6}$/i.test(m.brand_color)) { document.documentElement.style.setProperty('--brand', m.brand_color); document.documentElement.style.setProperty('--on-brand', onBrand(m.brand_color)); }
  document.title = `${m.business} — menu & prices`;
  $('biz').textContent = m.business; $('where').textContent = m.address || '';
  $('botname').textContent = m.bot_name; $('book').href = chatLink('');
  if (m.phone) { const c = $('call'); c.hidden = false; c.textContent = `Call ${m.phone}`; c.href = `tel:${m.phone.replace(/[^\d+]/g, '')}`; }

  const main = $('main'), chips = $('chiplist'); main.replaceChildren();
  const chip = (id, label) => { const a = el('a', 'chip', label); a.href = `#${id}`; chips.append(a); };
  const live = m.specials;

  if (m.bundles.length || live.length || m.plans.length) {
    const s = section('deals', 'Deals & bundles'); chip('deals', 'Deals');
    const grid = el('div', 'deal-grid');
    for (const b of m.bundles) {
      const c = el('article', 'card deal'); const top = el('div', 'top');
      const h = el('h3', '', b.name); if (b.saving_cents) h.append(el('span', 'tag', `Save ${money(b.saving_cents)}`));
      top.append(h, el('span', 'price', money(b.price_cents))); c.append(top);
      c.append(el('p', 'meta', dur(b.duration_min)));
      c.append(el('p', 'includes', `Includes ${b.includes.join(', ')}`));
      if (b.description) c.append(el('p', 'desc', b.description));
      const a = el('a', 'btn sm', 'Book this bundle'); a.href = chatLink(`Book ${b.name} bundle`); const w = el('div', 'actions'); w.append(a); c.append(w);
      grid.append(c);
    }
    for (const sp of live) {
      const c = el('article', 'card deal'); const top = el('div', 'top'); const h = el('h3', '', sp.name);
      if (sp.members_only) h.append(el('span', 'tag member', 'Members'));
      top.append(h); c.append(top, el('p', 'meta', sp.text));
      if (sp.description) c.append(el('p', 'desc', sp.description));
      grid.append(c);
    }
    s.append(grid); main.append(s);
  }
  for (const [i, g] of m.groups.entries()) {
    const id = `cat-${i}`; const s = section(id, g.name); chip(id, g.name);
    const grid = el('div', 'grid'); for (const sv of g.services) grid.append(serviceCard(sv));
    s.append(grid); main.append(s);
  }
  if (m.plans.length) {
    const s = section('membership', 'Membership'); chip('membership', 'Membership');
    const grid = el('div', 'grid');
    for (const p of m.plans) {
      const c = el('article', 'card'); const top = el('div', 'top');
      top.append(el('h3', '', p.name), el('span', 'price', p.price_cents ? `${money(p.price_cents)}/month` : 'Free'));
      c.append(top, el('p', 'meta', `${p.discount_pct}% off every service${p.description ? ` · ${p.description}` : ''}`)); grid.append(c);
    }
    s.append(grid); main.append(s);
  }
  const names = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };
  const hs = section('hours', 'Opening hours'); const grid = el('div', 'hours');
  for (const [k, n] of Object.entries(names)) { const h = m.hours[k]; grid.append(el('b', '', n), el('span', '', h && h.open ? `${t12(h.open)} – ${t12(h.close)}` : 'Closed')); }
  hs.append(grid); main.append(hs);
  if (!m.groups.length) main.prepend(el('p', 'muted', 'The menu is being set up — please check back soon.'));
})();
