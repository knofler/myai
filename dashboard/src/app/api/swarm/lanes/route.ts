// GET /api/swarm/lanes — the "Lanes & swarm master" panel on /swarm (Live tab):
// one card per Mac with the swarm-coordinator lease, every lane's state, the
// mail router's counts and the doorway's cost/context (lib/lanes-panel.ts).
//
// Read-only and gateway-only: swarm_live + lease_list for the coordinator, lane
// presence and telemetry: leases (CONTRACT v2 — telemetry:mail:<host>,
// telemetry:<doorway>-budget:<host>, telemetry:<doorway>-chat:<host>, each carrying its
// report as lease meta). Host and lane lists come from data: config/swarm_hosts.txt
// and config/boot_lanes.txt under AI_ROOT, plus whatever the leases name. Any single source
// failing degrades to "not reporting" for what it fed (`partial` names it);
// only an unreachable gateway with nothing at all returns available:false.
//
// Same 3s per-tenant cache as /api/swarm/control. Auth: not in OPERATOR_PUBLIC,
// so middleware.ts requires the operator session.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { callGatewayAsTenant } from '@/lib/gateway';
import { getActiveTenant } from '@/lib/tenant';
import { getCachedSnapshot, setCachedSnapshot } from '@/lib/swarm-cache';
import { AI_ROOT } from '@/lib/docs';
import type { SwarmLive } from '@/lib/swarm-control';
import {
  buildLanesPanel,
  parseBootLanes,
  parseSwarmHosts,
  parseSwarmRoles,
  type LeaseInput,
  type LanesPanelResponse,
} from '@/lib/lanes-panel';

export const dynamic = 'force-dynamic';

const HEADERS = { 'Cache-Control': 'private, max-age=3, stale-while-revalidate=30' };
const UNREACHABLE = /fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|timeout|aborted|unreachable|HTTP 5\d\d/i;

function readConfig(rel: string): string | null {
  try {
    const root = path.resolve(AI_ROOT);
    const file = path.resolve(root, rel);
    if (!file.startsWith(root + path.sep)) return null;
    return readFileSync(file, 'utf8').slice(0, 64_000);
  } catch {
    return null;
  }
}

export async function GET(req: Request) {
  const tenantId = await getActiveTenant();
  const cacheKey = `${tenantId}:lanes`;
  const fresh = new URL(req.url).searchParams.has('fresh');
  const hit = fresh ? null : getCachedSnapshot<LanesPanelResponse>(cacheKey);
  if (hit) return NextResponse.json(hit, { headers: HEADERS });

  const [live, coord, routerL, presence, telemetry] = await Promise.all([
    callGatewayAsTenant<SwarmLive>('swarm_live', null, {}),
    callGatewayAsTenant<{ leases: LeaseInput[] }>('lease_list', null, { prefix: 'swarm-coordinator:' }),
    callGatewayAsTenant<{ leases: LeaseInput[] }>('lease_list', null, { prefix: 'mail-router:' }),
    callGatewayAsTenant<{ leases: LeaseInput[] }>('lease_list', null, { prefix: 'lane:' }),
    callGatewayAsTenant<{ leases: LeaseInput[] }>('lease_list', null, { prefix: 'telemetry:' }),
  ]);
  const fetchedAt = new Date().toISOString();

  const partial: string[] = [];
  if (!live.ok) partial.push('swarm_live');
  if (!coord.ok) partial.push('coordinator leases');
  if (!routerL.ok) partial.push('mail-router leases');
  if (!presence.ok) partial.push('lane presence');
  if (!telemetry.ok) partial.push('telemetry leases');

  let body: LanesPanelResponse;
  const all = [live, coord, routerL, presence, telemetry];
  if (all.every((r) => !r.ok) && all.some((r) => !r.ok && (!r.error || UNREACHABLE.test(r.error)))) {
    body = { available: false, reason: 'The gateway isn’t reachable from the dashboard right now.', fetchedAt };
  } else {
    const panel = buildLanesPanel({
      live: live.ok && live.data && Array.isArray(live.data.lanes) ? live.data : null,
      coordinatorLeases: coord.ok && Array.isArray(coord.data?.leases) ? coord.data.leases : [],
      routerLeases: routerL.ok && Array.isArray(routerL.data?.leases) ? routerL.data.leases : [],
      presenceLeases: presence.ok && Array.isArray(presence.data?.leases) ? presence.data.leases : [],
      telemetryLeases: telemetry.ok && Array.isArray(telemetry.data?.leases) ? telemetry.data.leases : [],
      hosts: parseSwarmHosts(readConfig('config/swarm_hosts.txt')),
      bootLanes: parseBootLanes(readConfig('config/boot_lanes.txt')),
      roles: parseSwarmRoles(readConfig('config/swarm_roles.txt')),
      now: new Date(fetchedAt),
    });
    body = { available: true, panel, fetchedAt, partial };
  }

  setCachedSnapshot(cacheKey, body);
  return NextResponse.json(body, { headers: HEADERS });
}
