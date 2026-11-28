/**
 * Workstreams — the Mongo half. Thin on purpose: load the doc(s), hand them to
 * workstreams/logic.ts (which owns every decision), save with an optimistic
 * `rev` check, and audit the write. Tenant-scoped through shared/scoped-query.
 *
 * Writes:
 *  - upsertWorkstream — a lane (or the coordinator seeding) says it better:
 *    title / stage / plain status / next / waiting-on-you / links.
 *  - touchWorkstream  — auto-capture: a hook or a gateway tool reports a raw
 *    event; the stream is matched (id → ref → repo + similar title) or created,
 *    and the writer turns the event into the card's plain sentence.
 * Reads: listWorkstreams (cards, no Details) and getWorkstream (everything).
 */
import { randomBytes } from 'node:crypto';
import { WorkstreamModel, isConnected } from '../shared/db.js';
import type { IWorkstream } from '../shared/db.js';
import { scopedFind, scopedFindOne, scopedFindOneAndUpdate } from '../shared/scoped-query.js';
import { recordAuditEvent, type AuditActor } from '../core/audit-log.js';
import { createChildLogger } from '../shared/logger.js';
import { noticesForStreamChange, notifyOperator } from '../notifications/operator.js';
import { rewordWithModel, titleWithModel, wantsModel, wantsModelTitle, type Completer } from './model-writer.js';
import {
  applyTouch,
  applyUpsert,
  isPayloadTitle,
  isStage,
  matchStream,
  newStream,
  templateWriter,
  slugifyTitle,
  type CaptureEvent,
  type UpsertInput,
  type WorkstreamStage,
  type WorkstreamState,
} from './logic.js';

const log = createChildLogger({ module: 'workstream-store' });

const SAVE_ATTEMPTS = 3;
/** Finished streams stay on the board this long, then live in the Done filter (operator pick). */
export const DONE_RETENTION_DAYS = 30;
const CANDIDATE_LIMIT = 300;

export class WorkstreamError extends Error {
  constructor(message: string, readonly code: 'INVALID' | 'NOT_FOUND' | 'CONFLICT' | 'UNAVAILABLE') {
    super(message);
    this.name = 'WorkstreamError';
  }
}

function requireDb(): void {
  if (!isConnected() || !WorkstreamModel) throw new WorkstreamError('MongoDB not connected — workstreams unavailable', 'UNAVAILABLE');
}

type Doc = Pick<IWorkstream, 'streamId' | 'title' | 'repo' | 'ownerLane' | 'stage' | 'progress' | 'statusLine' | 'nextStep' | 'waitingOnOperator' | 'links' | 'refs' | 'history' | 'details' | 'rev' | 'updatedBy'> & {
  createdAt?: Date | string;
  updatedAt?: Date | string;
};

function iso(d: Date | string | undefined): string {
  if (!d) return new Date(0).toISOString();
  return typeof d === 'string' ? d : d.toISOString();
}

function toState(d: Doc): WorkstreamState {
  return {
    streamId: d.streamId,
    title: d.title,
    repo: d.repo ?? undefined,
    ownerLane: d.ownerLane ?? undefined,
    stage: isStage(d.stage) ? d.stage : 'idea',
    progress: d.progress ?? undefined,
    statusLine: d.statusLine ?? undefined,
    nextStep: d.nextStep ?? undefined,
    waitingOnOperator: d.waitingOnOperator ?? [],
    links: d.links ?? [],
    refs: d.refs ?? [],
    // Stored as plain strings; unknown stages from older writers read as 'idea'.
    history: (d.history ?? []).map((h) => ({ ...h, stage: isStage(h.stage) ? h.stage : 'idea' })),
    details: (d.details ?? []) as WorkstreamState['details'],
    updatedAt: iso(d.updatedAt),
    updatedBy: d.updatedBy ?? undefined,
    createdAt: iso(d.createdAt),
  };
}

/** Fields written back ($set) — everything but identity/timestamps. */
function persisted(s: WorkstreamState) {
  return {
    title: s.title,
    repo: s.repo,
    ownerLane: s.ownerLane,
    stage: s.stage,
    progress: s.progress,
    statusLine: s.statusLine,
    nextStep: s.nextStep,
    waitingOnOperator: s.waitingOnOperator,
    links: s.links,
    refs: s.refs,
    history: s.history,
    details: s.details,
    updatedBy: s.updatedBy,
  };
}

function newId(title: string): string {
  return `${slugifyTitle(title)}-${randomBytes(2).toString('hex')}`;
}

/** Card view — what the app lists (no Details, last 3 timeline entries). */
export interface WorkstreamCard extends Omit<WorkstreamState, 'details' | 'history' | 'refs'> {
  recent: WorkstreamState['history'];
}

