// /api/notifications/preferences — the tenant's notification preferences.
//
// GET returns the merged preferences (+ pushConfigured flag and the current
// push-subscription count); PUT applies a sanitized patch. Locally this proxies
// to the gateway (runtime/src/notifications/preferences.ts owns validation and
// persistence). On the hosted app — no gateway — it reads and writes the same
// Atlas document with the same rules (lib/notifications-atlas.ts); the gateway
// picks a change up within its 30-second cache.
//
// REALTIME_NOTIFICATIONS plan, Phase 7; hosted 2026-10-28.
import { NextResponse } from 'next/server';
import { GATEWAY_HTTP_URL, gatewayHeaders } from '@/lib/gateway';
import { getActiveTenant } from '@/lib/tenant';
import { readPrefsAtlas, sanitizePrefsPatch, writePrefsAtlas } from '@/lib/notifications-atlas';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PREFS_URL = `${GATEWAY_HTTP_URL}/api/notifications/preferences`;

const unavailable = () => NextResponse.json({ ok: false, error: 'Notification preferences are unavailable right now.', code: 'SERVICE_UNAVAILABLE' }, { status: 503 });

export async function GET() {
  try {
    const res = await fetch(PREFS_URL, { headers: gatewayHeaders(), cache: 'no-store', signal: AbortSignal.timeout(8000) });
    return NextResponse.json(await res.json(), { status: res.status });
  } catch {
    try {
      return NextResponse.json(await readPrefsAtlas(await getActiveTenant()));
    } catch (err) {
      console.error('[api/notifications/preferences] GET (Atlas) failed:', err instanceof Error ? err.message : err);
      return unavailable();
    }
  }
}

export async function PUT(req: Request) {
  let patch: unknown;
  try {
    patch = await req.json();
  } catch {
    return NextResponse.json({ error: 'preferences body must be JSON', code: 'BAD_REQUEST' }, { status: 400 });
  }
  try {
    const res = await fetch(PREFS_URL, { method: 'PUT', headers: gatewayHeaders(), body: JSON.stringify(patch), cache: 'no-store', signal: AbortSignal.timeout(8000) });
    return NextResponse.json(await res.json(), { status: res.status });
  } catch {
    let clean;
    try {
      clean = sanitizePrefsPatch(patch);
    } catch (err) {
      return NextResponse.json({ error: (err as Error).message, code: 'BAD_REQUEST' }, { status: 400 });
    }
    try {
      return NextResponse.json(await writePrefsAtlas(await getActiveTenant(), clean));
    } catch (err) {
      console.error('[api/notifications/preferences] PUT (Atlas) failed:', err instanceof Error ? err.message : err);
      return unavailable();
    }
  }
}
