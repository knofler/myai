// GET /api/workstreams/[streamId] — one workstream in full, for the Today
// drawer (Timeline · Details · Links). Read-only: the gateway's workstream_get,
// or — on the hosted app, where no gateway is reachable — the same document
// from Atlas (lib/gateway-atlas.ts). Auth: not in OPERATOR_PUBLIC, so
// middleware.ts requires the operator session.
import { NextResponse } from 'next/server';
import { callGatewayAsTenant } from '@/lib/gateway';
import type { StreamFull } from '@/lib/workstreams';

export const dynamic = 'force-dynamic';

const ID_RE = /^[A-Za-z0-9_.-]{1,100}$/;

export async function GET(_req: Request, { params }: { params: Promise<{ streamId: string }> }) {
  const { streamId } = await params;
  if (!ID_RE.test(streamId)) return NextResponse.json({ error: 'bad stream id' }, { status: 400 });
  const res = await callGatewayAsTenant<StreamFull | { error?: string } | null>('workstream_get', null, { streamId });
  if (!res.ok || !res.data || 'error' in res.data) {
    const notFound = !res.ok && /No workstream/i.test(res.error ?? '');
    return NextResponse.json(
      { error: notFound || res.ok ? 'This workstream no longer exists.' : 'Couldn’t load this workstream right now.' },
      { status: notFound || res.ok ? 404 : 503 },
    );
  }
  return NextResponse.json(res.data, { headers: { 'Cache-Control': 'no-store' } });
}
