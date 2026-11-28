// pwa.js: service-worker registration, update toast and install hints
// (templates/pwa, ai_management). Load it once per page:
//   <script src="/pwa/pwa.js" defer></script>
// Theme it with CSS variables on :root (fallbacks are BGB dark):
//   --pwa-bg  --pwa-fg  --pwa-acc  --pwa-acc-fg
(() => {
  if (typeof window === 'undefined') return;
  const KEY = 'pwa.hint.dismissed';
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode: hint shows again, harmless */ } },
  };
  // Run now if the page already loaded (e.g. Next's afterInteractive scripts arrive
  // after the load event), otherwise on load. Waiting for a 'load' that already
  // fired would mean the service worker never registers.
  const onLoad = (fn) => (document.readyState === 'complete' ? fn() : window.addEventListener('load', fn, { once: true }));
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

  function bar(html, buttons) {
    const el = document.createElement('div');
    el.setAttribute('role', 'status');
    el.style.cssText = [
      'position:fixed', 'left:12px', 'right:12px', 'z-index:2147483000',
      'bottom:calc(12px + env(safe-area-inset-bottom))',
      'display:flex', 'align-items:center', 'gap:12px', 'padding:10px 10px 10px 16px',
      'border-radius:16px', 'box-shadow:0 10px 30px rgba(0,0,0,.45)',
      'background:var(--pwa-bg,#1a1918)', 'color:var(--pwa-fg,#eeece8)',
      'font:15px/1.35 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif', 'max-width:520px', 'margin:0 auto',
    ].join(';');
    const text = document.createElement('div');
    text.style.flex = '1';
    text.innerHTML = html;
    el.appendChild(text);
    for (const [label, primary, onClick] of buttons) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.style.cssText = `min-height:44px;min-width:44px;padding:0 14px;border-radius:12px;border:0;font:600 15px/1 inherit;cursor:pointer;${
        primary ? 'background:var(--pwa-acc,#f0a868);color:var(--pwa-acc-fg,#1a1208)' : 'background:transparent;color:inherit'}`;
      b.addEventListener('click', () => onClick(el));
      el.appendChild(b);
    }
    document.body.appendChild(el);
    return el;
  }

  // ── Service worker + "Update available" ──────────────────────────────────
  if ('serviceWorker' in navigator) {
    // Reload ONLY after the user tapped "Reload". On a first install the new worker
    // calls clients.claim(), which also fires controllerchange; reloading then would
    // throw away whatever the visitor was doing on their first visit.
    let wantReload = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!wantReload) return;
      wantReload = false;
      location.reload();
    });
    const offer = (worker) => {
      if (!worker || !navigator.serviceWorker.controller) return; // first install: nothing to update
      bar('Update available.', [['Reload', true, (el) => { el.remove(); wantReload = true; worker.postMessage('SKIP_WAITING'); }]]);
    };
    onLoad(() => {
      navigator.serviceWorker.register('/sw.js').then((reg) => {
        offer(reg.waiting);
        reg.addEventListener('updatefound', () => {
          const nw = reg.installing;
          if (nw) nw.addEventListener('statechange', () => { if (nw.state === 'installed') offer(nw); });
        });
        // Installed apps stay open for days: look for a new version when they come back.
        document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
      }).catch(() => { /* no SW (private mode, old browser): the site still works */ });
    });
  }

  if (standalone || store.get(KEY)) return;
  const dismiss = (el) => { el.remove(); store.set(KEY, '1'); };

  // ── Android / desktop Chrome: real install prompt ────────────────────────
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    bar('Install this app on your device.', [
      ['Install', true, (el) => { el.remove(); e.prompt(); e.userChoice.finally(() => store.set(KEY, '1')); }],
      ['✕', false, dismiss],
    ]);
  });

  // ── iPhone Safari: one-time "Add to Home Screen" hint ────────────────────
  const ua = navigator.userAgent;
  const iosSafari = /iP(hone|od|ad)/.test(ua) && /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(ua);
  if (iosSafari) {
    onLoad(() => setTimeout(() => {
      bar('Install: tap <b>Share</b> <span aria-hidden="true">⎋</span> then <b>Add to Home Screen</b>.', [['Got it', true, dismiss]]);
    }, 1500));
  }
})();
