// Customer-facing chat. Talks to /api/public/:slug/chat. No frameworks, no third parties.
const slug = decodeURIComponent(location.pathname.split('/').filter(Boolean)[1] || '');
const $ = (id) => document.getElementById(id);
const log = $('log'), quick = $('quick'), form = $('form'), input = $('input'), send = $('send');
const KEY = `postern:${slug}`;
let token = null;
try { token = sessionStorage.getItem(KEY); } catch { /* storage blocked in some iframes */ }
let busy = false;

function onBrand(hex) { // readable text colour on the brand colour
  const n = parseInt(hex.slice(1), 16), [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return (0.299 * r + 0.587 * g + 0.114 * b) > 165 ? '#111827' : '#ffffff';
}
function add(text, who) {
  const el = document.createElement('div');
  el.className = `msg ${who}`;
  el.textContent = text;
  log.append(el);
  log.scrollTop = log.scrollHeight;
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(body) {
  const r = await fetch(`/api/public/${encodeURIComponent(slug)}/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, message: body }) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Something went wrong.');
  token = data.token;
  try { sessionStorage.setItem(KEY, token); } catch { /* ignore */ }
  return data;
}
async function show(data) {
  quick.replaceChildren();
  for (const t of data.replies) {
    const dots = document.createElement('div'); dots.className = 'typing'; dots.innerHTML = '<i></i><i></i><i></i>';
    log.append(dots); log.scrollTop = log.scrollHeight;
    await wait(Math.min(900, 350 + t.length * 6));
    dots.remove(); add(t, 'bot');
  }
  for (const q of data.quick || []) {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = q;
    b.addEventListener('click', () => say(q));
    quick.append(b);
  }
}
async function say(text) {
  text = text.trim();
  if (!text || busy) return;
  busy = true; send.disabled = true;
  quick.replaceChildren(); add(text, 'me'); input.value = '';
  try { await show(await api(text)); }
  catch (e) { add(e.message + ' You can also call us directly.', 'bot'); }
  busy = false; send.disabled = false; input.focus({ preventScroll: true });
}
form.addEventListener('submit', (e) => { e.preventDefault(); say(input.value); });

(async function init() {
  try {
    const r = await fetch(`/api/public/${encodeURIComponent(slug)}/info`);
    if (!r.ok) throw new Error();
    const info = await r.json();
    if (/^#[0-9a-f]{6}$/i.test(info.brand_color)) {
      document.documentElement.style.setProperty('--brand', info.brand_color);
      document.documentElement.style.setProperty('--on-brand', onBrand(info.brand_color));
    }
    $('biz').textContent = info.business; $('avatar').textContent = info.bot_name[0].toUpperCase();
    $('sub').textContent = `${info.bot_name} · ${info.open_now ? 'Open now' : 'Closed — I can still help'}`;
    $('sub').classList.toggle('closed', !info.open_now);
    document.title = `Chat with ${info.business}`;
    $('menulink').href = `/menu/${encodeURIComponent(slug)}`;
  } catch {
    $('chat').innerHTML = '<p style="padding:2rem;text-align:center">Sorry, this chat link isn’t valid.</p>'; return;
  }
  if (token) { // returning visitor in the same tab: don't greet twice
    const r = await api('').catch(() => null);
    if (r && !r.replies.length) { add('Welcome back! How can I help?', 'bot'); quick.replaceChildren(...['Book an appointment', 'Prices', 'Opening hours'].map((q) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = q; b.addEventListener('click', () => say(q)); return b; })); return; }
  }
  busy = true; await show(await api('').catch(() => ({ replies: ['Hi! Sorry, I had trouble connecting.'], quick: [] }))); busy = false;
  const q = new URLSearchParams(location.search).get('q'); // arriving from the menu page: "Book Hair Spa"
  if (q) say(q.slice(0, 200));
})();
