// GET /api/plan-frames/diagram?theme=light|dark — the sandboxed page a
// markdown plan's ```mermaid block is drawn in (components/plans/mermaid.tsx
// posts the diagram source in). Static: no plan data here. Frame policy from
// next.config.ts (lib/security-headers.ts frameHeaders); operator session
// required by middleware.ts like every /api route.
import { NextResponse } from 'next/server';
import { buildDiagramHtml } from '@/lib/plan-frame';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const theme = new URL(req.url).searchParams.get('theme') === 'light' ? 'light' : 'dark';
  return new NextResponse(buildDiagramHtml(theme), {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, max-age=3600' },
  });
}
