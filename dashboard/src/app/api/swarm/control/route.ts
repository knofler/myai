// GET /api/swarm/control — the Swarm Control Room snapshot: the gateway's
// `swarm_live` aggregate (coordinator, lanes, claims, mail, PR snapshots,
// today's events) for the active tenant. Dashboard redesign phase 2.
//
// Read-only. Gateway first (`source: gateway`, actions allowed). When the
// gateway is unreachable — always the case on the hosted Vercel app, which
// never reaches a Mac — it falls back to the newest Atlas snapshot a Mac's
// gateway published (lib/swarm-snapshot.ts): `source: snapshot` with the host,
// `asOf` and a `stale` flag past 2 minutes. A FRESH snapshot carries `relay`:
// actions are queued in Atlas and run by that host's gateway (lib/swarm-relay.ts).
// A stale one carries `readOnly` — no live gateway to run them. With neither, the
// response says why — `available: false` — and the page never invents lanes.
// An older gateway that doesn't serve swarm_live gets no fallback: its own
// reason is the useful one on a local stack.
//
// Same 3s per-tenant cache as GET /api/swarm (its own key), cleared by every
// swarm/mail action route. Auth: not in OPERATOR_PUBLIC, so middleware.ts
// requires the operator session.
import { NextResponse } from 'next/server';
import { callGatewayAsTenant } from '@/lib/gateway';
import { getActiveTenant } from '@/lib/tenant';
import { getCachedSnapshot, setCachedSnapshot } from '@/lib/swarm-cache';
import { readSwarmSnapshot } from '@/lib/swarm-snapshot';
import { RELAY_VERBS, STALE_READ_ONLY_REASON, type SwarmControlResponse, type SwarmLive } from '@/lib/swarm-control';

export const dynamic = 'force-dynamic';

const HEADERS = { 'Cache-Control': 'private, max-age=3, stale-while-revalidate=30' };

const UNREACHABLE = /fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|timeout|aborted|unreachable|HTTP 5\d\d/i;

function reasonFor(error: string | undefined): string {
  if (!error) return 'The gateway returned no swarm data.';
  if (/unknown tool|not found|method not found|-32601/i.test(error)) {
    return 'This gateway doesn’t serve live swarm data yet. It arrives with the swarm_live update.';
  }
  if (UNREACHABLE.test(error)) {
    return 'The gateway isn’t reachable from the dashboard right now.';
  }
  return `The gateway refused the request: ${error}`;
}

export async function GET(req: Request) {
  const tenantId = await getActiveTenant();
  const key = `${tenantId}:control`;
  const fresh = new URL(req.url).searchParams.has('fresh');
  const hit = fresh ? null : getCachedSnapshot<SwarmControlResponse>(key);
  if (hit) return NextResponse.json(hit, { headers: HEADERS });

  const result = await callGatewayAsTenant<SwarmLive>('swarm_live', null, {});
  const fetchedAt = new Date().toISOString();
  let body: SwarmControlResponse;
  if (result.ok && result.data && Array.isArray(result.data.lanes)) {
    body = { available: true, live: result.data, fetchedAt, source: { kind: 'gateway' } };
  } else if (!result.ok && (!result.error || UNREACHABLE.test(result.error))) {
    body = await fromSnapshot(tenantId, fetchedAt, reasonFor(result.error));
  } else {
    body = { available: false, reason: reasonFor(result.error), fetchedAt };
  }

  setCachedSnapshot(key, body);
  return NextResponse.json(body, { headers: HEADERS });
}

async function fromSnapshot(tenantId: string, fetchedAt: string, gatewayReason: string): Promise<SwarmControlResponse> {
  try {
    const snap = await readSwarmSnapshot(tenantId);
    if (snap && !snap.source.stale) {
      const host = snap.source.host;
      return {
        available: true, live: snap.live, fetchedAt, source: snap.source,
        relay: { host, verbs: [...RELAY_VERBS], note: `Actions are relayed to ${host}’s gateway and run there (audited). Handing off the coordinator needs that Mac’s dashboard.` },
      };
    }
    if (snap) {
      return { available: true, live: snap.live, fetchedAt, source: snap.source, readOnly: { reason: STALE_READ_ONLY_REASON } };
    }
    return {
      available: false,
      fetchedAt,
      reason: `${gatewayReason} No Mac has published a swarm snapshot yet: a gateway publishes one every 20s while its swarm runs.`,
    };
  } catch {
    return { available: false, fetchedAt, reason: `${gatewayReason} The swarm snapshot store couldn’t be read either.` };
  }
}
