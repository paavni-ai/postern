// Landing page behaviour: sticky-nav styling, scroll reveals, and "Open dashboard" for signed-in visitors.
const nav = document.getElementById('nav');
const onScroll = () => nav.classList.toggle('stuck', window.scrollY > 8);
onScroll();
window.addEventListener('scroll', onScroll, { passive: true });

// stagger siblings a little, then reveal when scrolled into view
document.querySelectorAll('.grid3, .steps, .tones, .plans').forEach((g) =>
  [...g.children].forEach((c, i) => c.style.setProperty('--d', `${i * 70}ms`)));
const items = document.querySelectorAll('.reveal');
if ('IntersectionObserver' in window) {
  const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { threshold: 0.12 });
  items.forEach((el) => io.observe(el));
} else items.forEach((el) => el.classList.add('in'));

// if already logged in, swap the buttons
fetch('/api/me').then((r) => (r.ok ? r.json() : null)).then((d) => {
  if (!d) return;
  document.getElementById('navcta').innerHTML = '<a class="btn primary" href="/app#/dashboard">Open dashboard &rarr;</a>';
  document.querySelectorAll('a[href="/app#/signup"]').forEach((a) => { a.href = '/app#/dashboard'; });
}).catch(() => {});
