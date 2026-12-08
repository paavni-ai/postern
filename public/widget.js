/*! Postern chat widget. Add to any website:
 *  <script src="https://YOUR-POSTERN-HOST/widget.js" data-salon="your-slug" data-color="#1b2a49" defer></script> */
(function () {
  var s = document.currentScript;
  if (!s) return;
  var slug = s.getAttribute('data-salon');
  if (!slug) return console.warn('Postern: add data-salon="your-slug" to the script tag.');
  var origin = new URL(s.src).origin;
  var color = /^#[0-9a-f]{6}$/i.test(s.getAttribute('data-color') || '') ? s.getAttribute('data-color') : '#1b2a49';

  var btn = document.createElement('button');
  btn.type = 'button'; btn.setAttribute('aria-label', 'Chat with us'); btn.setAttribute('aria-expanded', 'false');
  btn.innerHTML = '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/></svg>';
  var b = btn.style;
  b.position = 'fixed'; b.right = '20px'; b.bottom = '20px'; b.width = '58px'; b.height = '58px'; b.borderRadius = '50%'; b.border = '0'; b.cursor = 'pointer';
  b.background = color; b.boxShadow = '0 6px 24px rgba(0,0,0,.25)'; b.zIndex = '2147483646'; b.display = 'grid'; b.placeItems = 'center'; b.transition = 'transform .15s';
  btn.onmouseenter = function () { b.transform = 'scale(1.06)'; }; btn.onmouseleave = function () { b.transform = 'none'; };

  var frame = document.createElement('iframe');
  frame.title = 'Chat'; frame.setAttribute('loading', 'lazy');
  var f = frame.style;
  f.position = 'fixed'; f.right = '20px'; f.bottom = '92px'; f.width = 'min(380px, calc(100vw - 24px))'; f.height = 'min(600px, calc(100vh - 120px))';
  f.border = '0'; f.borderRadius = '16px'; f.boxShadow = '0 12px 48px rgba(0,0,0,.3)'; f.zIndex = '2147483647'; f.display = 'none'; f.background = '#fff';

  var loaded = false;
  btn.addEventListener('click', function () {
    var open = f.display === 'none';
    if (open && !loaded) { frame.src = origin + '/b/' + encodeURIComponent(slug); loaded = true; }
    f.display = open ? 'block' : 'none';
    btn.setAttribute('aria-expanded', String(open));
  });
  document.body.appendChild(frame); document.body.appendChild(btn);
})();
