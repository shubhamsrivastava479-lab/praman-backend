// Website growth tools (marketing pages only): "before you go" box, benefits strip, cookie notice, and the
// Facebook / Instagram / Google tags that let Praman ads be shown again to visitors.
// Tags are loaded ONLY if Super Admin saved their IDs AND the visitor pressed "Accept". No history tricks:
// the Back button always works (search engines penalise pages that block it).
(function () {
  if (window.__pramanGrowth) return; window.__pramanGrowth = true;
  if (/PramanApp/i.test(navigator.userAgent)) return;
  var P = location.pathname;
  if (!(P === '/' || /^\/(login\.html|instant-checks|industries\/|blog|privacy\.html)/.test(P))) return;
  try { if (localStorage.getItem('praman_token')) return; } catch (e) {}   // logged-in users are customers already
  var WA = 'https://wa.me/917065567277', t0 = Date.now(), shown = false, cfg = { exitPopup: true, banner: true, metaPixelId: '', googleTagId: '' };
  function get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function sget(k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } }
  function sset(k, v) { try { sessionStorage.setItem(k, v); } catch (e) {} }
  var done = get('pr_lead_done') === '1';

  var css = document.createElement('style');
  css.textContent = '.prg-bg{position:fixed;inset:0;background:rgba(4,52,90,.55);z-index:99998;display:none;align-items:center;justify-content:center;padding:16px}.prg-bg.on{display:flex}' +
    '.prg-box{background:#fff;border-radius:14px;max-width:440px;width:100%;padding:22px 20px;box-shadow:0 20px 60px rgba(0,0,0,.35);font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#17202a;position:relative;max-height:92vh;overflow:auto}' +
    '.prg-box h3{margin:0 0 6px;font-size:20px;color:#04345a}.prg-box p{margin:0 0 10px;font-size:14px;color:#44505c}.prg-box ul{margin:0 0 12px;padding-left:18px;font-size:14px;line-height:1.55}' +
    '.prg-box input[type=text],.prg-box input[type=tel]{width:100%;box-sizing:border-box;padding:11px;border:1px solid #c8d3de;border-radius:8px;margin-bottom:8px;font-size:15px}' +
    '.prg-box label.c{display:flex;gap:8px;font-size:12.5px;color:#556;margin:4px 0 10px;align-items:flex-start}.prg-box button.go{width:100%;padding:12px;border:0;border-radius:8px;background:#0a4a7c;color:#fff;font-size:15px;font-weight:700;cursor:pointer}' +
    '.prg-x{position:absolute;top:8px;right:12px;border:0;background:none;font-size:24px;cursor:pointer;color:#667}.prg-m{font-size:13px;margin-top:8px;min-height:16px}' +
    '.prg-bar{position:fixed;left:0;right:0;bottom:0;z-index:99990;background:#04345a;color:#fff;display:none;align-items:center;justify-content:center;gap:12px;padding:10px 44px 10px 14px;font:600 14px system-ui,sans-serif;flex-wrap:wrap;text-align:center}.prg-bar.on{display:flex}body.prg-bar-on .pmc-btn{bottom:78px}' +
    '.prg-bar button.o{background:#f0a032;color:#1a1a1a;border:0;border-radius:6px;padding:8px 14px;font-weight:700;cursor:pointer}.prg-bar .x{position:absolute;right:10px;top:6px;background:none;border:0;color:#fff;font-size:22px;cursor:pointer}' +
    '.prg-ck{position:fixed;left:12px;bottom:12px;max-width:380px;z-index:99997;background:#fff;border:1px solid #c8d3de;border-radius:10px;padding:12px;font:13px system-ui,sans-serif;color:#33404c;box-shadow:0 6px 24px rgba(0,0,0,.18);display:none}.prg-ck.on{display:block}.prg-ck button{margin:8px 8px 0 0;padding:7px 12px;border-radius:6px;border:1px solid #0a4a7c;cursor:pointer;font-weight:600}.prg-ck .y{background:#0a4a7c;color:#fff}.prg-ck .n{background:#fff;color:#0a4a7c}';
  document.head.appendChild(css);

  // ---- tags (only after consent)
  var loaded = false;
  function loadTags() {
    if (loaded) return; loaded = true;
    if (cfg.metaPixelId) {
      !function (f, b, e, v, n, t, s) { if (f.fbq) return; n = f.fbq = function () { n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments); }; if (!f._fbq) f._fbq = n; n.push = n; n.loaded = !0; n.version = '2.0'; n.queue = []; t = b.createElement(e); t.async = !0; t.src = v; s = b.getElementsByTagName(e)[0]; s.parentNode.insertBefore(t, s); }(window, document, 'script', 'https://connect.facebook.net/en_US/fbevents.js');
      window.fbq('init', cfg.metaPixelId); window.fbq('track', 'PageView');
    }
    if (cfg.googleTagId) {
      var s = document.createElement('script'); s.async = true; s.src = 'https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(cfg.googleTagId); document.head.appendChild(s);
      window.dataLayer = window.dataLayer || []; window.gtag = function () { window.dataLayer.push(arguments); };
      window.gtag('js', new Date()); window.gtag('config', cfg.googleTagId);
    }
  }
  function track(ev) { try { if (window.fbq) window.fbq('track', ev); if (window.gtag) window.gtag('event', ev === 'Lead' ? 'generate_lead' : ev); } catch (e) {} }

  function consentBar() {
    if (!(cfg.metaPixelId || cfg.googleTagId)) return;
    var c = get('pr_consent');
    if (c === 'yes') { loadTags(); return; }
    if (c === 'no') return;
    var d = document.createElement('div'); d.className = 'prg-ck on';
    d.innerHTML = 'We use cookies to count visits and to show you relevant Praman information on other sites. <a href="/privacy.html" style="color:#0a4a7c">Privacy</a><br><button class="y">Accept</button><button class="n">No thanks</button>';
    d.querySelector('.y').onclick = function () { set('pr_consent', 'yes'); d.remove(); loadTags(); };
    d.querySelector('.n').onclick = function () { set('pr_consent', 'no'); d.remove(); };
    document.body.appendChild(d);
  }

  // ---- the box
  var bg = null;
  function build() {
    if (bg) return;
    bg = document.createElement('div'); bg.className = 'prg-bg'; bg.setAttribute('role', 'dialog'); bg.setAttribute('aria-modal', 'true');
    bg.innerHTML = '<div class="prg-box"><button class="prg-x" aria-label="Close">&times;</button>' +
      '<h3>Before you go: see Praman in action</h3><p>Fill this short form and our team will call you with a free demo.</p>' +
      '<ul><li>Verify people on a recorded WhatsApp video call</li><li>Instant PAN, driving licence and vehicle checks, with consent</li><li>One evidence report: photos, video, documents and a chain of custody</li><li>Pay as you go. Add money online and start the same day</li></ul>' +
      '<form novalidate><input type="text" id="prg-n" placeholder="Your name" autocomplete="name"><input type="tel" id="prg-p" placeholder="Mobile number" autocomplete="tel"><input type="text" id="prg-c" placeholder="Company (optional)" autocomplete="organization">' +
      '<input type="text" id="prg-w" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px" aria-hidden="true">' +
      '<label class="c"><input type="checkbox" id="prg-k"> I agree that SatyaSakshi LLP may contact me about Praman.</label><button class="go" type="submit">Get my free demo</button></form>' +
      '<div class="prg-m" id="prg-m" aria-live="polite"></div><p style="font-size:12.5px;margin:6px 0 0">Prefer WhatsApp? <a href="' + WA + '" style="color:#0a4a7c;font-weight:600">Message us</a></p></div>';
    document.body.appendChild(bg);
    var shownAt = 0;
    function close() { bg.classList.remove('on'); set('pr_exit_until', String(Date.now() + 3 * 86400e3)); }
    bg.querySelector('.prg-x').onclick = close;
    bg.addEventListener('click', function (e) { if (e.target === bg) close(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });
    bg.querySelector('form').onsubmit = function (e) {
      e.preventDefault();
      var m = bg.querySelector('#prg-m'); m.style.color = '#b23a2c';
      var body = { name: bg.querySelector('#prg-n').value, phone: bg.querySelector('#prg-p').value, company: bg.querySelector('#prg-c').value, website: bg.querySelector('#prg-w').value,
        consent: bg.querySelector('#prg-k').checked, page: P.slice(0, 120), trigger: bg.getAttribute('data-trigger') || 'exit', ms: Date.now() - (Number(bg.getAttribute('data-at')) || Date.now()) };
      fetch('/api/demo/quick', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
        .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
        .then(function (x) {
          if (!x.ok) { m.textContent = x.d.error || 'Could not send. Please try again.'; return; }
          m.style.color = '#1f7a6c'; m.textContent = 'Thank you! Our team will call you soon.'; set('pr_lead_done', '1'); done = true; track('Lead');
          setTimeout(function () { bg.classList.remove('on'); var b = document.querySelector('.prg-bar'); if (b) b.remove(); document.body.classList.remove('prg-bar-on'); }, 2500);
        }).catch(function () { m.textContent = 'Could not reach the server. Please try again.'; });
    };
  }
  function openBox(trigger) {
    if (done) return; build(); bg.setAttribute('data-trigger', trigger); bg.setAttribute('data-at', String(Date.now()));
    bg.classList.add('on'); shown = true; sset('pr_exit_seen', '1'); track('ViewContent');
    var n = bg.querySelector('#prg-n'); if (n) setTimeout(function () { try { n.focus(); } catch (e) {} }, 50);
  }
  function exitOk() { return cfg.exitPopup && !done && !shown && sget('pr_exit_seen') !== '1' && Date.now() > Number(get('pr_exit_until') || 0) && Date.now() - t0 > 8000; }

  function listeners() {
    // desktop: the mouse leaves through the top of the page (towards tabs / address bar / close)
    document.addEventListener('mouseout', function (e) { if (!e.relatedTarget && e.clientY <= 0 && exitOk()) openBox('exit'); });
    // phones: no mouse, so ask once after a while, or when the visitor scrolls quickly back up
    var lastY = window.scrollY, lastT = Date.now();
    window.addEventListener('scroll', function () {
      var y = window.scrollY, now = Date.now();
      if (lastY - y > 500 && now - lastT < 400 && y < 400 && exitOk() && 'ontouchstart' in window) openBox('scrollup');
      lastY = y; lastT = now;
    }, { passive: true });
    if ('ontouchstart' in window) setTimeout(function () { if (exitOk() && !document.hidden) openBox('timer'); }, 45000);
  }

  // ---- benefits strip: a new benefit every few seconds, comes back on the next visit
  function strip() {
    if (!cfg.banner || done || sget('pr_bar_x') === '1') return;
    var lines = ['Verify on a recorded WhatsApp video call', 'Instant PAN, driving licence and vehicle checks', 'One evidence report with photos, video and chain of custody', 'Pay as you go: add money online, start the same day'];
    var b = document.createElement('div'); b.className = 'prg-bar'; var i = 0;
    b.innerHTML = '<span class="t"></span><button class="o">Book a free demo</button><button class="x" aria-label="Hide">&times;</button>';
    var tx = b.querySelector('.t'); tx.textContent = lines[0];
    setInterval(function () { i = (i + 1) % lines.length; tx.textContent = lines[i]; }, 4500);
    b.querySelector('.o').onclick = function () { openBox('banner'); };
    b.querySelector('.x').onclick = function () { b.remove(); document.body.classList.remove('prg-bar-on'); sset('pr_bar_x', '1'); };
    document.body.appendChild(b);
    setTimeout(function () { if (b.parentNode) { b.classList.add('on'); document.body.classList.add('prg-bar-on'); } }, 20000);
  }

  function start() {
    fetch('/api/site-info').then(function (r) { return r.json(); }).then(function (d) {
      var t = (d && d.tracking) || {}; cfg.exitPopup = t.exitPopup !== false; cfg.banner = t.banner !== false; cfg.metaPixelId = t.metaPixelId || ''; cfg.googleTagId = t.googleTagId || '';
    }).catch(function () {}).then(function () { consentBar(); listeners(); strip(); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
