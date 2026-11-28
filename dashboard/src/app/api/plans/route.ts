// GET /api/plans?workstreamId=… — the plans linked to one workstream, for the
// Today drawer's "Plan" link. Read-only; gateway, or Atlas when hosted.
// Auth: not in OPERATOR_PUBLIC, so middleware.ts requires the operator session.
import { NextResponse } from 'next/server';
import { callGatewayAsTenant } from '@/lib/gateway';
import type { PlanCard } from '@/lib/plans';

export const dynamic = 'force-dynamic';

const ID_RE = /^[A-Za-z0-9_.-]{1,100}$/;

export async function GET(req: Request) {
  const workstreamId = new URL(req.url).searchParams.get('workstreamId') ?? '';
  if (!ID_RE.test(workstreamId)) return NextResponse.json({ error: 'workstreamId is required' }, { status: 400 });
  const res = await callGatewayAsTenant<{ plans: PlanCard[] } | null>('plan_doc_list', null, { workstreamId, limit: 20 });
  if (!res.ok || !res.data) return NextResponse.json({ plans: [], error: 'Couldn’t load plans right now.' }, { status: 503 });
  const plans = (res.data.plans ?? []).map(({ planId, title, kind, stage, progress }) => ({ planId, title, kind, stage, progress }));
  return NextResponse.json({ plans }, { headers: { 'Cache-Control': 'no-store' } });
}