function toCard(s: WorkstreamState): WorkstreamCard {
  const { details: _d, history, refs: _r, ...rest } = s;
  return { ...rest, recent: history.slice(-3) };
}

/**
 * Save `next` over the doc at `rev` (or insert when `rev` is null). Returns
 * false on a lost race (someone saved in between) so the caller reloads.
 */
async function save(tenantId: string, next: WorkstreamState, rev: number | null): Promise<boolean> {
  if (rev === null) {
    const doc = await scopedFindOneAndUpdate(
      WorkstreamModel, tenantId,
      { streamId: next.streamId },
      { $setOnInsert: { streamId: next.streamId, rev: 0, ...persisted(next) } },
      { upsert: true, new: false },
    );
    // A doc that already existed means another writer created it first.
    return doc === null;
  }
  const doc = await scopedFindOneAndUpdate(
    WorkstreamModel, tenantId,
    { streamId: next.streamId, rev },
    { $set: persisted(next), $inc: { rev: 1 } },
    { new: true },
  );
  return doc !== null;
}

function audit(tenantId: string, actor: AuditActor | undefined, action: 'workstream.upsert' | 'workstream.touch', target: string, detail: Record<string, unknown>): void {
  if (!actor) return;
  recordAuditEvent({ tenantId, actor, action, target, detail });
}

// ── reads ────────────────────────────────────────────────────────────────────

export interface ListOptions {
  stage?: WorkstreamStage;
  repo?: string;
  /** Include done streams (default: only those finished in the last `doneDays`, 30). */
  includeDone?: boolean;
  doneDays?: number;
  limit?: number;
}

export async function listWorkstreams(tenantId: string, opts: ListOptions = {}): Promise<{ streams: WorkstreamCard[]; waitingCount: number }> {
  requireDb();
  const filter: Record<string, unknown> = {};
  if (opts.stage) filter.stage = opts.stage;
  if (opts.repo) filter.repo = opts.repo;
  if (!opts.stage && !opts.includeDone) {
    const since = new Date(Date.now() - (opts.doneDays ?? DONE_RETENTION_DAYS) * 86_400_000);
    filter.$or = [{ stage: { $ne: 'done' } }, { updatedAt: { $gte: since } }];
  }
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 300);
  const docs = (await scopedFind(WorkstreamModel, tenantId, filter).sort({ updatedAt: -1 }).limit(limit).lean()) as unknown as Doc[];
  const streams = docs.map((d) => toCard(toState(d)));
  return { streams, waitingCount: streams.reduce((n, s) => n + s.waitingOnOperator.length, 0) };
}

export async function getWorkstream(tenantId: string, streamId: string): Promise<WorkstreamState> {
  requireDb();
  const doc = (await scopedFindOne(WorkstreamModel, tenantId, { streamId }).lean()) as unknown as Doc | null;
  if (!doc) throw new WorkstreamError(`No workstream ${streamId}`, 'NOT_FOUND');
  return toState(doc);
}

// ── writes ───────────────────────────────────────────────────────────────────

async function loadCandidates(tenantId: string, q: { repo?: string; refs?: string[] }): Promise<Array<{ state: WorkstreamState; rev: number }>> {
  // No repo: every card is a candidate (matchStream applies the strict any-repo rule).
  const or: Record<string, unknown>[] = [{ repo: q.repo ?? null }];
  if (q.refs?.length) or.push({ refs: { $in: q.refs } });
  const docs = (await scopedFind(WorkstreamModel, tenantId, q.repo ? { $or: or } : {}).sort({ updatedAt: -1 }).limit(CANDIDATE_LIMIT).lean()) as unknown as Doc[];
  return docs.map((d) => ({ state: toState(d), rev: d.rev ?? 0 }));
}

/**
 * A lane or the coordinator sets a stream's card. With `streamId` it targets
 * that stream (creating it when `title` is given and it doesn't exist);
 * without, it matches by refs / repo + title, else creates.
 */
