import type { Metadata, Viewport } from 'next';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale, getMessages } from 'next-intl/server';
import { AppShell } from '@/components/app-shell';
import { CookieConsent } from '@/components/cookie-consent';
import { DemoBanner } from '@/components/demo-banner';
import { DemoGuide } from '@/components/demo-guide';
import { IdleTimeoutGuard } from '@/components/idle-timeout-guard';
import { ImpersonationBanner } from '@/components/impersonation-banner';
import { ServiceWorkerRegister } from '@/components/sw-register';
import { TenantProvider } from '@/lib/tenant-context';
import { TenantCookieSync } from '@/components/tenant-cookie-sync';
import { ThemeProvider } from '@/lib/theme-context';
import { BRAND_THEME_COLOR } from '@/lib/theme';
import { PWA_ICONS, startupImages, v } from '@/lib/pwa';
import './globals.css';

// Applies the resolved theme class before first paint so there's no
// dark<->light flash between server render and hydration. Runs inline
// (not a module) precisely so it executes synchronously in <head>, before
// the browser paints <body>. Kept in lockstep with the storage key format
// in lib/theme.ts (`myai.theme.v1.<tenantId|default>`) and the resolution
// rule in lib/theme.ts#resolveTheme — duplicated here in plain JS because
// this needs to run before any React/module code loads.
const THEME_BOOT_SCRIPT = `
(function () {
  try {
    var cur = localStorage.getItem('myai.tenant.current.v1');
    var key = 'myai.theme.v1.' + (cur || 'default');
    var pref = localStorage.getItem(key) || 'system';
    var dark = pref === 'system'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : pref === 'dark';
    if (!dark) document.documentElement.classList.add('light');
  } catch (e) {}
})();
`;

// Absolute base for relative URLs in per-page metadata (e.g. the /welcome OG
// image). NEXT_PUBLIC_SITE_URL overrides for a custom hosted domain; myai.dev
// is the canonical domain already used by the SVG proof/share cards (see
// lib/proof-card.ts / lib/welcome-card.ts).
const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || 'https://myai.bluegreyboxes.com').replace(/\/$/, '');
const SITE_TITLE = 'myAI — Mission Control for AI Agents';
const SITE_DESCRIPTION =
  'Multi-agent mission control where Claude, Codex and Gemini share one memory in git, with live telemetry, task queues and overnight runners.';

const softwareJsonLd = {
  '@context': 'https://schema.org',
  '@type': 'SoftwareApplication',
  name: 'myAI',
  url: SITE_URL,
  applicationCategory: 'DeveloperApplication',
  operatingSystem: 'Web, macOS, Linux',
  description: SITE_DESCRIPTION,
  image: `${SITE_URL}/opengraph-image`,
  publisher: {
    '@type': 'Organization',
    name: 'Blue Grey Boxes',
    url: 'https://bluegreyboxes.com',
  },
};

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: SITE_TITLE,
    template: '%s · myAI',
  },
  description: SITE_DESCRIPTION,
  applicationName: 'myAI',
  alternates: { canonical: '/' },
  openGraph: {
    type: 'website',
    locale: 'en_AU',
    url: '/',
    siteName: 'myAI',
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    images: [{ url: '/opengraph-image', width: 1200, height: 630, alt: SITE_TITLE }],
  },
  twitter: {
    card: 'summary_large_image',
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    images: ['/opengraph-image'],
  },
  robots: { index: true, follow: true },
  manifest: v('/manifest.webmanifest'),
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'myAI',
    startupImage: startupImages,
  },
  icons: {
    // ORDER MATTERS. favicon.svg is the REDUCED cut (vermilion tile, single
    // white "m") and is declared first so the browser tab gets it: at 16-32px
    // the full "myAI" wordmark collapses. icon.svg is the master (vermilion
    // tile + SF Rounded "myAI") — it feeds the 192/512 PNGs; apple-touch-icon
    // and icon-maskable are full-bleed cuts of the same design.
    icon: [
      { url: v('/favicon.svg'), type: 'image/svg+xml' },
      { url: v('/icon-32.png'), sizes: '32x32', type: 'image/png' },
      { url: PWA_ICONS.icon192, sizes: '192x192', type: 'image/png' },
      { url: PWA_ICONS.icon512, sizes: '512x512', type: 'image/png' },
    ],
    // Every icon URL carries ?v=ICON_VERSION (lib/pwa.ts) so phones fetch new art after a change.
    // Home-screen icon at a versioned FILENAME (lib/pwa.ts PWA_ICONS): iOS keeps a saved icon per host.
    apple: [{ url: PWA_ICONS.touch, sizes: '180x180' }],
    // Older iOS looks for the precomposed name. /apple-touch-icon.png and
    // /apple-touch-icon-180x180.png also sit at the root for clients that probe without a <link>.
    other: [{ rel: 'apple-touch-icon-precomposed', url: PWA_ICONS.touch, sizes: '180x180' }],
  },
  // Next 16 renders appleWebApp.capable as `mobile-web-app-capable` only; iOS still reads the
  // apple- name to open a home-screen app standalone even when the manifest is unreachable.
  other: { 'apple-mobile-web-app-capable': 'yes' },
};

export const viewport: Viewport = {
  themeColor: BRAND_THEME_COLOR,
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const locale = await getLocale();
  const messages = await getMessages();

  return (
    <html lang={locale}>
      <head>
        {/* eslint-disable-next-line react/no-danger */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
        {/* eslint-disable-next-line react/no-danger */}
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(softwareJsonLd).replace(/</g, '\\u003c') }}
        />
      </head>
      <body className="min-h-screen flex">
        <NextIntlClientProvider locale={locale} messages={messages}>
          <TenantProvider>
            <ThemeProvider>
              <TenantCookieSync />
              <ServiceWorkerRegister />
              <IdleTimeoutGuard />
              <AppShell>{children}</AppShell>
              <DemoBanner />
              <DemoGuide />
              <ImpersonationBanner />
              <CookieConsent />
            </ThemeProvider>
          </TenantProvider>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
