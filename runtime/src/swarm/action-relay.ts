// action-relay.ts — the gateway half of the hosted Control Room's command relay
// (operator approval 2026-10-28). The hosted dashboard (Vercel) can't reach a
// Mac's gateway, so an operator action there is QUEUED in Atlas
// (`swarm_action_requests`) and the target host's gateway picks it up here,
// runs it through the same audited swarm_action as a local click, and writes
// the result back for the page to show.
//
//   queued ──claim (atomic, host match, unexpired)──▶ running ──▶ done | refused
//   queued ──past expiresAt──▶ expired        running ──past STUCK_MS──▶ failed
//
// Safety rules, all enforced HERE as well as on the dashboard:
//  - allowlist: tell, ack, release_claim, stop_swarm (handoff/merge never relay);
//    any other verb is refused and audited, never run;
//  - one-shot: only a `queued` doc can be claimed, by one findOneAndUpdate, and
//    a result is written only onto the same `running` doc — no replays;
//  - expiry: a request not claimed before expiresAt (2 min) is never run;
//  - default tenant only, like the swarm_live snapshot the page acted on;
//  - audited as `swarm.action` with detail {via:'relay', requestId}; the actor
//    is role operator / via operator, and `operator` is the dashboard's
//    verified sign-in name.
// A doc stuck `running` (gateway died mid-action) is marked `failed`, never
// re-run: the operator checks the swarm and tries again.
// Disable with SWARM_RELAY_DISABLED=1; poll interval SWARM_RELAY_INTERVAL_MS.
import mongoose from 'mongoose';
import { runSwarmAction, type SwarmActionResult } from './operator-actions.js';
import { publisherHost } from './live-publisher.js';
import { recordAuditEvent, type AuditActor } from '../core/audit-log.js';
import { isConnected } from '../shared/db.js';
import { getConfig } from '../shared/config.js';
import { createChildLogger } from '../shared/logger.js';

const log = createChildLogger({ module: 'swarm-action-relay' });

export const RELAY_COLLECTION = 'swarm_action_requests';
export const RELAY_VERBS = ['tell', 'ack', 'release_claim', 'stop_swarm'] as const;
export type RelayVerb = (typeof RELAY_VERBS)[number];
export const DEFAULT_RELAY_INTERVAL_MS = 2_000;
/** A claimed request still `running` after this is marked failed (never re-run). */
export const STUCK_MS = 5 * 60_000;
/** At most this many requests per tick, so one burst can't monopolise the gateway. */
export const MAX_PER_TICK = 10;
/** Docs disappear a day after they were requested. */
export const RELAY_TTL_S = 86_400;

export type RelayStatus = 'queued' | 'running' | 'done' | 'refused' | 'expired' | 'failed';

export interface RelayRequest {
  _id: string;
  tenantId: string;
  targetHost: string;
  verb: string;
  args: Record<string, unknown>;
  operator: string;
  status: RelayStatus;
  requestedAt: Date;
  expiresAt: Date;
  claimedAt?: Date;
  claimedBy?: string;
  finishedAt?: Date;
  result?: SwarmActionResult;
}

/** The store, injectable so claim races and expiry are tested without Mongo. */
export interface RelayStore {
  /** Atomically flip ONE queued, unexpired request for this host to running. */
  claimNext(q: { tenantId: string; host: string; now: Date; claimedBy: string }): Promise<RelayRequest | null>;
  /** Write the outcome onto a request that is still `running`; false if it isn't. */
  finish(id: string, status: 'done' | 'refused' | 'failed', result: SwarmActionResult, now: Date): Promise<boolean>;
  /** queued past expiresAt → expired; running past stuckBefore → failed. */
  sweep(q: { tenantId: string; host: string; now: Date; stuckBefore: Date }): Promise<{ expired: number; failed: number }>;
}

export interface RelayDeps {
  store: RelayStore;
  run: typeof runSwarmAction;
  audit: typeof recordAuditEvent;
  connected: () => boolean;
  tenantId: () => string;
  host: () => string;
  now: () => Date;
}

const RELAY_ACTOR: AuditActor = { role: 'operator', via: 'operator' };

export function isRelayVerb(v: unknown): v is RelayVerb {
  return typeof v === 'string' && (RELAY_VERBS as readonly string[]).includes(v);
}

export const mongoRelayStore: RelayStore = {
  async claimNext({ tenantId, host, now, claimedBy }) {
    const col = mongoose.connection.collection<RelayRequest>(RELAY_COLLECTION);
    const doc = await col.findOneAndUpdate(
      { tenantId, targetHost: host, status: 'queued', expiresAt: { $gt: now } },
      { $set: { status: 'running', claimedAt: now, claimedBy } },
      { sort: { requestedAt: 1 }, returnDocument: 'after' },
    );
    return (doc as RelayRequest | null) ?? null;
  },
  async finish(id, status, result, now) {
    const col = mongoose.connection.collection<RelayRequest>(RELAY_COLLECTION);
    const r = await col.updateOne({ _id: id, status: 'running' }, { $set: { status, result, finishedAt: now } });
    return r.modifiedCount === 1;
  },
  async sweep({ tenantId, host, now, stuckBefore }) {
    const col = mongoose.connection.collection<RelayRequest>(RELAY_COLLECTION);
    const expired = await col.updateMany(
      { tenantId, targetHost: host, status: 'queued', expiresAt: { $lte: now } },
      { $set: { status: 'expired', finishedAt: now } },
    );
    const failed = await col.updateMany(
      { tenantId, targetHost: host, status: 'running', claimedAt: { $lte: stuckBefore } },
      {
        $set: {
          status: 'failed', finishedAt: now,
          result: { ok: false, code: 'FAILED', error: 'The gateway stopped mid-action. Check the swarm before trying again.' },
        },
      },
    );
    return { expired: expired.modifiedCount, failed: failed.modifiedCount };
  },
};

