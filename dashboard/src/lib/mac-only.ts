// Copy for Mac-only features on the hosted dashboard — pure, client-safe.
// The hosted app (Vercel) reads Atlas directly but never reaches a Mac's
// gateway (by design: the gateway is not exposed to the internet). A feature
// only the gateway can serve isn't broken there; it lives on the Mac. Say
// that, instead of "gateway unreachable", which reads like an outage.
// API routes use lib/hosted.ts's macOnlyResponse.

/** Short form for a meta line or a table cell. */
export const MAC_ONLY_SHORT = 'available on your Mac’s dashboard';

/** One sentence for a notice: "<what> is available on your Mac’s dashboard. …". */
export function macOnlyMessage(what: string): string {
  return `${what} is available on your Mac’s dashboard. This app can’t reach your Mac’s gateway.`;
}
