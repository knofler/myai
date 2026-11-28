// myAI service worker (templates/pwa/sw.js, ai_management).
//
// Bump VERSION on every release: pwa.js then sees a waiting worker and shows
// "Update available · Reload", so nobody is stuck on a stale app.
//
// Caching rules:
//   • the app shell (STATIC list below) is precached
//   • hashed/static assets: cache-first, refreshed in the background
//   • pages (navigations): NETWORK ONLY, with /offline.html when there is no network.
//     Pages may carry private data, so they are never stored.
//   • /api/*, auth routes, non-GET and cross-origin requests: never touched
const VERSION = '2026-11-10.3'; // e.g. 2026-11-10.1
const PREFIX = 'myai-';
const CACHE = `${PREFIX}${VERSION}`;
const OFFLINE = '/offline.html';
const STATIC = [
  OFFLINE,
  '/manifest.webmanifest',
  '/favicon.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/apple-touch-icon.png',
  '/icon.svg',
  '/pwa/pwa.js',
];
// Never served from or written to the cache.
const BYPASS = [/^\/api\//, /^\/auth\//, /^\/login/, /^\/logout/, /^\/operator-login/, /^\/_next\/data\//, /\/sw\.js$/];
// Cache-first: content-hashed or versioned static files.
const STATIC_RE = /^\/(_next\/static\/|pwa\/|assets\/|fonts\/)|\.(?:css|js|woff2?|png|svg|webp|jpg|jpeg|ico)$/;

self.addEventListener('install', (event) => {
  // No skipWaiting here: the page asks for it when the user taps "Reload".
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(STATIC)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// ── Web push (REALTIME_NOTIFICATIONS Phase 6) ──────────────────────────────
// The gateway pushes a JSON payload {title, body, level, type, url} when the
// user has no dashboard tab open. Clicking the notification focuses (or opens)
// the app at the payload's url — /notifications by default.

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }
  const title = data.title || 'myAI';
  event.waitUntil(
    self.registration.showNotification(title, {
      body: data.body || '',
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      tag: data.type || 'myai-notification',
      data: { url: data.url || '/notifications' },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  // Same origin only: a push carrying an absolute URL for another host would take the installed
  // app out of scope (iOS shows browser chrome), so only its path is used.
  const raw = (event.notification.data && event.notification.data.url) || '/notifications';
  let url = '/notifications';
  try { const u = new URL(raw, self.location.origin); url = u.pathname + u.search + u.hash; } catch (e) { /* keep default */ }
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
      for (const win of wins) {
        if ('focus' in win) {
          win.navigate(url).catch(() => undefined);
          return win.focus();
        }
      }
      return clients.openWindow(url);
    })
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

function cacheable(res) {
  if (!res || !res.ok || res.type !== 'basic') return false;
  const cc = res.headers.get('cache-control') || '';
  return !/no-store|private/i.test(cc);
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (BYPASS.some((re) => re.test(url.pathname))) return;

  if (req.mode === 'navigate') {
    event.respondWith(fetch(req).catch(() => caches.match(OFFLINE)));
    return;
  }

  if (STATIC_RE.test(url.pathname)) {
    event.respondWith(
      caches.open(CACHE).then(async (cache) => {
        const hit = await cache.match(req);
        const refresh = fetch(req)
          .then((res) => { if (cacheable(res)) cache.put(req, res.clone()); return res; })
          .catch(() => hit);
        return hit || refresh;
      }),
    );
  }
});
