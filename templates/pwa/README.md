# templates/pwa: one PWA kit for every BGB app

All nine BGB apps use this kit, so they install and behave the same (FLEET_PWA_2026-11-10). Copy the files, fill in the `__PLACEHOLDERS__`, generate the icons, and run the check.

## Files

| File | Goes to | What it is |
|---|---|---|
| `icon-source.svg` | `public/pwa/icon-source.svg` (per app) | The ONE file holding the app's icon art, as a full-bleed 180×180 square. To change the icon, swap this file and re-run the generator. |
| `render-icons.mjs` | run from here | Renders every icon and iPhone splash screen from `icon-source.svg` (Docker Playwright, see below). |
| `manifest.webmanifest` | `public/manifest.webmanifest` | Manifest template: name, id, scope, standalone, colours, icons and shortcuts. |
| `head.html` | the app's `<head>` | iOS and theme meta tags, plus the splash `<link>` tags the generator prints. |
| `sw.js` | `public/sw.js` | Service worker: versioned shell precache, network-only pages (never stored) with an offline fallback, never caches API/auth, and an update handshake. |
| `pwa.js` | `public/pwa/pwa.js` | Client: registers the SW, shows "Update available · Reload", the one-time iPhone "Add to Home Screen" hint, and the Chrome install button. |
| `offline.html` | `public/offline.html` | "You're offline" page. Self-contained, styled from CSS variables. |
| `check.sh` | run from here | Curl table: every public PWA file returns 200 with the right content type and no login redirect. |
| `proof.mjs` | run from here | The Proof step. Chromium checks that the service worker activates, runs Chrome's own installability check, and checks the offline page with the network cut. WebKit iPhone 15 screenshots at 390 check for no horizontal scroll. |
| `extract-icon.py` | run from here | Turns a `<symbol>` from an icon mockup page into `icon-source.svg` (`python3 -I extract-icon.py page.html icon-bgb-a`). |

## Steps for an app

1. Copy `icon-source.svg` (or the app's art) to `public/pwa/icon-source.svg`.
2. Generate the icons and splash screens. Use the Playwright image so fonts and rendering match on every Mac and in CI; there is no host npm.

   ```bash
   docker run --rm -v "$PWD/public":/out -v "$AI/templates/pwa":/kit -w /tmp \
     mcr.microsoft.com/playwright:v1.64.1-noble bash -c \
     'npm i -s playwright@1.64.1 >/dev/null 2>&1 && node /kit/render-icons.mjs /out/pwa/icon-source.svg /out "#0b0b0a"'
   ```

   This writes `apple-touch-icon.png` (180, opaque), `icon-32.png`, `icon-192.png`, `icon-512.png`, `icon-maskable-512.png` (art at 80% inside the safe circle), `favicon.svg` and `pwa/splash-*.png`. It then prints the splash `<link>` tags to paste into `head.html`.
3. Copy `manifest.webmanifest`, `sw.js`, `pwa.js` and `offline.html`, and replace every `__PLACEHOLDER__`.
4. Add the `head.html` tags. In Next.js, use `metadata`/`viewport` for the standard ones and render the splash links in `layout.tsx`.
5. Make these paths public in the auth middleware (or keep them outside its matcher): `/manifest.webmanifest`, `/sw.js`, `/offline.html`, `/pwa/*`, `/apple-touch-icon.png`, `/icon-*.png`, `/favicon.svg`.
6. Check with `bash check.sh https://<app-host>`. Every row must be 🟩.

## Gotchas (found while rolling out to BGB, myAI, Job Hunter, Property and Cairn)

- **Another worker already there** (next-pwa/Workbox): remove the plugin (it overwrites `public/sw.js` at build time and caches pages), un-ignore `public/sw.js`, and set `CLEAN_ALL = true` in `sw.js` so the first update takes over and deletes the old caches.
- **Script loaded late** (`next/script` with `afterInteractive`): `pwa.js` handles it. It registers immediately if `load` has already fired.
- **`cleanUrls` sites** (Vercel static): `/offline.html` redirects with a 308, and a redirected response can't serve a navigation. Set `OFFLINE = '/offline'` in `sw.js`, and run `OFFLINE_PATH=/offline` for `check.sh` and `proof.mjs`.
- **Hand-made icons** (e.g. the myAI wordmark in SF Rounded, which Linux Chromium lacks): render them with macOS Quick Look (`qlmanage -t -s 512`), then run `SPLASH_ONLY=1 node render-icons.mjs icon-512-fullbleed.png public` for the splash screens only.
- **Proof needs a secure context:** run `proof.mjs` with `--network container:<app>` against `http://localhost:3000` so the service worker can register.

## Rules

- **No blue:** `theme_color` and `background_color` are the app's dark background (BGB dark `#0b0b0a`), and no hex anywhere has B > R.
- **Safe areas:** use `viewport-fit=cover` with `padding: env(safe-area-inset-*)` on the app shell, so the notch and home bar never cover the UI.
- **Inputs:** font-size ≥ 16px, so iOS doesn't zoom. Tap targets ≥ 44px.
- **No white flash:** set `background` on `<html>` in CSS that loads with the page.
- **The SW never caches** `/api/*`, auth routes, or non-GET requests. Pages are network-only and never stored (they can hold private data); only the shell and static assets are cached.
- **Bump `VERSION` in `sw.js`** on every release. `pwa.js` then shows "Update available · Reload", so no one is stuck on a stale app.
