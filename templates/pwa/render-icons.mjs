// render-icons.mjs: every PWA icon + iPhone splash screen from ONE icon-source.svg.
//
// Usage (inside mcr.microsoft.com/playwright:v1.64.1-noble, see README):
//   node render-icons.mjs <icon-source.svg> <public-dir> [background] [maskable-bleed]
//     background      splash + favicon-tab background (default #0b0b0a, BGB dark)
//     maskable-bleed  colour around the art on the maskable icon (default: background).
//                     Pass the icon tile's own mid colour so Android's crop looks seamless.
//   SPLASH_ONLY=1   only write the splash screens (keep hand-made icons, e.g. myAI's
//                   SF Rounded wordmark). The source may then be a full-bleed PNG.
//
// Writes into <public-dir>: apple-touch-icon.png (180, opaque), icon-32.png,
// icon-192.png, icon-512.png, icon-maskable-512.png, favicon.svg,
// pwa/splash-<w>x<h>.png. Prints the splash <link> tags for head.html.
import { chromium } from 'playwright';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const [src, out, bg = '#0b0b0a', bleed] = process.argv.slice(2);
if (!src || !out) {
  console.error('usage: node render-icons.mjs <icon-source.svg> <public-dir> [background] [maskable-bleed]');
  process.exit(2);
}
const isPng = src.toLowerCase().endsWith('.png');
const raw = readFileSync(src);
const svg = isPng ? '' : raw.toString('utf8');
const uri = `data:image/${isPng ? 'png' : 'svg+xml'};base64,${raw.toString('base64')}`;
const splashOnly = process.env.SPLASH_ONLY === '1';
if (isPng && !splashOnly) { console.error('a PNG source needs SPLASH_ONLY=1'); process.exit(2); }
mkdirSync(join(out, 'pwa'), { recursive: true });

// Current iPhones, portrait: CSS width x height @ DPR (startup images must match exactly).
const SPLASH = [
  [440, 956, 3], // 16 Pro Max
  [402, 874, 3], // 16 Pro
  [430, 932, 3], // 16 Plus, 15 Plus/Pro Max, 14 Pro Max
  [393, 852, 3], // 16, 15, 15 Pro, 14 Pro
  [428, 926, 3], // 14 Plus, 13/12 Pro Max
  [390, 844, 3], // 14, 13, 13 Pro, 12, 12 Pro
  [375, 812, 3], // 13 mini, 12 mini, 11 Pro, X/XS
  [414, 896, 2], // 11, XR
  [375, 667, 2], // SE 2nd/3rd gen
];

const browser = await chromium.launch();
async function shot(w, h, body, file, dpr = 1) {
  const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: dpr });
  await page.setContent(`<!doctype html><html><body style="margin:0;width:${w}px;height:${h}px;overflow:hidden">${body}</body></html>`);
  await page.waitForFunction(() => [...document.images].every((i) => i.complete));
  await page.screenshot({ path: join(out, file), omitBackground: false, clip: { x: 0, y: 0, width: w, height: h } });
  await page.close();
}
const img = (size, extra = '') => `<img src="${uri}" width="${size}" height="${size}" style="display:block;${extra}">`;

if (!splashOnly) {
// Full-bleed squares. The source is full-bleed art, so these are opaque.
await shot(180, 180, `<div style="background:${bg}">${img(180)}</div>`, 'apple-touch-icon.png');
for (const s of [32, 192, 512]) await shot(s, s, `<div style="background:${bg}">${img(s)}</div>`, `icon-${s}.png`);

// Maskable: Android crops to a circle of radius 40%, so the art goes to 80% and
// sits on a flat bleed the OS may cut freely.
const m = 512, a = Math.round(m * 0.8);
await shot(m, m, `<div style="width:${m}px;height:${m}px;background:${bleed || bg};display:grid;place-items:center">${img(a)}</div>`, 'icon-maskable-512.png');

// favicon.svg: the source itself (browsers render vector tabs crisply).
writeFileSync(join(out, 'favicon.svg'), svg);
}

// Splash screens: the icon centred on the app's dark background.
const links = [];
for (const [w, h, dpr] of SPLASH) {
  const file = `pwa/splash-${w * dpr}x${h * dpr}.png`;
  await shot(w, h, `<div style="width:${w}px;height:${h}px;background:${bg};display:grid;place-items:center">${img(120, 'border-radius:27px')}</div>`, file, dpr);
  links.push(`<link rel="apple-touch-startup-image" href="/${file}" media="(device-width: ${w}px) and (device-height: ${h}px) and (-webkit-device-pixel-ratio: ${dpr}) and (orientation: portrait)">`);
}
await browser.close();
console.log(links.join('\n'));
