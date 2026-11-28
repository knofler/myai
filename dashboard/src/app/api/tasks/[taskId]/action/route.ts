// POST /api/tasks/[taskId]/action — the Work page's Stuck buttons (dashboard
// redesign phase 5). Body: { verb: 'retry' | 'archive', reason? }.
//   retry   → gateway tasks_update {status:'pending'}: replays a dead-lettered or
//             blocked task with a fresh retry ledger.
//   archive → gateway tasks_delete: the task moves to the trash (audited as
//             task.trash, restorable for the retention window), never destroyed.
//
// Same posture as /api/swarm/action: a verified operator sign-in on EVERY call
// (the loopback auto-login can read the board but not write to it), and the
// gateway only — no direct Mongo write, so there is no unaudited path. An
// unreachable gateway (the hosted app) is a 409 that says nothing was done.
import { NextResponse } from 'next/server';
import { callGatewayAsTenant } from '@/lib/gateway';
import { operatorFromRequest } from '@/lib/operator-auth';

export const dynamic = 'force-dynamic';

const TASK_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const UNREACHABLE = /fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|timeout|aborted|unreachable|HTTP 5\d\d/i;

export async function POST(req: Request, { params }: { params: Promise<{ taskId: string }> }) {
  const operator = await operatorFromRequest(req);
  if (!operator) {
    return NextResponse.json({ ok: false, code: 'OPERATOR_REQUIRED', error: 'Sign in as operator to change a task' }, { status: 401 });
  }
  const { taskId } = await params;
  if (!TASK_ID_RE.test(taskId)) {
    return NextResponse.json({ ok: false, code: 'INVALID', error: 'bad task id' }, { status: 400 });
  }
  const body = (await req.json().catch(() => null)) as { verb?: unknown; reason?: unknown } | null;
  const verb = body?.verb;
  if (verb !== 'retry' && verb !== 'archive') {
    return NextResponse.json({ ok: false, code: 'INVALID', error: 'verb must be retry or archive' }, { status: 400 });
  }
  const reason = typeof body?.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 200) : undefined;

  const res =
    verb === 'retry'
      ? await callGatewayAsTenant('tasks_update', null, { taskId, status: 'pending' })
      : await callGatewayAsTenant('tasks_delete', null, { taskId, reason: `${reason ?? 'archived from Work › Stuck'} (operator ${operator})` });

  if (!res.ok) {
    if (!res.error || UNREACHABLE.test(res.error)) {
      return NextResponse.json(
        { ok: false, code: 'READ_ONLY', error: 'Read-only here: task changes run through your Mac’s gateway. Nothing was done.' },
        { status: 409 },
      );
    }
    return NextResponse.json({ ok: false, code: 'GATEWAY', error: `The gateway refused it, so nothing was done: ${res.error}` }, { status: 502 });
  }
  // The task tools answer a refusal in-band ({ error: "Task not found: …" })
  // rather than as an MCP error — never report that as done.
  const refused = (res.data as { error?: unknown } | null)?.error;
  if (typeof refused === 'string' && refused) {
    return NextResponse.json({ ok: false, code: 'REFUSED', error: `Nothing was done: ${refused}` }, { status: 409 });
  }
  return NextResponse.json({ ok: true, verb, taskId });
}
