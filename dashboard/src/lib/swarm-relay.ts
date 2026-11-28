// Swarm action relay — the dashboard half (operator approval 2026-10-28).
//
// On the hosted app there is no gateway to call, so an operator action from
// the Control Room is QUEUED in Atlas `swarm_action_requests` for the Mac whose
// fresh snapshot the page is showing. That Mac's gateway claims it, runs it
// through the audited swarm_action and writes the result back
// (runtime/src/swarm/action-relay.ts). POST /api/swarm/action queues and waits
// a few seconds for the result; GET /api/swarm/relay/<id> reports it after.
//
// The gateway re-checks everything that matters (allowlist, expiry, one-shot,
// argument validation); this side adds the operator check (the route), the
// per-operator rate limit, and expiry-on-read so the page never shows a
// request as queued forever. Server-side only.
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { connectDB } from '@/lib/db';
import type { RelayStatus, RelayView, SwarmActionResult } from '@/lib/swarm-control';

export const RELAY_COLLECTION = 'swarm_action_requests';
export { RELAY_VERBS } from '@/lib/swarm-control';
/** A request the gateway hasn't claimed by then is never run. */
export const RELAY_EXPIRES_MS = 2 * 60_000;
/** Per operator, across every Vercel instance (counted in Atlas). */
export const RELAY_RATE_LIMIT = 10;
export const RELAY_RATE_WINDOW_MS = 60_000;
/** How long POST /api/swarm/action waits for the result before answering "queued". */
export const RELAY_WAIT_MS = 8_000;
const POLL_MS = 500;

const FORWARDED = ['to', 'message', 'messageId', 'key', 'holder', 'swarmId', 'reason', 'confirm'] as const;
const TERMINAL: RelayStatus[] = ['done', 'refused', 'expired', 'failed'];

export interface RelayDoc {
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
  finishedAt?: Date;
  result?: SwarmActionResult;
}

export class RelayRateLimited extends Error {}

/** Pure: the page-facing view of one request, expiry applied as of `now`. */
export function relayView(d: RelayDoc, now: Date = new Date()): RelayView {
  const expired = d.status === 'queued' && new Date(d.expiresAt).getTime() <= now.getTime();
  const status: RelayStatus = expired ? 'expired' : d.status;
  const host = d.targetHost;
  const message: Record<RelayStatus, string> = {
    queued: `Queued for ${host}. Waiting for its gateway to pick it up.`,
    running: `Running on ${host}.`,
    done: `Done on ${host}.`,
    refused: d.result && !d.result.ok ? d.result.error : `${host} refused it.`,
    expired: `Expired: ${host}’s gateway didn’t pick it up within 2 minutes, so nothing was done.`,
    failed: d.result && !d.result.ok ? d.result.error : `${host}’s gateway stopped mid-action. Check the swarm before trying again.`,
  };
  return {
    requestId: d._id,
    status,
    host,
    verb: d.verb,
    requestedAt: new Date(d.requestedAt).toISOString(),
    expiresAt: new Date(d.expiresAt).toISOString(),
    ...(d.finishedAt ? { finishedAt: new Date(d.finishedAt).toISOString() } : {}),
    ...(d.result ? { result: d.result } : {}),
    message: message[status],
  };
}

export const isTerminal = (s: RelayStatus) => TERMINAL.includes(s);

async function collection() {
  await connectDB();
  const db = mongoose.connection.db;
  if (!db) throw new Error('no database connection');
  return db.collection<RelayDoc>(RELAY_COLLECTION);
}

/** Queue one action for `host`. Throws RelayRateLimited past the per-operator limit. */
export async function queueRelay(
  tenantId: string, operator: string, host: string, verb: string, body: Record<string, unknown>, now: Date = new Date(),
): Promise<RelayDoc> {
  const col = await collection();
  const recent = await col.countDocuments({ operator, requestedAt: { $gt: new Date(now.getTime() - RELAY_RATE_WINDOW_MS) } });
  if (recent >= RELAY_RATE_LIMIT) {
    throw new RelayRateLimited(`Slow down: at most ${RELAY_RATE_LIMIT} hosted actions a minute. Nothing was queued.`);
  }
  const args: Record<string, unknown> = {};
  for (const k of FORWARDED) if (body[k] !== undefined) args[k] = body[k];
  const doc: RelayDoc = {
    _id: `relay-${randomUUID()}`, tenantId, targetHost: host, verb, args, operator,
    status: 'queued', requestedAt: now, expiresAt: new Date(now.getTime() + RELAY_EXPIRES_MS),
  };
  await col.insertOne(doc);
  return doc;
}

/** Read one request (tenant-scoped); a queued one past expiresAt is marked expired. */
export async function readRelay(tenantId: string, requestId: string, now: Date = new Date()): Promise<RelayView | null> {
  const col = await collection();
  const d = await col.findOne({ _id: requestId, tenantId });
  if (!d) return null;
  if (d.status === 'queued' && new Date(d.expiresAt).getTime() <= now.getTime()) {
    // Atomic: only a still-queued doc flips, so a gateway that claimed it in
    // this instant keeps it (it claims only unexpired docs anyway).
    await col.updateOne({ _id: requestId, status: 'queued' }, { $set: { status: 'expired', finishedAt: now } });
  }
  return relayView(d, now);
}

/** Poll until the request finishes or `waitMs` passes; returns the last view. */
export async function waitForRelay(
  tenantId: string, requestId: string, waitMs: number = RELAY_WAIT_MS,
  read: typeof readRelay = readRelay, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<RelayView | null> {
  const deadline = Date.now() + waitMs;
  let view = await read(tenantId, requestId);
  while (view && !isTerminal(view.status) && Date.now() < deadline) {
    await sleep(POLL_MS);
    view = await read(tenantId, requestId);
  }
  return view;
}
