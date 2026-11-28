import type { Model, Query, Schema } from 'mongoose';

// ── Read-side DB failover state (MONGO_MIRROR.md follow-up) ──────────────
// When the primary (Atlas) is unreachable at boot AND the operator opted in
// with MYAI_DB_FAILOVER=local, connectDB() falls back to the warm local
// mirror kept by `myai mirror`. The 2026-07-04 split-brain lesson is the
// design constraint here: the gateway must NEVER silently serve stale local
// data as if it were canonical. So failover is (a) opt-in only, (b) loudly
// logged, (c) surfaced on /health/deep + the dashboard health panel, and
// (d) READ-ONLY — the guard plugin below rejects every mongoose write while
// failover is active, so nothing written to the mirror can later diverge
// from Atlas.

export interface DbFailoverState {
  /** True while the gateway is serving reads from the local mirror. */
  active: boolean;
  mode: 'local';
  /** Redacted host of the primary URI that failed (no credentials). */
  primaryUriHost?: string;
  /** Redacted host of the mirror actually connected to. */
  failoverUriHost?: string;
  /** Primary connection error that triggered the failover. */
  reason?: string;
  /** ISO timestamp the failover activated. */
  activatedAt?: string;
}

let state: DbFailoverState = { active: false, mode: 'local' };

export function getDbFailoverState(): DbFailoverState {
  return { ...state };
}

export function activateDbFailover(info: {
  primaryUriHost: string;
  failoverUriHost: string;
  reason: string;
}): void {
  state = {
    active: true,
    mode: 'local',
    primaryUriHost: info.primaryUriHost,
    failoverUriHost: info.failoverUriHost,
    reason: info.reason,
    activatedAt: new Date().toISOString(),
  };
}

/** Clear failover state (tests + a future reconnect-to-primary path). */
export function resetDbFailover(): void {
  state = { active: false, mode: 'local' };
  writable = new Set();
  journalSink = null;
}

// ── Writable allowlist + replay journal (2026-11-02) ─────────────────────
// An office firewall that blocks outbound TCP 27017 left every lane on one
// Mac read-only for days, mail included. MYAI_DB_FAILOVER_WRITABLE names the
// collections (e.g. "mailbox_messages,tasks") that stay WRITABLE during
// failover; everything else is still rejected. Each allowed write is
// journalled (FAILOVER_JOURNAL_COLLECTION in the local DB) so it can be
// replayed to Atlas once the primary is back — RUNBOOK mode 3b.

export const FAILOVER_JOURNAL_COLLECTION = 'failover_journal';

export interface FailoverJournalEntry {
  at: Date;
  collection: string;
  op: string;
  /** `_id`s for document saves. */
  ids?: unknown[];
  /** The query filter for update/delete ops. */
  filter?: unknown;
}

let writable = new Set<string>();
let journalSink: ((e: FailoverJournalEntry) => void) | null = null;

export function setFailoverWritableCollections(names: Iterable<string>): void {
  writable = new Set([...names].map((n) => n.trim().toLowerCase()).filter(Boolean));
}

export function getFailoverWritableCollections(): string[] {
  return [...writable].sort();
}

/** Where allowed failover writes are recorded (db.ts wires a raw-driver insert). */
export function setFailoverJournalSink(sink: ((e: FailoverJournalEntry) => void) | null): void {
  journalSink = sink;
}

function isWritable(collection: string | undefined): boolean {
  return !!collection && writable.has(collection.toLowerCase());
}

function journal(entry: Omit<FailoverJournalEntry, 'at'>): void {
  try {
    journalSink?.({ at: new Date(), ...entry });
  } catch {
    // best-effort: a journal failure must not fail the write it records
  }
}

// ── Read-only enforcement ────────────────────────────────────────────────

export class DbReadOnlyError extends Error {
  constructor(op: string) {
    super(
      `DB write '${op}' rejected: gateway is in READ-ONLY failover to the local mirror ` +
        `(MYAI_DB_FAILOVER=local, primary unreachable). Writes are blocked so the mirror ` +
        `never diverges from Atlas — restore the primary and restart to resume writes.`,
    );
    this.name = 'DbReadOnlyError';
  }
}

/** Throw when a write is attempted while read-only failover is active.
 *  Exported for non-middleware write paths (e.g. Model.bulkWrite, which
 *  mongoose middleware does not intercept). */
export function assertDbWritable(op: string): void {
  if (state.active) throw new DbReadOnlyError(op);
}

// Every mongoose write entry point that query/document middleware can
// intercept. Model.bulkWrite and raw driver calls bypass middleware — call
// assertDbWritable() explicitly on those paths.
const WRITE_QUERY_OPS = [
  'updateOne',
  'updateMany',
  'deleteOne',
  'deleteMany',
  'findOneAndUpdate',
  'findOneAndDelete',
  'findOneAndReplace',
  'replaceOne',
] as const;

/**
 * Global mongoose plugin (registered in connectDB before models compile):
 * a no-op while failover is inactive; while it is, rejects every write
 * except to the writable allowlist, and journals those.
 */
export function readOnlyGuardPlugin(schema: Schema): void {
  schema.pre('save', function (next) {
    if (!state.active) return next();
    const collection = (this.constructor as Model<unknown>).collection?.name;
    if (!isWritable(collection)) return next(new DbReadOnlyError('save'));
    journal({ collection: collection as string, op: 'save', ids: [this._id] });
    next();
  });
  schema.pre('insertMany', function (this: Model<unknown>, next: (err?: Error) => void) {
    if (!state.active) return next();
    const collection = this.collection?.name;
    if (!isWritable(collection)) return next(new DbReadOnlyError('insertMany'));
    journal({ collection: collection as string, op: 'insertMany' });
    next();
  });
  for (const op of WRITE_QUERY_OPS) {
    schema.pre(op, function (this: Query<unknown, unknown>, next) {
      if (!state.active) return next();
      const collection = this.model?.collection?.name;
      if (!isWritable(collection)) return next(new DbReadOnlyError(op));
      journal({ collection: collection as string, op, filter: this.getFilter() });
      next();
    });
  }
}
