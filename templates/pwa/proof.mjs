// proof.mjs <base-url> <out-dir> [second-path]: the checklist's "Proof" step.
// Run in mcr.microsoft.com/playwright:v1.64.1-noble (see README).
//  1. Chromium: service worker registers + controls the page, Chrome's own
//     installability check (CDP Page.getInstallabilityErrors) returns no errors,
//     and with the network cut a fresh navigation shows the offline page.
//  2. WebKit, iPhone 15 at 390: home, a second page and the offline page,
//     screenshotted, with the horizontal-overflow check.
// Prints one 🟩/🟥 line per check; exit 1 on any 🟥.
import { chromium, webkit, devices } from 'playwright';
import { mkdirSync } from 'node:fs';

const [base, out, second = '/'] = process.argv.slice(2);
if (!base || !out) { console.error('usage: node proof.mjs <base-url> <out-dir> [second-path]'); process.exit(2); }
mkdirSync(out, { recursive: true });
const origin = new URL(base).origin;
let failed = 0;
const say = (ok, what, detail = '') => { if (!ok) failed = 1; console.log(`${ok ? '🟩' : '🟥'} ${what}${detail ? `  ${detail}` : ''}`); };

// ── Chromium: SW, installability, offline ───────────────────────────────────
const cr = await chromium.launch({ args: [`--unsafely-treat-insecure-origin-as-secure=${origin}`] });
const ctx = await cr.newContext();
const page = await ctx.newPage();
await page.goto(base, { waitUntil: 'load' });
const sw = await page.evaluate(async () => {
  if (!('serviceWorker' in navigator)) return 'unsupported';
  const reg = await Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(() => r(null), 15000))]);
  if (!reg || !reg.active) return 'not registered';
  const w = reg.active;
  if (w.state !== 'activated') await new Promise((r) => { w.addEventListener('statechange', () => w.state === 'activated' && r()); setTimeout(r, 10000); });
  return w.state;
});
say(sw === 'activated', 'service worker active', sw);
const cdp = await ctx.newCDPSession(page);
const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
say(installabilityErrors.length === 0, 'Chrome installability', installabilityErrors.map((e) => e.errorId).join(', ') || 'installable');
await page.reload({ waitUntil: 'load' }); // let the SW take control
await ctx.setOffline(true);
const off = await ctx.newPage();
await off.goto(`${origin}/__offline_probe_${Date.now()}`).catch(() => {});
const offText = await off.textContent('body').catch(() => '');
say(/offline/i.test(offText || ''), 'offline page served with no network');
await ctx.setOffline(false);
await cr.close();

// ── WebKit iPhone 15: screenshots + no horizontal scroll ────────────────────
const wk = await webkit.launch();
const phone = await wk.newContext({ ...devices['iPhone 15'] });
const offlinePath = process.env.OFFLINE_PATH || '/offline.html'; // /offline on cleanUrls sites
for (const [name, path] of [['home', '/'], ['second', second], ['offline', offlinePath]]) {
  const p = await phone.newPage();
  await p.goto(`${origin}${path}`, { waitUntil: 'networkidle' }).catch(() => {});
  const over = await p.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  await p.screenshot({ path: `${out}/iphone15-${name}.png` });
  say(!over, `iPhone 15 ${name} (${path})`, over ? 'horizontal scroll' : 'no horizontal scroll');
  await p.close();
}
await wk.close();
process.exit(failed);
