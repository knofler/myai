/**
 * Plans — the Mongo half (collection `plan_docs`). Thin like workstreams/store:
 * load, let plans/logic.ts decide, save with an optimistic `rev`, audit.
 * Tenant-scoped through shared/scoped-query.
 *
 * Writes:
 *  - upsertPlanDoc — a lane (or the coordinator) sets a plan: its body, phases,
 *    a mock's decision, the workstream it belongs to. Every field it sets is
 *    remembered in `appFields`, so a later file sync never overwrites it; a body
 *    set here makes the plan app-owned (the sync then leaves it alone).
 *  - syncPlanFiles — scripts/plans_sync.sh: one repo's plan files, manifest
 *    first (path + hash), bodies only for the ones that changed. Idempotent;
 *    a file that disappeared is archived, never deleted.
 * Reads: listPlanDocs (no bodies) and getPlanDoc (everything).
 */
import { PlanDocModel, isConnected } from '../shared/db.js';
import type { IPlanDoc } from '../shared/db.js';
import { scopedFind, scopedFindOne, scopedFindOneAndUpdate } from '../shared/scoped-query.js';
import { recordAuditEvent, type AuditActor } from '../core/audit-log.js';
import { createChildLogger } from '../shared/logger.js';
import { titleSimilarity } from '../workstreams/logic.js';
import { listWorkstreams } from '../workstreams/store.js';
import {
  BODY_CAP,
  HISTORY_CAP,
  PARSER_VERSION,
  PHASES_CAP,
  formatForPath,
  hashBody,
  isDecisionState,
  isFormat,
  isKind,
  isPhaseStatus,
  parsePlanFile,
  planIdForPath,
  phaseSummary,
  planStage,
  repoLabel,
  slug,
  summaryOf,
  type PlanDecision,
  type PlanFormat,
  type PlanKind,
  type PlanLink,
  type PlanPhase,
} from './logic.js';

const log = createChildLogger({ module: 'plan-doc-store' });

const SAVE_ATTEMPTS = 3;
const SYNC_FILES_CAP = 400;

export class PlanDocError extends Error {
  constructor(message: string, readonly code: 'INVALID' | 'NOT_FOUND' | 'CONFLICT' | 'UNAVAILABLE') {
    super(message);
    this.name = 'PlanDocError';
  }
}

function requireDb(): void {
  if (!isConnected() || !PlanDocModel) throw new PlanDocError('MongoDB not connected — plans unavailable', 'UNAVAILABLE');
}

export interface PlanDocState {
  planId: string;
  title: string;
  product: string;
  repo?: string;
  ownerLane?: string;
  kind: PlanKind;
  format: PlanFormat;
  summary?: string;
  body: string;
  truncated?: boolean;
  phases: PlanPhase[];
  decision?: PlanDecision;
  links: PlanLink[];
  workstreamId?: string;
  source: 'file' | 'app';
  path?: string;
  hash?: string;
  parserVersion?: number;
  appFields: string[];
  archived: boolean;
  history: Array<{ at: string; text: string; by?: string }>;
  updatedBy?: string;
  createdAt: string;
  updatedAt: string;
}

/** What the index lists: no body, plus the computed stage and phase line. */
export interface PlanDocCard extends Omit<PlanDocState, 'body' | 'history' | 'appFields' | 'hash' | 'parserVersion'> {
  stage: ReturnType<typeof planStage>;
  progress?: string;
}

type Doc = Partial<Omit<IPlanDoc, 'createdAt' | 'updatedAt'>> & { planId: string; title: string; rev?: number; createdAt?: Date | string; updatedAt?: Date | string };

const iso = (d: Date | string | undefined) => (!d ? new Date(0).toISOString() : typeof d === 'string' ? d : d.toISOString());

function toState(d: Doc): PlanDocState {
  return {
    planId: d.planId,
    title: d.title,
    product: d.product || repoLabel(d.repo),
    repo: d.repo ?? undefined,
    ownerLane: d.ownerLane ?? undefined,
    kind: isKind(d.kind) ? d.kind : 'plan',
    format: isFormat(d.format) ? d.format : 'md',
    summary: d.summary ?? undefined,
    body: d.body ?? '',
    truncated: d.truncated || undefined,
    phases: (d.phases ?? []).map((p) => ({ name: p.name, status: isPhaseStatus(p.status) ? p.status : 'later', ...(p.note ? { note: p.note } : {}) })),
    decision: d.decision && isDecisionState(d.decision.state) ? (d.decision as PlanDecision) : undefined,
    links: d.links ?? [],
    workstreamId: d.workstreamId ?? undefined,
    source: d.source === 'file' ? 'file' : 'app',
    path: d.path ?? undefined,
    hash: d.hash ?? undefined,
    parserVersion: d.parserVersion ?? undefined,
    appFields: d.appFields ?? [],
    archived: !!d.archived,
    history: d.history ?? [],
    updatedBy: d.updatedBy ?? undefined,
    createdAt: iso(d.createdAt),
    updatedAt: iso(d.updatedAt),
  };
}

