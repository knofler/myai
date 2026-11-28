// __APP_NAME__ service worker (templates/pwa/sw.js, ai_management).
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
const VERSION = '__VERSION__'; // e.g. 2026-11-10.1
const PREFIX = '__APP_ID__-';
const CACHE = `${PREFIX}${VERSION}`;
const OFFLINE = '/offline.html';
// true when this worker replaces a different one (e.g. a Workbox/next-pwa worker):
// activate() then removes EVERY other cache on the origin, not just older PREFIX ones,
// so pages the old worker stored don't linger on the phone.
const CLEAN_ALL = false;
const STATIC = [
  OFFLINE,
  '/manifest.webmanifest',
  '/favicon.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/apple-touch-icon.png',
  // __EXTRA_SHELL__ (static, public, secret-free URLs only)
];
// Never served from or written to the cache.
const BYPASS = [/^\/api\//, /^\/auth\//, /^\/login/, /^\/logout/, /^\/operator-login/, /^\/_next\/data\//, /\/sw\.js$/];
// Cache-first: content-hashed or versioned static files.
const STATIC_RE = /^\/(_next\/static\/|pwa\/|assets\/|fonts\/)|\.(?:css|js|woff2?|png|svg|webp|jpg|jpeg|ico)$/;

self.addEventListener('install', (event) => {
  // No skipWaiting here: the page asks for it when the user taps "Reload".
  // Exception: replacing a foreign worker (CLEAN_ALL) takes over at once, so the
  // old worker's cached pages stop being served on the very next launch.
  if (CLEAN_ALL) self.skipWaiting();
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(STATIC)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && (CLEAN_ALL || k.startsWith(PREFIX))).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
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
