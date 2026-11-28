// POST /api/swarm/action — the Control Room's write path (dashboard redesign
// phase 3). Body: { verb, ...args } for the gateway's swarm_action tool:
//   tell {to, message} · ack {messageId} · release_claim {key, holder, reason?}
//   handoff {key, holder, reason, confirm:true} · stop_swarm {swarmId, reason?, confirm:true}
//
// Operator auth on EVERY call, checked here and not only in middleware: the
// loopback auto-login lets a local browser read the dashboard without the
// operator cookie, but a write needs a verified operator sign-in (401 → the
// page links to /operator-login). The verified user name rides to the gateway
// as `operator` and lands in the `swarm.action` audit row.
//
// Gateway first. With no reachable gateway (the hosted app) the action goes
// through the Atlas command relay (lib/swarm-relay.ts) — never written
// directly, because the audit chain lives in the gateway:
//  - only when a FRESH snapshot (<2 min) exists: its host is the target (or
//    body.host, if that host's snapshot is fresh); else 409 READ_ONLY;
//  - only relay verbs (handoff never relays) → else 409 NOT_RELAYED;
//  - per-operator rate limit → 429 RATE_LIMITED;
//  - queued, then waits up to 8s: done → 200 with the swarm_action result;
//    refused/failed → its status; expired → 409; still queued/running → 202
//    {ok:false, code:'QUEUED'|'RUNNING'}. Every reply carries `relay` (the
//    request view); poll GET /api/swarm/relay/<requestId> for the rest.
// Merge is not a verb; it links out.
import { NextResponse } from 'next/server';
import { callGatewayAsTenant } from '@/lib/gateway';
import { invalidateSwarmCache } from '@/lib/swarm-cache';
import { operatorFromRequest } from '@/lib/operator-auth';
import { getActiveTenant } from '@/lib/tenant';
import { readSwarmSnapshot } from '@/lib/swarm-snapshot';
import { queueRelay, waitForRelay, RelayRateLimited } from '@/lib/swarm-relay';
import {
  READ_ONLY_REASON, RELAY_VERBS, STALE_READ_ONLY_REASON, SWARM_ACTION_VERBS,
  type RelayView, type SwarmActionResult,
} from '@/lib/swarm-control';

export const dynamic = 'force-dynamic';

const FORWARDED = ['to', 'message', 'messageId', 'key', 'holder', 'swarmId', 'reason', 'confirm'] as const;

const UNREACHABLE = /fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|timeout|aborted|unreachable|HTTP 5\d\d/i;

const STATUS: Record<string, number> = { INVALID: 400, CONFIRM_REQUIRED: 400, NOT_FOUND: 409, FAILED: 502 };

const HOST_RE = /^[a-z0-9][a-z0-9._-]{0,62}$/;

export async function POST(req: Request) {
  const operator = await operatorFromRequest(req);
  if (!operator) {
    return NextResponse.json({ ok: false, code: 'OPERATOR_REQUIRED', error: 'Sign in as operator to act on the swarm' }, { status: 401 });
  }

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const verb = typeof body?.verb === 'string' ? body.verb : '';
  if (!body || !(SWARM_ACTION_VERBS as readonly string[]).includes(verb)) {
    return NextResponse.json({ ok: false, code: 'INVALID', error: `verb must be one of ${SWARM_ACTION_VERBS.join(', ')}` }, { status: 400 });
  }
  const args: Record<string, unknown> = { verb, operator };
  for (const k of FORWARDED) if (body[k] !== undefined) args[k] = body[k];

  invalidateSwarmCache(); // the page refetches right after — never serve it a pre-action snapshot
  const res = await callGatewayAsTenant('swarm_action', null, args);
  if (!res.ok) {
    // Unreachable gateway = the hosted app (or a local stack with the gateway
    // down): relay through Atlas to the Mac whose snapshot the page shows.
    if (!res.error || UNREACHABLE.test(res.error)) return relay(operator, verb, body);
    return NextResponse.json(
      { ok: false, code: 'GATEWAY', error: `The gateway refused the action, so nothing was done: ${res.error}` },
      { status: 503 },
    );
  }
  const result = res.data as SwarmActionResult;
  invalidateSwarmCache();
  if (result && result.ok) return NextResponse.json(result);
  return NextResponse.json(result ?? { ok: false, code: 'FAILED', error: 'empty gateway reply' }, { status: STATUS[result?.code ?? 'FAILED'] ?? 502 });
}

async function relay(operator: string, verb: string, body: Record<string, unknown>) {
  if (!(RELAY_VERBS as readonly string[]).includes(verb)) {
    return NextResponse.json(
      { ok: false, code: 'NOT_RELAYED', error: `${verb} can’t run from the hosted dashboard: open the dashboard on that Mac. Nothing was done.` },
      { status: 409 },
    );
  }
  const tenantId = await getActiveTenant();
  let host: string;
  try {
    const snap = await readSwarmSnapshot(tenantId);
    const wanted = typeof body.host === 'string' ? body.host.trim().toLowerCase() : '';
    const target = snap?.source.hosts.find((h) => (wanted ? h.host === wanted : true) && !h.stale);
    if (!target || !HOST_RE.test(target.host)) {
      const reason = snap ? STALE_READ_ONLY_REASON : READ_ONLY_REASON;
      return NextResponse.json({ ok: false, code: 'READ_ONLY', error: `${reason} Nothing was done.` }, { status: 409 });
    }
    host = target.host;
  } catch {
    return NextResponse.json({ ok: false, code: 'READ_ONLY', error: `${READ_ONLY_REASON} Nothing was done.` }, { status: 409 });
  }

  let view: RelayView | null;
  try {
    const doc = await queueRelay(tenantId, operator, host, verb, body);
    view = await waitForRelay(tenantId, doc._id);
  } catch (err) {
    if (err instanceof RelayRateLimited) {
      return NextResponse.json({ ok: false, code: 'RATE_LIMITED', error: err.message }, { status: 429 });
    }
    return NextResponse.json({ ok: false, code: 'RELAY', error: 'The relay store couldn’t be reached. Nothing was queued.' }, { status: 503 });
  }
  invalidateSwarmCache();
  if (!view) return NextResponse.json({ ok: false, code: 'RELAY', error: 'The relayed request vanished.' }, { status: 502 });

  switch (view.status) {
    case 'done':
      return NextResponse.json({ ...(view.result as SwarmActionResult), relay: view });
    case 'refused':
    case 'failed': {
      const r = view.result && !view.result.ok ? view.result : { ok: false as const, code: 'FAILED' as const, error: view.message };
      return NextResponse.json({ ...r, error: view.message, relay: view }, { status: STATUS[r.code] ?? 502 });
    }
    case 'expired':
      return NextResponse.json({ ok: false, code: 'EXPIRED', error: view.message, relay: view }, { status: 409 });
    default:
      return NextResponse.json(
        { ok: false, code: view.status === 'running' ? 'RUNNING' : 'QUEUED', error: view.message, relay: view },
        { status: 202 },
      );
  }
}