function toCard(s: PlanDocState): PlanDocCard {
  const { body: _b, history: _h, appFields: _a, hash: _x, parserVersion: _p, ...rest } = s;
  return { ...rest, stage: planStage(s.phases, s.archived), progress: phaseSummary(s.phases) };
}

function persisted(s: PlanDocState) {
  const { planId: _id, createdAt: _c, updatedAt: _u, ...rest } = s;
  return rest;
}

async function save(tenantId: string, next: PlanDocState, rev: number | null): Promise<boolean> {
  if (rev === null) {
    const doc = await scopedFindOneAndUpdate(
      PlanDocModel, tenantId,
      { planId: next.planId },
      { $setOnInsert: { planId: next.planId, rev: 0, ...persisted(next) } },
      { upsert: true, new: false },
    );
    return doc === null;
  }
  const doc = await scopedFindOneAndUpdate(PlanDocModel, tenantId, { planId: next.planId, rev }, { $set: persisted(next), $inc: { rev: 1 } }, { new: true });
  return doc !== null;
}

function audit(tenantId: string, actor: AuditActor | undefined, action: 'plan_doc.upsert' | 'plan_doc.sync', target: string, detail: Record<string, unknown>): void {
  if (!actor) return;
  recordAuditEvent({ tenantId, actor, action, target, detail });
}

const pushHistory = (s: PlanDocState, at: string, text: string, by?: string) => {
  s.history = [...s.history, { at, text, ...(by ? { by } : {}) }].slice(-HISTORY_CAP);
};

function blank(planId: string, title: string, at: string): PlanDocState {
  return {
    planId, title, product: 'Other', kind: 'plan', format: 'md', body: '', phases: [], links: [],
    source: 'app', appFields: [], archived: false, history: [], createdAt: at, updatedAt: at,
  };
}

async function load(tenantId: string, planId: string): Promise<{ state: PlanDocState; rev: number } | null> {
  const doc = (await scopedFindOne(PlanDocModel, tenantId, { planId }).lean()) as unknown as Doc | null;
  return doc ? { state: toState(doc), rev: doc.rev ?? 0 } : null;
}

// ── reads ────────────────────────────────────────────────────────────────────

export interface ListPlanOptions {
  repo?: string;
  product?: string;
  kind?: PlanKind;
  workstreamId?: string;
  includeArchived?: boolean;
  limit?: number;
}

export async function listPlanDocs(tenantId: string, opts: ListPlanOptions = {}): Promise<{ plans: PlanDocCard[] }> {
  requireDb();
  const filter: Record<string, unknown> = {};
  if (opts.repo) filter.repo = opts.repo;
  if (opts.product) filter.product = opts.product;
  if (opts.kind) filter.kind = opts.kind;
  if (opts.workstreamId) filter.workstreamId = opts.workstreamId;
  if (!opts.includeArchived) filter.archived = { $ne: true };
  const limit = Math.min(Math.max(opts.limit ?? 300, 1), 500);
  const docs = (await scopedFind(PlanDocModel, tenantId, filter).select({ body: 0, history: 0 }).sort({ updatedAt: -1 }).limit(limit).lean()) as unknown as Doc[];
  return { plans: docs.map((d) => toCard(toState(d))) };
}

export async function getPlanDoc(tenantId: string, planId: string): Promise<PlanDocState> {
  requireDb();
  const hit = await load(tenantId, planId);
  if (!hit) throw new PlanDocError(`No plan ${planId}`, 'NOT_FOUND');
  return hit.state;
}

// ── lane writes ──────────────────────────────────────────────────────────────

export interface PlanDocInput {
  planId?: string;
  title?: string;
  product?: string;
  repo?: string;
  ownerLane?: string;
  kind?: string;
  format?: string;
  summary?: string;
  body?: string;
  phases?: Array<{ name: string; status: string; note?: string }>;
  decision?: { state: string; picks?: string; pickedAt?: string; note?: string } | null;
  links?: PlanLink[];
  workstreamId?: string | null;
  archived?: boolean;
  note?: string;
}

const APP_FIELDS = ['title', 'product', 'ownerLane', 'kind', 'summary', 'phases', 'decision', 'links', 'workstreamId'] as const;

