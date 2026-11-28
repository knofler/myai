// /api/notifications/push — web-push subscription bridge to the gateway.
//
//   GET    → the VAPID public key ({ key }), 404 when push isn't configured
//   POST   → register this browser's PushManager subscription
//   DELETE → deregister by endpoint
//
// Locally the dashboard server proxies these to the gateway (the browser can't
// reach its container). On the hosted app — no gateway — the same three work
// against Atlas (lib/notifications-atlas.ts): the public key from the Vercel
// env, the subscription stored where the gateway on the Mac reads it to push.
//
// REALTIME_NOTIFICATIONS plan, Phase 6; hosted 2026-10-28.
import { NextResponse } from 'next/server';
import { GATEWAY_HTTP_URL, gatewayHeaders } from '@/lib/gateway';
import { getActiveTenant } from '@/lib/tenant';
import {
  isValidSubscription,
  removePushSubscriptionAtlas,
  savePushSubscriptionAtlas,
  vapidPublicKey,
} from '@/lib/notifications-atlas';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The gateway's answer, or null when it can't be reached (→ the Atlas path). */
async function proxy(path: string, init: RequestInit): Promise<NextResponse | null> {
  try {
    const res = await fetch(`${GATEWAY_HTTP_URL}${path}`, {
      ...init,
      headers: gatewayHeaders(),
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
    const body = await res.json();
    return NextResponse.json(body, { status: res.status });
  } catch {
    return null;
  }
}

async function hosted(work: () => Promise<NextResponse>): Promise<NextResponse> {
  try {
    return await work();
  } catch (err) {
    console.error('[api/notifications/push] Atlas path failed:', err instanceof Error ? err.message : err);
    return NextResponse.json({ ok: false, error: 'Push notifications are unavailable right now.', code: 'SERVICE_UNAVAILABLE' }, { status: 503 });
  }
}

export async function GET() {
  const viaGateway = await proxy('/api/notifications/vapid-public-key', { method: 'GET' });
  if (viaGateway) return viaGateway;
  const key = vapidPublicKey();
  if (!key) return NextResponse.json({ error: 'web push not configured — set VAPID_PUBLIC_KEY', code: 'PUSH_NOT_CONFIGURED' }, { status: 404 });
  return NextResponse.json({ key });
}

export async function POST(req: Request) {
  const body = await req.text();
  const viaGateway = await proxy('/api/notifications/push-subscriptions', { method: 'POST', body });
  if (viaGateway) return viaGateway;
  return hosted(async () => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      parsed = null;
    }
    const sub = (parsed as { subscription?: unknown } | null)?.subscription ?? parsed;
    if (!isValidSubscription(sub)) {
      return NextResponse.json({ error: 'invalid subscription — need { endpoint, keys: { p256dh, auth } }', code: 'BAD_REQUEST' }, { status: 400 });
    }
    const subscriptions = await savePushSubscriptionAtlas(await getActiveTenant(), sub, req.headers.get('user-agent') ?? undefined);
    return NextResponse.json({ ok: true, subscriptions }, { status: 201 });
  });
}

export async function DELETE(req: Request) {
  const body = await req.text();
  const viaGateway = await proxy('/api/notifications/push-subscriptions', { method: 'DELETE', body });
  if (viaGateway) return viaGateway;
  return hosted(async () => {
    let endpoint: unknown;
    try {
      endpoint = (JSON.parse(body) as { endpoint?: unknown }).endpoint;
    } catch {
      endpoint = undefined;
    }
    if (typeof endpoint !== 'string' || !endpoint) return NextResponse.json({ error: 'endpoint required', code: 'BAD_REQUEST' }, { status: 400 });
    return NextResponse.json({ ok: true, removed: await removePushSubscriptionAtlas(await getActiveTenant(), endpoint) });
  });
}
