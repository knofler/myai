// PWA wiring (ai_management templates/pwa): iPhone splash screens + the paths the
// install flow fetches without cookies. Splash PNGs: templates/pwa/render-icons.mjs
// (SPLASH_ONLY=1, source = apple-touch-icon.svg rendered by Quick Look for SF Rounded).

/**
 * Cache-buster for every icon, splash and manifest URL. iOS Safari and the home screen keep an
 * icon they have fetched (the old blue terminal icon stayed on phones after the vermilion release),
 * so a new URL is the only reliable way to make them fetch the new art. BUMP THIS WHENEVER THE
 * ICON ART CHANGES. public/manifest.webmanifest repeats it by hand (it is a static file);
 * pwa.test.ts keeps the two in step.
 */
export const ICON_VERSION = '6';
export const v = (path: string) => `${path}?v=${ICON_VERSION}`;

/**
 * Home-screen icons at FILENAMES that carry the version. iOS keeps a saved touch icon per host,
 * and on myai.bluegreyboxes.com it kept the old terminal icon even with ?v= on the URL. A path it
 * has never seen has no saved entry. When the art changes: bump ICON_VERSION, add the new
 * public/pwa/myai-*-v<N>.png files (copies of the root icons) and update the manifest.
 * pwa.test.ts checks that the files exist and match the root icons.
 */
export const PWA_ICONS = {
  touch: `/pwa/myai-touch-180-v${ICON_VERSION}.png`,
  icon192: `/pwa/myai-icon-192-v${ICON_VERSION}.png`,
  icon512: `/pwa/myai-icon-512-v${ICON_VERSION}.png`,
  maskable512: `/pwa/myai-icon-maskable-512-v${ICON_VERSION}.png`,
} as const;

/** iPhone startup images, portrait: [css width, css height, device pixel ratio]. */
export const SPLASH: ReadonlyArray<readonly [number, number, number]> = [
  [440, 956, 3],
  [402, 874, 3],
  [430, 932, 3],
  [393, 852, 3],
  [428, 926, 3],
  [390, 844, 3],
  [375, 812, 3],
  [414, 896, 2],
  [375, 667, 2],
];

export const startupImages = SPLASH.map(([w, h, dpr]) => ({
  url: v(`/pwa/splash-${w * dpr}x${h * dpr}.png`),
  media: `(device-width: ${w}px) and (device-height: ${h}px) and (-webkit-device-pixel-ratio: ${dpr}) and (orientation: portrait)`,
}));