export async function upsertPlanDoc(tenantId: string, input: PlanDocInput, actor?: AuditActor): Promise<{ plan: PlanDocCard; created: boolean }> {
  requireDb();
  if (!input.planId && !input.title?.trim()) throw new PlanDocError('planId or title is required', 'INVALID');
  if (input.kind !== undefined && !isKind(input.kind)) throw new PlanDocError(`Unknown kind "${input.kind}"`, 'INVALID');
  if (input.format !== undefined && !isFormat(input.format)) throw new PlanDocError(`Unknown format "${input.format}"`, 'INVALID');
  if (input.decision && !isDecisionState(input.decision.state)) throw new PlanDocError(`Unknown decision state "${input.decision.state}"`, 'INVALID');
  for (const p of input.phases ?? []) {
    if (!p?.name || !isPhaseStatus(p.status)) throw new PlanDocError('each phase needs a name and a status (done, doing, next, later)', 'INVALID');
  }
  if (input.body !== undefined && input.body.length > BODY_CAP) throw new PlanDocError(`body is over ${BODY_CAP} characters`, 'INVALID');
  const planId = input.planId ?? `${input.repo ? `${slug(input.repo)}--` : ''}${slug(input.title!)}`;
  const by = input.ownerLane ?? actor?.userId;

  for (let attempt = 0; attempt < SAVE_ATTEMPTS; attempt++) {
    const at = new Date().toISOString();
    const current = await load(tenantId, planId);
    if (!current && !input.title?.trim()) throw new PlanDocError(`No plan ${planId}`, 'NOT_FOUND');
    const next: PlanDocState = current ? { ...current.state } : blank(planId, input.title!.trim(), at);
    const touched = new Set(next.appFields);
    const changes: string[] = [];
    for (const f of APP_FIELDS) {
      if (input[f] === undefined) continue;
      touched.add(f);
      changes.push(f);
    }
    if (input.title !== undefined) next.title = input.title.trim().slice(0, 200);
    if (input.repo !== undefined) next.repo = input.repo || undefined;
    if (input.product !== undefined) next.product = input.product.trim().slice(0, 60) || repoLabel(next.repo);
    else if (!current) next.product = repoLabel(next.repo);
    if (input.ownerLane !== undefined) next.ownerLane = input.ownerLane || undefined;
    if (input.kind !== undefined) next.kind = input.kind as PlanKind;
    if (input.format !== undefined) next.format = input.format as PlanFormat;
    if (input.summary !== undefined) next.summary = input.summary.slice(0, 240) || undefined;
    if (input.phases !== undefined) next.phases = input.phases.slice(0, PHASES_CAP).map((p) => ({ name: p.name.slice(0, 160), status: p.status as PlanPhase['status'], ...(p.note ? { note: p.note.slice(0, 240) } : {}) }));
    if (input.decision !== undefined) next.decision = input.decision ? { ...(input.decision as PlanDecision), ...(input.decision.state === 'picked' && !input.decision.pickedAt ? { pickedAt: at } : {}) } : undefined;
    if (input.links !== undefined) next.links = input.links.filter((l) => l?.label).slice(0, 30);
    if (input.workstreamId !== undefined) next.workstreamId = input.workstreamId || undefined;
    if (input.archived !== undefined) next.archived = input.archived;
    if (input.body !== undefined) {
      next.body = input.body;
      next.hash = hashBody(input.body);
      next.source = 'app'; // the app owns it now; the file sync leaves it alone
      if (input.summary === undefined && !touched.has('summary')) next.summary = summaryOf(next.format, input.body);
      changes.push('body');
    }
    next.appFields = [...touched];
    next.updatedBy = by;
    const text = input.note ?? (current ? `Updated ${changes.join(', ') || 'the plan'}.` : 'Plan created in the app.');
    pushHistory(next, at, text, by);
    if (await save(tenantId, next, current ? current.rev : null)) {
      audit(tenantId, actor, 'plan_doc.upsert', planId, { created: !current, changes });
      return { plan: toCard(next), created: !current };
    }
    log.debug({ planId, attempt }, 'plan upsert lost a race — reloading');
  }
  throw new PlanDocError('Plan changed concurrently; try again', 'CONFLICT');
}

// ── file sync ────────────────────────────────────────────────────────────────

export interface SyncFile {
  path: string;
  hash: string;
  body?: string;
}

export interface SyncInput {
  repo: string;
  files: SyncFile[];
  /** The manifest is the repo's whole plan folder: plans whose file is gone get archived. */
  complete?: boolean;
  lane?: string;
}

export interface SyncResult {
  created: string[];
  updated: string[];
  unchanged: number;
  /** App-owned plans the files no longer drive. */
  skipped: string[];
  /** Paths whose body the caller must send (new or changed). */
  need: string[];
  archived: string[];
  linked: string[];
}

