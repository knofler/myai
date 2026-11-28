import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';
import { frameHeaders, securityHeaders } from './src/lib/security-headers';
import { FRAME_ROUTES } from './src/lib/plan-frame';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

/** 301 the alias host to the canonical origin (env-driven; empty when unset). */
function canonicalHostRedirect() {
  const alias = (process.env.MYAI_DASHBOARD_ALIAS_HOST || '').trim();
  const origin = (process.env.MYAI_DASHBOARD_CANONICAL_ORIGIN || '').trim().replace(/\/+$/, '');
  if (!alias || !origin) return [];
  return [{ source: '/:path*', has: [{ type: 'host' as const, value: alias }], destination: `${origin}/:path*`, statusCode: 301 as const }];
}

const nextConfig: NextConfig = {
  output: 'standalone',
  images: { unoptimized: true },
  // Client router cache. Next 15 defaults dynamic pages to 0s — every
  // navigation (even straight back to the page you just left) refetched the
  // whole RSC payload from a Vercel function, which is why the app felt like
  // it reloaded its structure on every tap. 30s means back-and-forth
  // browsing serves instantly from the in-memory router cache; live pages
  // still refetch after 30s (and their auto-refresh components keep data
  // current while mounted).
  experimental: {
    staleTimes: { dynamic: 30, static: 300 },
  },
  // 17-page IA collapsed to 6 destinations (2026-06 redesign) — every old URL
  // keeps working via a redirect into its new home.
  async redirects() {
    return [
      // ONE origin for the installed app (operator, 10 Nov 2026). When one deployment answers on two
      // hosts, an iPhone home-screen app is bound to ONE origin, so landing on the other host shows
      // iOS's out-of-scope browser chrome. Every request to the alias host goes 301 to the canonical
      // origin, path kept. Both hosts come from the build env (MYAI_DASHBOARD_ALIAS_HOST,
      // MYAI_DASHBOARD_CANONICAL_ORIGIN); unset → no redirect. Listed first: it wins.
      ...canonicalHostRedirect(),
      { source: '/schedule', destination: '/work?tab=schedules', permanent: false },
      { source: '/tasks', destination: '/work', permanent: false },
      { source: '/plan', destination: '/work?tab=plans', permanent: false },
      { source: '/orchestration', destination: '/work?tab=orchestration', permanent: false },
      // NOTE: /fleet is now a REAL page (Fleet Morning Console, 2026-06-16) — no longer redirected.
      { source: '/directory', destination: '/apps', permanent: false },
      { source: '/repos', destination: '/apps?tab=health', permanent: false },
      { source: '/routing', destination: '/system', permanent: false },
      { source: '/budgets', destination: '/system?tab=budgets', permanent: false },
      { source: '/costs', destination: '/system?tab=costs', permanent: false },
      { source: '/api-health', destination: '/system?tab=api', permanent: false },
      { source: '/agents', destination: '/registry', permanent: false },
      { source: '/skills', destination: '/registry?tab=skills', permanent: false },
      { source: '/hooks', destination: '/registry?tab=hooks', permanent: false },
      { source: '/rules', destination: '/registry?tab=rules', permanent: false },
      { source: '/patterns', destination: '/registry?tab=patterns', permanent: false },
      { source: '/sona', destination: '/memory', permanent: false },
      { source: '/sessions', destination: '/memory?tab=sessions', permanent: false },
      // Settings redesign (phase 6): Connections is Settings' landing page.
      { source: '/connectors', destination: '/settings', permanent: false },
    ];
  },
  outputFileTracingExcludes: {
    '*': [
      './node_modules/@img/**',
      './node_modules/sharp/**',
      './node_modules/typescript/**',
    ],
  },
  // Heavy static caching (Vercel serves these headers at its edge).
  // /_next/static/* is already immutable-cached by Next automatically; the
  // gap is public/ assets, which Vercel defaults to max-age=0 must-revalidate.
  // Icons and splash screens: 5 minutes then revalidate, and their URLs are
  // versioned (?v=ICON_VERSION). Manifest and sw.js: revalidate always.
  // Long icon caching stranded the old icon on iPhones (10 Nov 2026).
  async headers() {
    return [
      // Audit M-6 (v1 G5): CSP, framing, nosniff, referrer, HSTS on every route.
      { source: '/:path*', headers: securityHeaders() },
      // Plans' sandboxed frames: a later match overrides the same header keys,
      // so these (and only these) get the frame policy (lib/security-headers.ts).
      { source: FRAME_ROUTES, headers: frameHeaders() },
      {
        // Icons: 5 minutes, then revalidate. A day of hard cache + a week of stale-while-revalidate
        // kept the old icon on iPhones after the vermilion release (hotfix, 10 Nov 2026).
        // The URLs are also versioned (?v=ICON_VERSION, lib/pwa.ts).
        source: '/:file(favicon.svg|icon.svg|icon-32.png|icon-192.png|icon-512.png|icon-maskable-512.png|icon-maskable.svg|apple-touch-icon.png|apple-touch-icon.svg|apple-touch-icon-precomposed.png|apple-touch-icon-180x180.png)',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=300, must-revalidate' },
        ],
      },
      {
        source: '/pwa/:file*',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=300, must-revalidate' },
        ],
      },
      {
        source: '/manifest.webmanifest',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=0, must-revalidate' },
        ],
      },
      {
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=0, must-revalidate' },
        ],
      },
    ];
  },
};

export default withNextIntl(nextConfig);