const defaultDeps: RelayDeps = {
  store: mongoRelayStore,
  run: runSwarmAction,
  audit: recordAuditEvent,
  connected: () => isConnected(),
  tenantId: () => getConfig().tenancy.defaultTenantId,
  host: publisherHost,
  now: () => new Date(),
};

/** Run one claimed request: allowlist re-check, then the audited swarm_action. */
export async function processRequest(req: RelayRequest, deps: RelayDeps): Promise<RelayStatus> {
  const meta = { via: 'relay', requestId: req._id };
  let result: SwarmActionResult;
  if (!isRelayVerb(req.verb)) {
    const error = `${req.verb || 'this action'} can't run from the hosted dashboard. Relayed actions: ${RELAY_VERBS.join(', ')}.`;
    deps.audit({
      tenantId: req.tenantId, actor: RELAY_ACTOR, action: 'swarm.action',
      detail: { verb: req.verb, operator: req.operator, outcome: 'not_relayed', error, ...meta },
    });
    result = { ok: false, verb: req.verb, error, code: 'INVALID' };
  } else {
    // Args come from Atlas: take only the verb's own fields, and verb/operator
    // from the request itself, so a doc can't smuggle anything else in.
    const a = req.args ?? {};
    const args: Record<string, unknown> = { verb: req.verb, operator: req.operator };
    for (const k of ['to', 'message', 'messageId', 'key', 'holder', 'swarmId', 'reason', 'confirm'] as const) {
      if (a[k] !== undefined) args[k] = a[k];
    }
    result = await deps.run(req.tenantId, args, RELAY_ACTOR, undefined, meta);
  }
  const status = result.ok ? 'done' : 'refused';
  const wrote = await deps.store.finish(req._id, status, result, deps.now());
  if (!wrote) log.warn({ requestId: req._id }, 'relay result not written: request is no longer running');
  return status;
}

/**
 * One relay pass for this host: sweep expired/stuck docs, then claim and run
 * up to MAX_PER_TICK queued requests in order. Re-entrancy guarded.
 */
export function createRelay(deps: RelayDeps = defaultDeps) {
  let running = false;
  async function tick(): Promise<{ processed: number; skipped?: 'disconnected' | 'busy' | 'error' }> {
    if (!deps.connected()) return { processed: 0, skipped: 'disconnected' };
    if (running) return { processed: 0, skipped: 'busy' };
    running = true;
    let processed = 0;
    try {
      const tenantId = deps.tenantId();
      const host = deps.host();
      const now = deps.now();
      await deps.store.sweep({ tenantId, host, now, stuckBefore: new Date(now.getTime() - STUCK_MS) });
      const claimedBy = `${host}/gateway/${process.pid}`;
      while (processed < MAX_PER_TICK) {
        const req = await deps.store.claimNext({ tenantId, host, now: deps.now(), claimedBy });
        if (!req) break;
        await processRequest(req, deps);
        processed += 1;
      }
      return { processed };
    } catch (err) {
      log.warn({ err }, 'swarm action relay tick failed');
      return { processed, skipped: 'error' };
    } finally {
      running = false;
    }
  }
  return { tick };
}

// ── Lifecycle ─────────────────────────────────────────────────

let intervalId: ReturnType<typeof setInterval> | null = null;

async function ensureIndexes(): Promise<void> {
  try {
    const col = mongoose.connection.collection(RELAY_COLLECTION);
    await col.createIndex({ tenantId: 1, targetHost: 1, status: 1, requestedAt: 1 }, { name: 'relay_claim' });
    await col.createIndex({ operator: 1, requestedAt: -1 }, { name: 'relay_rate' });
    await col.createIndex({ requestedAt: 1 }, { expireAfterSeconds: RELAY_TTL_S, name: 'requestedAt_ttl' });
  } catch (err) {
    log.warn({ err }, 'swarm_action_requests indexes not created');
  }
}

export function startSwarmActionRelay(
  intervalMs: number = Number(process.env.SWARM_RELAY_INTERVAL_MS) || DEFAULT_RELAY_INTERVAL_MS,
): void {
  if (intervalId) {
    log.warn('Swarm action relay already running');
    return;
  }
  const relay = createRelay();
  log.info({ intervalMs, host: publisherHost() }, 'Starting swarm action relay');
  let indexed = false;
  const run = () => {
    if (!indexed && isConnected()) {
      indexed = true;
      void ensureIndexes();
    }
    void relay.tick();
  };
  intervalId = setInterval(run, intervalMs);
  intervalId.unref?.();
}

export function stopSwarmActionRelay(): void {
  if (intervalId) {
    clearInterval(intervalId);
    intervalId = null;
    log.info('Swarm action relay stopped');
  }
}
