// GET /api/swarm/relay/[requestId] — one relayed Control Room action's state
// (lib/swarm-relay.ts): queued → running → done | refused, or expired / failed,
// with the swarm_action result once it has one. The page polls this after
// POST /api/swarm/action answered 202 (still queued or running).
//
// Operator sign-in on every call, like the action route, and tenant-scoped.
// Reading a queued request past its 2-minute expiry marks it expired.
import { NextResponse } from 'next/server';
import { operatorFromRequest } from '@/lib/operator-auth';
import { getActiveTenant } from '@/lib/tenant';
import { readRelay } from '@/lib/swarm-relay';

export const dynamic = 'force-dynamic';

const ID_RE = /^relay-[0-9a-f-]{36}$/;

export async function GET(req: Request, { params }: { params: Promise<{ requestId: string }> }) {
  if (!(await operatorFromRequest(req))) {
    return NextResponse.json({ error: 'Sign in as operator to see relayed actions' }, { status: 401 });
  }
  const { requestId } = await params;
  if (!ID_RE.test(requestId)) return NextResponse.json({ error: 'invalid requestId' }, { status: 400 });
  try {
    const view = await readRelay(await getActiveTenant(), requestId);
    return view
      ? NextResponse.json(view, { headers: { 'Cache-Control': 'no-store' } })
      : NextResponse.json({ error: 'request not found' }, { status: 404 });
  } catch {
    return NextResponse.json({ error: 'The relay store couldn’t be read.' }, { status: 503 });
  }
}
