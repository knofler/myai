// POST /api/tasks/archive-reviews — Today's "Archive everything older than 7
// days" (dashboard redesign phase 4: old runner reviews collapsed by age, with
// a bulk dismiss). Body: { confirm: true }.
//
// "Archive" is the reversible meaning: each runner review untouched for 7+
// days moves to `done`, and its notes gain a leading "[archived unreviewed …]"
// marker — the agent's own result text is kept, and nothing is deleted. The
// work is NOT reviewed by this; the marker says so wherever the task shows.
//
// Same posture as the other dashboard writes: a verified operator sign-in on
// every call, and the gateway only (tasks_bulk, ≤100 ops per call) — no direct
// Mongo write. The candidate list is read tenant-scoped here; an unreachable
// gateway is a 409 that says nothing was done.
import { NextResponse } from 'next/server';
import { callGatewayAsTenant } from '@/lib/gateway';
import { operatorFromRequest } from '@/lib/operator-auth';
import { connectDB, Task } from '@/lib/db';
import { getActiveTenant, tenantFilter } from '@/lib/tenant';
import { archivedNotes, REVIEW_ARCHIVE_AGE_DAYS } from '@/lib/archive-reviews';

export const dynamic = 'force-dynamic';

const MAX_TASKS = 500;
const CHUNK = 100;
const UNREACHABLE = /fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|timeout|aborted|unreachable|HTTP 5\d\d/i;

interface BulkReply {
  succeeded?: number;
  failed?: number;
  error?: string;
}

export async function POST(req: Request) {
  const operator = await operatorFromRequest(req);
  if (!operator) {
    return NextResponse.json({ ok: false, code: 'OPERATOR_REQUIRED', error: 'Sign in as operator to archive reviews' }, { status: 401 });
  }
  const body = (await req.json().catch(() => null)) as { confirm?: unknown } | null;
  if (body?.confirm !== true) {
    return NextResponse.json({ ok: false, code: 'CONFIRM_REQUIRED', error: 'confirm: true is required' }, { status: 400 });
  }

  await connectDB();
  const tenantId = await getActiveTenant();
  const cutoff = new Date(Date.now() - REVIEW_ARCHIVE_AGE_DAYS * 86_400_000);
  const tasks = (await Task.find({ ...tenantFilter(tenantId), status: 'review', updatedAt: { $lt: cutoff } })
    .select('taskId notes')
    .sort({ updatedAt: 1 })
    .limit(MAX_TASKS)
    .lean()) as unknown as Array<{ taskId: string; notes?: string }>;
  if (tasks.length === 0) return NextResponse.json({ ok: true, archived: 0, failed: 0 });

  const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Australia/Sydney' });
  let archived = 0;
  let failed = 0;
  for (let i = 0; i < tasks.length; i += CHUNK) {
    const operations = tasks.slice(i, i + CHUNK).map((t) => ({
      action: 'update',
      taskId: t.taskId,
      status: 'done',
      notes: archivedNotes(t.notes, day),
    }));
    const res = await callGatewayAsTenant<BulkReply>('tasks_bulk', null, { operations });
    if (!res.ok) {
      const nothing = archived === 0 ? 'Nothing was archived.' : `${archived} were archived before it stopped.`;
      if (!res.error || UNREACHABLE.test(res.error)) {
        return NextResponse.json({ ok: false, code: 'READ_ONLY', error: `Read-only here: task changes run through your Mac’s gateway. ${nothing}` }, { status: 409 });
      }
      return NextResponse.json({ ok: false, code: 'GATEWAY', error: `The gateway refused it: ${res.error}. ${nothing}`, archived }, { status: 502 });
    }
    if (res.data?.error) {
      return NextResponse.json({ ok: false, code: 'REFUSED', error: `${res.data.error}. ${archived} archived so far.`, archived }, { status: 409 });
    }
    archived += res.data?.succeeded ?? 0;
    failed += res.data?.failed ?? 0;
  }
  return NextResponse.json({ ok: true, archived, failed });
}
