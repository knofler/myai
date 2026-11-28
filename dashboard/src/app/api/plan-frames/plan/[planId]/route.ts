// GET /api/plan-frames/plan/[planId]?theme=light|dark — an HTML plan or design mock
// as its own page, for the sandboxed <iframe> on /plans/[planId] and the
// index thumbnails. Everything under /api/plan-frames/ gets the frame policy
// instead of the app's (next.config.ts, lib/security-headers.ts): a CSP with
// `sandbox allow-scripts` (no same-origin), so even opened directly it can't
// reach the app's cookies or storage, and only the CDN + Google Fonts. Auth: not in OPERATOR_PUBLIC, so
// middleware.ts requires the operator session. Gateway, or Atlas when hosted.
import { NextResponse } from 'next/server';
import { callGatewayAsTenant } from '@/lib/gateway';
import { buildFrameHtml } from '@/lib/plan-frame';
import type { PlanFull } from '@/lib/plans';

export const dynamic = 'force-dynamic';

const ID_RE = /^[A-Za-z0-9_.-]{1,200}$/;

export async function GET(req: Request, { params }: { params: Promise<{ planId: string }> }) {
  const { planId } = await params;
  if (!ID_RE.test(planId)) return new NextResponse('bad plan id', { status: 400 });
  const res = await callGatewayAsTenant<PlanFull | { error?: string } | null>('plan_doc_get', null, { planId });
  const plan = res.ok && res.data && !('error' in res.data) ? (res.data as PlanFull) : null;
  if (!plan) return new NextResponse(res.ok ? 'This plan no longer exists.' : 'Couldn’t load this plan right now.', { status: res.ok ? 404 : 503 });
  if (plan.format !== 'html') return new NextResponse('This plan is not an HTML page.', { status: 404 });
  const theme = new URL(req.url).searchParams.get('theme') === 'light' ? 'light' : 'dark';
  return new NextResponse(buildFrameHtml(plan.body, theme), {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
    },
  });
}
