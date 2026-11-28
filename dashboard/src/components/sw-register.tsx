'use client';

import Script from 'next/script';

// Loads the fleet PWA client (public/pwa/pwa.js, from ai_management templates/pwa):
// registers /sw.js, shows "Update available · Reload" when a new version is
// deployed, the one-time iPhone "Add to Home Screen" hint and the Chrome
// install prompt. One script, so every BGB app behaves the same.
export function ServiceWorkerRegister() {
  return <Script src="/pwa/pwa.js" strategy="afterInteractive" />;
}