/** A workstream this plan is clearly about: exactly one open stream with a matching title. */
async function findWorkstream(tenantId: string, title: string, product: string): Promise<string | undefined> {
  try {
    const { streams } = await listWorkstreams(tenantId, { limit: 300 });
    const clean = (t: string) => t.replace(/\b(plan|mock|mockup|design|brief)\b/gi, ' ');
    const wanted = clean(title);
    const hits = streams.filter((s) => s.stage !== 'done' && (titleSimilarity(clean(s.title), wanted) >= 0.8 || (product !== 'myAI' && titleSimilarity(clean(s.title), product) >= 0.8 && titleSimilarity(clean(s.title), wanted) >= 0.5)));
    return hits.length === 1 ? hits[0].streamId : undefined;
  } catch {
    return undefined;
  }
}

export async function syncPlanFiles(tenantId: string, input: SyncInput, actor?: AuditActor): Promise<SyncResult> {
  requireDb();
  if (!input.repo?.trim()) throw new PlanDocError('repo is required', 'INVALID');
  if (!Array.isArray(input.files)) throw new PlanDocError('files is required', 'INVALID');
  if (input.files.length > SYNC_FILES_CAP) throw new PlanDocError(`at most ${SYNC_FILES_CAP} files per sync`, 'INVALID');
  const repo = input.repo.trim();
  const res: SyncResult = { created: [], updated: [], unchanged: 0, skipped: [], need: [], archived: [], linked: [] };
  const seen = new Set<string>();

  for (const f of input.files) {
    if (!f?.path || !formatForPath(f.path) || /(^|\/)\.\.(\/|$)/.test(f.path)) continue;
    const parsedId = planIdForPath(repo, f.path);
    seen.add(parsedId);
    for (let attempt = 0; attempt < SAVE_ATTEMPTS; attempt++) {
      const at = new Date().toISOString();
      const current = await load(tenantId, parsedId);
      // App-owned (its body was edited in the app): the file no longer drives it.
      if (current?.state.source === 'app') {
        res.skipped.push(f.path);
        break;
      }
      if (current && current.state.hash === f.hash && current.state.parserVersion === PARSER_VERSION && !current.state.archived) {
        res.unchanged++;
        break;
      }
      if (f.body === undefined) {
        res.need.push(f.path);
        break;
      }
      const parsed = parsePlanFile(repo, f.path, f.body)!;
      const keep = new Set(current?.state.appFields ?? []);
      const next: PlanDocState = current ? { ...current.state } : blank(parsed.planId, parsed.title, at);
      next.repo = repo;
      next.path = f.path;
      next.source = 'file';
      next.format = parsed.format;
      next.body = parsed.body;
      next.truncated = parsed.truncated || undefined;
      next.hash = parsed.hash;
      next.parserVersion = PARSER_VERSION;
      next.archived = false;
      if (!keep.has('title')) next.title = parsed.title;
      if (!keep.has('product')) next.product = parsed.product;
      if (!keep.has('kind')) next.kind = parsed.kind;
      if (!keep.has('summary')) next.summary = parsed.summary;
      if (!keep.has('ownerLane') && parsed.ownerLane) next.ownerLane = parsed.ownerLane;
      if (!keep.has('phases') && (parsed.phases.length || !current)) next.phases = parsed.phases;
      if (!keep.has('workstreamId')) {
        const ws = parsed.workstreamId ?? next.workstreamId ?? (await findWorkstream(tenantId, next.title, next.product));
        if (ws && ws !== next.workstreamId) res.linked.push(parsed.planId);
        next.workstreamId = ws;
      }
      if (!next.decision && next.kind === 'mock') next.decision = { state: 'awaiting' };
      next.updatedBy = input.lane ?? next.updatedBy;
      const why = !current ? `Imported from ${f.path}.` : current.state.archived ? 'Back from the archive: the file is back.' : current.state.hash === parsed.hash ? 'Re-read with the newer plan reader.' : 'Updated from its file.';
      pushHistory(next, at, why, input.lane);
      if (await save(tenantId, next, current ? current.rev : null)) {
        (current ? res.updated : res.created).push(parsed.planId);
        break;
      }
      if (attempt === SAVE_ATTEMPTS - 1) throw new PlanDocError('Plan changed concurrently; try again', 'CONFLICT');
    }
  }

  if (input.complete) {
    const fileDocs = (await scopedFind(PlanDocModel, tenantId, { repo, source: 'file', archived: { $ne: true } }).select({ planId: 1 }).lean()) as unknown as Array<{ planId: string }>;
    for (const d of fileDocs) {
      if (seen.has(d.planId)) continue;
      const current = await load(tenantId, d.planId);
      if (!current) continue;
      const next = { ...current.state, archived: true };
      pushHistory(next, new Date().toISOString(), 'Archived: its file is gone.', input.lane);
      if (await save(tenantId, next, current.rev)) res.archived.push(d.planId);
    }
  }

  if (res.created.length || res.updated.length || res.archived.length) {
    audit(tenantId, actor, 'plan_doc.sync', repo, { created: res.created.length, updated: res.updated.length, archived: res.archived.length, linked: res.linked.length });
  }
  return res;
}
