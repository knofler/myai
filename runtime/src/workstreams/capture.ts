/**
 * Workstreams auto-capture — no lane has to remember (operator, 2026-10-28:
 * "this would be the usecase for any session kicks off, or plan or jam or
 * runner doing things, or agent or cron job or skill building…").
 *
 * Every unit of work already passes through a gateway tool, so the capture is
 * ONE hook at the MCP dispatch chokepoint (mcp/tools.ts → captureToolCall)
 * plus the recurring-task fire (scheduler/recurring-task-sweep.ts) and the
 * session prompt hook (hooks/workstream-capture.sh → workstream_touch).
 *
 * captureFromToolCall is PURE: (tool, args, result) → the events to record,
 * each marked `create` or attach-only. Attach-only keeps the screen honest: a
 * queued backlog task (34 of them, most never started) does not become a card
 * of its own — it lands on a stream only if one already owns it (its swarm,
 * its plan, a similar title in the same repo). A card appears when work
 * actually starts (a claim), is planned (plan_set, swarm_plan) or recurs.
 *
 * Recording is fire-and-forget and can never fail or slow the tool call.
 * WORKSTREAMS_CAPTURE=0 turns it off.
 */
import { createChildLogger } from '../shared/logger.js';
import type { CaptureEvent } from './logic.js';
import { touchWorkstream } from './store.js';

const log = createChildLogger({ module: 'workstream-capture' });

export interface Capture {
  event: CaptureEvent;
  /** false = attach to an existing stream only; never create a card for it. */
  create: boolean;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : undefined);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** The task a task tool returned: the view itself, or `{ task }`. */
function taskOf(result: unknown): Obj | undefined {
  const r = obj(result);
  if (!r) return undefined;
  if (str(r.taskId)) return r;
  const t = obj(r.task);
  return t && str(t.taskId) ? t : undefined;
}

const RESULT_OUTCOME: Record<string, CaptureEvent['outcome']> = {
  done: 'done',
  review: 'review',
  blocked: 'blocked',
  dead_letter: 'failed',
};

function taskEvent(source: CaptureEvent['source'], t: Obj, extra: Partial<CaptureEvent> = {}): CaptureEvent {
  return {
    source,
    title: str(t.title) ?? String(t.taskId),
    repo: str(t.repo),
    refs: [`task:${String(t.taskId)}`],
    ...extra,
  };
}

/** Pure: which workstream events a successful tool call implies. */
export function captureFromToolCall(tool: string, args: Obj, result: unknown): Capture[] {
  switch (tool) {
    case 'tasks_create': {
      const t = taskOf(result);
      return t ? [{ event: taskEvent('task-queued', t), create: false }] : [];
    }
    case 'tasks_bulk': {
      const results = Array.isArray(obj(result)?.results) ? (obj(result)!.results as unknown[]) : [];
      return results
        .map((r) => obj(r))
        .filter((r): r is Obj => !!r && r.ok === true && r.action === 'create' && !!obj(r.task))
        .map((r) => ({ event: taskEvent('task-queued', obj(r.task)!), create: false }));
    }
    case 'tasks_claim': {
      const t = taskOf(result);
      if (!t) return [];
      const lane = str(args.claimedBy) ?? str(args.runner) ?? str(t.executionLane) ?? 'runner';
      return [{ event: taskEvent('task-claimed', t, { lane }), create: true }];
    }
    case 'tasks_update': {
      const t = taskOf(result);
      const status = str(args.status);
      if (!t || !status) return [];
      if (status === 'working') return [{ event: taskEvent('task-claimed', t), create: true }];
      const outcome = RESULT_OUTCOME[status];
      return outcome ? [{ event: taskEvent('task-result', t, { outcome, raw: str(t.notes) ?? str(args.notes) }), create: false }] : [];
    }
    case 'tasks_fail': {
      const t = taskOf(result);
      return t ? [{ event: taskEvent('task-result', t, { outcome: 'failed', raw: str(t.lastError) ?? str(args.error) }), create: false }] : [];
    }
    case 'swarm_plan': {
      const r = obj(result);
      const swarm = obj(r?.swarm);
      if (!swarm || !str(swarm.swarmId)) return [];
      const children = Array.isArray(r?.children) ? (r!.children as unknown[]).map(obj).filter(Boolean) as Obj[] : [];
      return [{
        event: {
          source: 'plan',
          title: str(swarm.goal) ?? 'Swarm',
          repo: str(swarm.repo),
          refs: [`swarm:${String(swarm.swarmId)}`, ...children.filter((c) => str(c.taskId)).map((c) => `task:${String(c.taskId)}`)],
          raw: `swarm ${String(swarm.swarmId)} · ${children.length} children`,
          next: 'your approval to start it',
        },
        create: true,
      }];
    }
    case 'plan_set': {
      const repo = str(args.repo);
      if (!repo) return [];
      const days = Array.isArray(args.days) ? (args.days as unknown[]).map(obj).filter(Boolean) as Obj[] : [];
      const first = days.map((d) => str(d.focus)).find(Boolean);
      return [{
        event: {
          source: 'plan',
          title: str(args.title) ?? `${repo} improvement plan`,
          repo,
          refs: [`plan:${repo}`],
          raw: `${days.length} plan day(s)${first ? ` · day 1: ${first}` : ''}`,
        },
        create: true,
      }];
    }
    default:
      return [];
  }
}

/** The recurring-task fire, as a capture (scheduler/recurring-task-sweep.ts). */
export function captureFromRecurringFire(rt: { recurringId: string; title: string; repo?: string }, taskId: string): Capture {
  return {
    event: {
      source: 'cron',
      title: rt.title,
      repo: rt.repo,
      refs: [`recurring:${rt.recurringId}`, `task:${taskId}`],
      outcome: 'started',
      raw: `recurring ${rt.recurringId} fired → task ${taskId}`,
    },
    create: true,
  };
}

/** Record captures without ever blocking or failing the caller. */
export function recordCaptures(tenantId: string, captures: Capture[], env: NodeJS.ProcessEnv = process.env): void {
  if (!captures.length || env.WORKSTREAMS_CAPTURE === '0') return;
  void (async () => {
    for (const c of captures) {
      try {
        await touchWorkstream(tenantId, c.event, undefined, env, { createIfMissing: c.create });
      } catch (err) {
        log.debug({ err: (err as Error).message, source: c.event.source }, 'workstream capture skipped');
      }
    }
  })();
}

/** The dispatch-chokepoint hook (mcp/tools.ts). Never throws. */
export function captureToolCall(tenantId: string, tool: string, args: Obj, result: unknown, env: NodeJS.ProcessEnv = process.env): void {
  try {
    recordCaptures(tenantId, captureFromToolCall(tool, args, result), env);
  } catch (err) {
    log.debug({ err: (err as Error).message, tool }, 'workstream capture mapping failed');
  }
}