export async function upsertWorkstream(tenantId: string, input: UpsertInput, actor?: AuditActor): Promise<{ stream: WorkstreamState; created: boolean }> {
  requireDb();
  if (input.stage !== undefined && !isStage(input.stage)) throw new WorkstreamError(`Unknown stage "${String(input.stage)}"`, 'INVALID');
  if (!input.streamId && !input.title) throw new WorkstreamError('streamId or title is required', 'INVALID');
  if (isPayloadTitle(input.title)) throw new WorkstreamError('title looks like a hook payload, not a piece of work', 'INVALID');
  for (let attempt = 0; attempt < SAVE_ATTEMPTS; attempt++) {
    const at = new Date().toISOString();
    let current: { state: WorkstreamState; rev: number } | null = null;
    if (input.streamId) {
      const doc = (await scopedFindOne(WorkstreamModel, tenantId, { streamId: input.streamId }).lean()) as unknown as Doc | null;
      if (doc) current = { state: toState(doc), rev: doc.rev ?? 0 };
      else if (!input.title) throw new WorkstreamError(`No workstream ${input.streamId}`, 'NOT_FOUND');
    } else {
      const cands = await loadCandidates(tenantId, { repo: input.repo, refs: input.refs });
      const hit = matchStream(cands.map((c) => c.state), { refs: input.refs, repo: input.repo, title: input.title });
      if (hit) current = cands.find((c) => c.state.streamId === hit.stream.streamId) ?? null;
    }
    const base = current?.state ?? newStream(input.streamId ?? newId(input.title!), input.title!, at, actor?.userId);
    const next = applyUpsert(base, input, at, input.ownerLane ?? actor?.userId);
    if (await save(tenantId, next, current ? current.rev : null)) {
      audit(tenantId, actor, 'workstream.upsert', next.streamId, { created: !current, stage: next.stage });
      for (const n of noticesForStreamChange(current?.state ?? null, next)) notifyOperator(tenantId, n);
      return { stream: next, created: !current };
    }
    log.debug({ streamId: next.streamId, attempt }, 'workstream upsert lost a race — reloading');
  }
  throw new WorkstreamError('Workstream changed concurrently; try again', 'CONFLICT');
}

/**
 * Auto-capture: put a raw event on the right stream (matched, or new), worded
 * by the configured writer. Returns the stream and how it was matched — or
 * null when `createIfMissing` is false and nothing matched (attach-only
 * captures such as a queued backlog task never create a card).
 */
export async function touchWorkstream(
  tenantId: string,
  event: CaptureEvent,
  actor?: AuditActor,
  env: NodeJS.ProcessEnv = process.env,
  opts: { createIfMissing?: boolean } = {},
  completer?: Completer,
): Promise<{ stream: WorkstreamState; created: boolean; matchedBy?: 'id' | 'ref' | 'title' } | null> {
  requireDb();
  if (!event.title?.trim() && !event.streamId) throw new WorkstreamError('title or streamId is required', 'INVALID');
  if (isPayloadTitle(event.title)) throw new WorkstreamError('title looks like a hook payload, not a piece of work', 'INVALID');
  for (let attempt = 0; attempt < SAVE_ATTEMPTS; attempt++) {
    const at = event.at ?? new Date().toISOString();
    let current: { state: WorkstreamState; rev: number } | null = null;
    let matchedBy: 'id' | 'ref' | 'title' | undefined;
    if (event.streamId) {
      const doc = (await scopedFindOne(WorkstreamModel, tenantId, { streamId: event.streamId }).lean()) as unknown as Doc | null;
      if (doc) {
        current = { state: toState(doc), rev: doc.rev ?? 0 };
        matchedBy = 'id';
      }
    }
    if (!current) {
      const cands = await loadCandidates(tenantId, { repo: event.repo, refs: event.refs });
      const hit = matchStream(cands.map((c) => c.state), { refs: event.refs, repo: event.repo, title: event.title });
      if (hit) {
        current = cands.find((c) => c.state.streamId === hit.stream.streamId) ?? null;
        matchedBy = hit.reason;
      }
    }
    if (!current && opts.createIfMissing === false) return null;
    // A new card from a session's first prompt gets a short plain title from the
    // cheap model (the hook already sent a trimmed first clause as the fallback).
    let title = event.title;
    if (!current && wantsModelTitle(event, env)) title = (await titleWithModel(event, completer)) ?? event.title;
    const base = current?.state ?? { ...newStream(event.streamId ?? newId(title), title, at, event.lane), repo: event.repo };
    // Templates word every event; with WORKSTREAM_WRITER=model the cheap model
    // rewords free-text results into a plain sentence (model-writer.ts),
    // falling back to the template line on any doubt.
    let written = templateWriter(event, base.stage);
    if (wantsModel(event, env)) written = await rewordWithModel(event, written, completer);
    const next = applyTouch(base, event, () => written, at);
    if (await save(tenantId, next, current ? current.rev : null)) {
      audit(tenantId, actor, 'workstream.touch', next.streamId, { source: event.source, created: !current, matchedBy });
      for (const n of noticesForStreamChange(current?.state ?? null, next)) notifyOperator(tenantId, n);
      return { stream: next, created: !current, ...(matchedBy ? { matchedBy } : {}) };
    }
    log.debug({ streamId: next.streamId, attempt }, 'workstream touch lost a race — reloading');
  }
  throw new WorkstreamError('Workstream changed concurrently; try again', 'CONFLICT');
}
