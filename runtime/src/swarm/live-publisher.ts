// live-publisher.ts — publish this host's `swarm_live` aggregate to Atlas so the
// HOSTED dashboard (Vercel) can show /swarm Live without ever reaching a Mac's
// gateway. The gateway is never exposed to the internet; the hosted app only
// reads the newest snapshot (dashboard/src/lib/swarm-snapshot.ts).
//
// One document per tenant + host in `swarm_live_snapshots`
// (_id = "<tenantId>:<host>"). Default tenant only: the aggregate carries the
// host operator's PR snapshot, and the hosted read is behind operator login.
// The payload is exactly what swarm_live already returns — mail HEADERS only
// (id/from/to/subject/kind/createdAt/acked), never a body, never a secret.
//
// Cadence: a tick every SWARM_LIVE_PUBLISH_INTERVAL_MS (default 20s). While the
// swarm is active (a fresh coordinator lease, a fresh claim, or a lane that
// heartbeats) every tick writes, so `publishedAt` stays fresh and the hosted
// page can call a snapshot >2 min old stale. While idle it writes only when the
// content changed or IDLE_REFRESH_MS passed. Docs expire after SNAPSHOT_TTL_S.
// Disable with SWARM_LIVE_PUBLISH_DISABLED=1.
import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import mongoose from 'mongoose';
import { buildSwarmLive, type SwarmLive } from './live-aggregate.js';
import { isConnected } from '../shared/db.js';
import { getConfig } from '../shared/config.js';
import { createChildLogger } from '../shared/logger.js';

const log = createChildLogger({ module: 'swarm-live-publisher' });

export const SNAPSHOT_COLLECTION = 'swarm_live_snapshots';
export const DEFAULT_PUBLISH_INTERVAL_MS = 20_000;
/** An idle swarm still refreshes this often, so "as of" never lies by much. */
export const IDLE_REFRESH_MS = 5 * 60_000;
/** A host that stops publishing disappears from Atlas after a week. */
export const SNAPSHOT_TTL_S = 7 * 86_400;

export interface SwarmLiveSnapshotDoc {
  _id: string;
  tenantId: string;
  host: string;
  publishedAt: Date;
  /** sha256 of the aggregate without its generatedAt — "did anything change". */
  hash: string;
  active: boolean;
  live: SwarmLive;
}

export interface PublisherDeps {
  build: (tenantId: string, host: string) => Promise<SwarmLive>;
  write: (doc: SwarmLiveSnapshotDoc) => Promise<void>;
  connected: () => boolean;
  tenantId: () => string;
  host: () => string;
  now: () => Date;
}

/** The Mac's short hostname, lower-cased like every lease/mail host. */
export function publisherHost(): string {
  const raw = process.env.HOST_HOSTNAME || hostname();
  return raw.split('.')[0].toLowerCase();
}

export function isSwarmActive(live: Pick<SwarmLive, 'coordinators' | 'claims' | 'lanes'>): boolean {
  return live.coordinators.some(c => !c.stale)
    || live.claims.some(c => !c.stale)
    || live.lanes.some(l => l.state !== 'unknown');
}

export function snapshotHash(live: SwarmLive): string {
  const { generatedAt: _g, ...rest } = live;
  return createHash('sha256').update(JSON.stringify(rest)).digest('hex');
}

const defaultDeps: PublisherDeps = {
  build: (tenantId, host) => buildSwarmLive(tenantId, { host }),
  write: async (doc) => {
    const col = mongoose.connection.collection<SwarmLiveSnapshotDoc>(SNAPSHOT_COLLECTION);
    const { _id, ...rest } = doc;
    await col.updateOne({ _id }, { $set: rest }, { upsert: true });
  },
  connected: () => isConnected(),
  tenantId: () => getConfig().tenancy.defaultTenantId,
  host: publisherHost,
  now: () => new Date(),
};

export interface PublishOutcome {
  wrote: boolean;
  reason: 'disconnected' | 'busy' | 'active' | 'changed' | 'refresh' | 'unchanged' | 'error';
}

/**
 * One publisher: keeps the last hash + write time so an idle swarm is not
 * rewritten every tick. Exposed as a factory so tests drive it with a clock.
 */
export function createPublisher(deps: PublisherDeps = defaultDeps) {
  let lastHash: string | null = null;
  let lastWriteMs = 0;
  let running = false;

  async function tick(): Promise<PublishOutcome> {
    if (!deps.connected()) return { wrote: false, reason: 'disconnected' };
    if (running) return { wrote: false, reason: 'busy' };
    running = true;
    try {
      const tenantId = deps.tenantId();
      const host = deps.host();
      const live = await deps.build(tenantId, host);
      const now = deps.now();
      const hash = snapshotHash(live);
      const active = isSwarmActive(live);
      const reason: PublishOutcome['reason'] = active
        ? 'active'
        : hash !== lastHash
          ? 'changed'
          : now.getTime() - lastWriteMs >= IDLE_REFRESH_MS ? 'refresh' : 'unchanged';
      if (reason === 'unchanged') return { wrote: false, reason };
      await deps.write({ _id: `${tenantId}:${host}`, tenantId, host, publishedAt: now, hash, active, live });
      lastHash = hash;
      lastWriteMs = now.getTime();
      return { wrote: true, reason };
    } catch (err) {
      log.warn({ err }, 'swarm_live snapshot publish failed');
      return { wrote: false, reason: 'error' };
    } finally {
      running = false;
    }
  }

  return { tick };
}

// ── Lifecycle ─────────────────────────────────────────────────

let intervalId: ReturnType<typeof setInterval> | null = null;

async function ensureTtlIndex(): Promise<void> {
  try {
    await mongoose.connection
      .collection(SNAPSHOT_COLLECTION)
      .createIndex({ publishedAt: 1 }, { expireAfterSeconds: SNAPSHOT_TTL_S, name: 'publishedAt_ttl' });
  } catch (err) {
    log.warn({ err }, 'swarm_live_snapshots TTL index not created');
  }
}

export function startSwarmLivePublisher(
  intervalMs: number = Number(process.env.SWARM_LIVE_PUBLISH_INTERVAL_MS) || DEFAULT_PUBLISH_INTERVAL_MS,
): void {
  if (intervalId) {
    log.warn('Swarm live publisher already running');
    return;
  }
  const publisher = createPublisher();
  log.info({ intervalMs, host: publisherHost() }, 'Starting swarm live publisher');
  let indexed = false;
  const run = () => {
    if (!indexed && isConnected()) {
      indexed = true;
      void ensureTtlIndex();
    }
    void publisher.tick();
  };
  run();
  intervalId = setInterval(run, intervalMs);
  intervalId.unref?.();
}

export function stopSwarmLivePublisher(): void {
  if (intervalId) {
    clearInterval(intervalId);
    intervalId = null;
    log.info('Swarm live publisher stopped');
  }
}
