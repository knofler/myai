// Swarm Live from Atlas snapshots — the HOSTED path for /swarm's Control Room.
//
// The Vercel deployment can't reach a gateway (it runs on the operator's Mac,
// and is never exposed to the internet). Instead each Mac's gateway publishes
// its `swarm_live` aggregate to `swarm_live_snapshots`, one doc per tenant +
// host (runtime/src/swarm/live-publisher.ts). GET /api/swarm/control falls back
// to the newest of those docs when the gateway is unreachable, says which host
// and when it's from, and marks the view read-only: writes are audited in the
// gateway, so nothing here acts on the swarm. Server-side only (API routes).
import mongoose from 'mongoose';
import { connectDB } from '@/lib/db';
import { tenantFilter } from '@/lib/tenant';
import { READ_ONLY_REASON, type SnapshotSource, type SwarmLive } from '@/lib/swarm-control';

export const SNAPSHOT_COLLECTION = 'swarm_live_snapshots';
/** Older than this, the snapshot is shown with a stale badge. */
export const SNAPSHOT_STALE_MS = 2 * 60_000;
export { READ_ONLY_REASON };

export interface SnapshotDoc {
  _id: string;
  tenantId?: string;
  host: string;
  publishedAt: Date | string;
  live: SwarmLive;
}

/**
 * Pick the newest snapshot (by publishedAt) and describe every host's. Pure,
 * so the stale rule is unit-tested. null when no host has published.
 */
export function pickSnapshot(
  docs: SnapshotDoc[],
  now: Date = new Date(),
): { live: SwarmLive; source: SnapshotSource } | null {
  const valid = docs.filter((d) => d && d.host && d.live && Array.isArray(d.live.lanes) && !Number.isNaN(Date.parse(String(d.publishedAt))));
  if (valid.length === 0) return null;
  const at = (d: SnapshotDoc) => new Date(d.publishedAt).getTime();
  const sorted = [...valid].sort((a, b) => at(b) - at(a));
  const describe = (d: SnapshotDoc) => {
    const ageMs = Math.max(0, now.getTime() - at(d));
    return { host: d.host, asOf: new Date(at(d)).toISOString(), ageMs, stale: ageMs > SNAPSHOT_STALE_MS };
  };
  const newest = sorted[0];
  return {
    live: newest.live,
    source: { kind: 'snapshot', ...describe(newest), hosts: sorted.map(describe) },
  };
}

/** Read this tenant's snapshots from Atlas and pick the newest. */
export async function readSwarmSnapshot(tenantId: string, now: Date = new Date()) {
  await connectDB();
  const db = mongoose.connection.db;
  if (!db) throw new Error('no database connection');
  const docs = (await db
    .collection(SNAPSHOT_COLLECTION)
    .find(tenantFilter(tenantId))
    .sort({ publishedAt: -1 })
    .limit(20)
    .toArray()) as unknown as SnapshotDoc[];
  return pickSnapshot(docs, now);
}
