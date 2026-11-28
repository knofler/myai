/**
 * Workstreams — the pure half (no Mongo, no I/O). A workstream is one piece of
 * work the operator follows across repos, lanes, plans, runner jobs and crons:
 * one card in the myAI app, written in plain words, with the technical record
 * one tap away (operator, 2026-10-28: "rather than telling all ai jargons and
 * ai slop updates; those can stay in the log level").
 *
 * This module decides everything about a stream's state so it is unit-tested
 * without a database: stages, matching an event to an existing stream (never
 * spam duplicates), applying an upsert or a captured event, capping the
 * timeline/details, and the pluggable plain-language writer (templates now; a
 * cheap-model path behind WORKSTREAM_WRITER=model, off until the operator
 * picks it). store.ts loads a doc, calls these, and saves.
 */

export const STAGES = ['idea', 'planning', 'waiting', 'in-progress', 'checking', 'done', 'paused', 'blocked'] as const;
export type WorkstreamStage = (typeof STAGES)[number];

/** Human labels — what the app shows. "waiting" = waiting on you. */
export const STAGE_LABEL: Record<WorkstreamStage, string> = {
  idea: 'Idea',
  planning: 'Planning',
  waiting: 'Waiting on you',
  'in-progress': 'In progress',
  checking: 'Checking',
  done: 'Done',
  paused: 'Paused',
  blocked: 'Blocked',
};

export const HISTORY_CAP = 20;
export const DETAILS_CAP = 50;
const TEXT_MAX = 280;
const TITLE_MAX = 120;

export interface WaitingItem {
  question: string;
  options?: string[];
  recommended?: string;
  askedAt?: string;
}

export interface WorkstreamLink {
  label: string;
  url?: string;
  localPath?: string;
}

/** One plain-language timeline entry (the drawer's Timeline tab). */
export interface TimelineEntry {
  at: string;
  stage: WorkstreamStage;
  /** Plain words — what changed. */
  text: string;
  by?: string;
}

/** One technical record (the drawer's Details tab) — never on the card. */
export interface DetailEntry {
  at: string;
  source: CaptureSource | 'upsert';
  /** Raw, technical: PR numbers, commits, test counts, tool names live here. */
  text: string;
}

export interface WorkstreamState {
  streamId: string;
  title: string;
  repo?: string;
  ownerLane?: string;
  stage: WorkstreamStage;
  progress?: string;
  statusLine?: string;
  nextStep?: string;
  waitingOnOperator: WaitingItem[];
  links: WorkstreamLink[];
  /** Session ids, plan ids, task ids… that already belong to this stream. */
  refs: string[];
  history: TimelineEntry[];
  details: DetailEntry[];
  updatedAt: string;
  updatedBy?: string;
  createdAt: string;
}

export function isStage(s: unknown): s is WorkstreamStage {
  return typeof s === 'string' && (STAGES as readonly string[]).includes(s);
}

function clip(s: string | undefined, max: number): string | undefined {
  if (s == null) return undefined;
  const one = s.replace(/\s+/g, ' ').trim();
  if (!one) return undefined;
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
}

/** Stable, readable id from a title (+ a short suffix the store supplies). */
export function slugifyTitle(title: string): string {
  return title.toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').slice(0, 48) || 'stream';
}

// ── matching (never spam duplicates) ─────────────────────────────────────────

const STOP = new Set(['the', 'a', 'an', 'and', 'or', 'of', 'to', 'for', 'in', 'on', 'with', 'my', 'myai', 'new', 'fix', 'add', 'update']);

export function titleTokens(title: string): Set<string> {
  return new Set(
    title.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w)),
  );
}

/**
 * How alike two titles are (0..1): the Dice score of their meaningful words,
 * or 1 when every word of the shorter title appears in the longer — a session's first prompt "Build the Workstreams screen for the
 * myAI app" is the seeded "Workstreams screen" stream, not a new one.
 */
export function titleSimilarity(a: string, b: string): number {
  const ta = titleTokens(a);
  const tb = titleTokens(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let both = 0;
  for (const w of ta) if (tb.has(w)) both++;
  // Containment: every word of the shorter title is in the longer one — at
  // least two words, or one distinctive word (≥5 letters: "Bruno", "Beonic",
  // "Cairn" are names, not filler). Same repo is still required by the matcher.
  const shorter = ta.size <= tb.size ? ta : tb;
  if (both === shorter.size && (shorter.size >= 2 || [...shorter][0].length >= 5)) return 1;
  return (2 * both) / (ta.size + tb.size);
}

/** Plain word overlap (Dice), without the containment shortcut. */
export function strictTitleSimilarity(a: string, b: string): number {
  const ta = titleTokens(a);
  const tb = titleTokens(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let both = 0;
  for (const w of ta) if (tb.has(w)) both++;
  return (2 * both) / (ta.size + tb.size);
}

export const MATCH_THRESHOLD = 0.8;
/** A title with no repo may join a card in another repo only at this strict score. */
export const ANY_REPO_THRESHOLD = 0.9;

/** A title that is a hook payload or harness message ("<task-notification>…"), not work. */
export function isPayloadTitle(title: string | undefined): boolean {
  return !!title && title.trimStart().startsWith('<');
}

export interface MatchQuery {
  streamId?: string;
  /** Any id the event carries (session id, plan id, task id, swarm id). */
  refs?: string[];
  repo?: string;
  title?: string;
}

export type MatchReason = 'id' | 'ref' | 'title';

/**
 * Find the stream an event belongs to, in order: explicit stream id → a ref
 * the stream already owns (same session / plan / task) → same repo with a
 * title similarity ≥ MATCH_THRESHOLD (best wins). A title with no repo also
 * matches a card in any repo at a strict similarity ≥ ANY_REPO_THRESHOLD, so a
 * coordinator upsert without a repo joins the seeded card instead of making a
 * repo-less twin. Done streams only match by
 * id or ref — a new piece of work with a similar name is a new stream.
 */
export function matchStream<T extends Pick<WorkstreamState, 'streamId' | 'repo' | 'title' | 'refs' | 'stage'>>(
  candidates: T[],
  q: MatchQuery,
): { stream: T; reason: MatchReason } | null {
  if (q.streamId) {
    const s = candidates.find((c) => c.streamId === q.streamId);
    if (s) return { stream: s, reason: 'id' };
  }
  const refs = (q.refs ?? []).filter(Boolean);
  if (refs.length) {
    const s = candidates.find((c) => c.refs.some((r) => refs.includes(r)));
    if (s) return { stream: s, reason: 'ref' };
  }
  if (q.title) {
    let best: T | null = null;
    let bestScore = 0;
    for (const c of candidates) {
      if (c.stage === 'done') continue;
      const sameRepo = (c.repo ?? '') === (q.repo ?? '');
      if (!sameRepo && q.repo) continue;
      const score = sameRepo ? titleSimilarity(c.title, q.title) : strictTitleSimilarity(c.title, q.title);
      if (score >= (sameRepo ? MATCH_THRESHOLD : ANY_REPO_THRESHOLD) && score > bestScore) {
        best = c;
        bestScore = score;
      }
    }
    if (best) return { stream: best, reason: 'title' };
  }
  return null;
}

// ── capture events + the plain-language writer ───────────────────────────────

export const CAPTURE_SOURCES = [
  'session-start',
  'plan',
  'jam',
  'task-queued',
  'task-claimed',
  'task-result',
  'swarm-child',
  'cron',
  'skill',
  'wrap-up',
] as const;
export type CaptureSource = (typeof CAPTURE_SOURCES)[number];

/** A raw event from a hook or a gateway tool (workstream_touch). */
export interface CaptureEvent {
  source: CaptureSource;
  at?: string;
  /** Title of the work as the source knows it (prompt, plan title, task title). */
  title: string;
  repo?: string;
  lane?: string;
  streamId?: string;
  refs?: string[];
  /** Source-specific facts: outcome ('done'|'failed'|'blocked'), phase, next, … */
  outcome?: 'started' | 'done' | 'failed' | 'blocked' | 'review';
  /** Free text the source produced (a task result, a wrap-up summary). Technical. */
  raw?: string;
  /** Explicit next step, when the source knows it. */
  next?: string;
  progress?: string;
}

export interface Written {
  stage?: WorkstreamStage;
  statusLine: string;
  nextStep?: string;
}

/** The writer contract: event (+ current stage) → plain words. */
export type StatusWriter = (event: CaptureEvent, current?: WorkstreamStage) => Written;

/**
 * Deterministic templates — free, predictable, no jargon by construction (the
 * raw text never reaches the card; it goes to Details). Stage moves are the
 * event's meaning: a plan → planning, a claim → in progress, a result → done /
 * checking / blocked, a wrap-up keeps the stage but says where it stopped.
 */
export const templateWriter: StatusWriter = (e, current) => {
  const what = clip(e.title, 90) ?? 'this';
  switch (e.source) {
    case 'session-start':
      return {
        stage: current && current !== 'idea' && current !== 'done' ? current : 'in-progress',
        statusLine: e.lane ? `${e.lane} started working on this.` : 'Work started on this.',
      };
    case 'plan':
      return { stage: 'planning', statusLine: 'A plan is being drawn up.', nextStep: e.next ?? 'your pick once the plan is ready' };
    case 'jam':
      return { stage: 'idea', statusLine: 'Brainstormed; the ideas are written down.', nextStep: e.next ?? 'decide whether to plan it' };
    case 'task-queued':
      return { stage: current === 'in-progress' ? current : 'planning', statusLine: `Queued for a runner: ${what}.`, nextStep: e.next ?? 'a runner picks it up in its next window' };
    case 'task-claimed':
      return { stage: 'in-progress', statusLine: `A runner is working on it now${e.lane ? ` (${e.lane})` : ''}.` };
    case 'task-result':
      if (e.outcome === 'failed') return { stage: 'blocked', statusLine: 'The runner couldn’t finish it.', nextStep: e.next ?? 'look at why, then retry' };
      if (e.outcome === 'blocked') return { stage: 'blocked', statusLine: 'It’s stuck and needs a decision.', nextStep: e.next ?? 'your decision' };
      if (e.outcome === 'review') return { stage: 'checking', statusLine: 'Finished; waiting for a review before it counts as done.', nextStep: e.next ?? 'review the result' };
      return { stage: 'done', statusLine: 'Finished.', nextStep: e.next };
    case 'swarm-child':
      return { stage: 'in-progress', statusLine: `Part of a bigger job: ${what}.`, nextStep: e.next };
    case 'cron':
      return {
        stage: current ?? 'in-progress',
        statusLine: e.outcome === 'failed' ? 'Its scheduled run failed.' : 'Its scheduled run went through.',
        nextStep: e.next,
      };
    case 'skill':
      return { stage: 'done', statusLine: `A new capability is ready: ${what}.`, nextStep: e.next };
    case 'wrap-up':
      if (e.outcome === 'done') return { stage: 'done', statusLine: 'Wrapped up and finished.', nextStep: e.next };
      return { stage: current ?? 'in-progress', statusLine: 'Paused for now; picks up from here next session.', nextStep: e.next };
  }
};

/**
 * The writer in use. WORKSTREAM_WRITER=model (the operator's pick) adds the
 * gateway's cheap model for free-text results on top of the templates.
 */
export function pickWriter(env: NodeJS.ProcessEnv = process.env): { writer: StatusWriter; name: 'templates' | 'templates+model' } {
  // The model only rewords free-text events, asynchronously (model-writer.ts,
  // called from store.touchWorkstream); the synchronous writer is always templates.
  return { writer: templateWriter, name: env.WORKSTREAM_WRITER === 'model' ? 'templates+model' : 'templates' };
}

/**
 * Keep the CARD plain: what a lane writes through workstream_upsert is linted —
 * PR numbers, commit hashes, test counts and tool-ish identifiers are removed
 * from the status/next text (they belong in Details). Returns the cleaned text
 * and whether anything was removed.
 */
export function plainCard(text: string | undefined): { text?: string; stripped: boolean } {
  if (text == null) return { stripped: false };
  const cleaned = text
    .replace(/\bPR\s*#?\d+\b/gi, '')
    .replace(/(^|[\s([])#\d{2,6}\b/g, '$1')
    // A hash has at least one digit — "effaced" or "decaffe" are words.
    .replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/g, '')
    .replace(/\b\d+\s*\/\s*\d+\s*(tests?|passed|passing|green)?\b/gi, '')
    .replace(/\b\d+\s+(tests?|specs?)\s+(passed|failed|green)\b/gi, '')
    .replace(/`[^`]*`/g, '')
    .replace(/\b[a-z]+(?:_[a-z0-9]+){1,}\b/g, '')
    .replace(/[([]\s*[,;]?\s*[)\]]/g, '')
    .replace(/\s+([,.;:])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return { text: clip(cleaned, TEXT_MAX), stripped: cleaned !== text.replace(/\s+/g, ' ').trim() };
}

// ── applying changes (pure state transitions) ────────────────────────────────

export interface UpsertInput {
  streamId?: string;
  title?: string;
  repo?: string;
  ownerLane?: string;
  stage?: WorkstreamStage;
  progress?: string | null;
  statusLine?: string;
  nextStep?: string | null;
  waitingOnOperator?: WaitingItem[];
  links?: WorkstreamLink[];
  refs?: string[];
  /** Technical note for Details (PRs, test counts…). */
  detail?: string;
}

function pushCapped<T>(arr: T[], item: T, cap: number): T[] {
  const next = [...arr, item];
  return next.length > cap ? next.slice(next.length - cap) : next;
}

function mergeRefs(a: string[], b: string[] | undefined): string[] {
  const out = [...a];
  for (const r of b ?? []) if (r && !out.includes(r)) out.push(r);
  return out.slice(-50);
}

/** A brand-new stream's skeleton. */
export function newStream(streamId: string, title: string, at: string, by?: string): WorkstreamState {
  return {
    streamId,
    title: clip(title, TITLE_MAX) ?? 'Untitled work',
    stage: 'idea',
    waitingOnOperator: [],
    links: [],
    refs: [],
    history: [],
    details: [],
    createdAt: at,
    updatedAt: at,
    updatedBy: by,
  };
}

/**
 * A lane saying it better (workstream_upsert). Card text is linted; a stage
 * change or a new status line lands on the timeline; the detail goes to
 * Details. Waiting items being present moves the stage to `waiting` unless the
 * caller set one explicitly.
 */
export function applyUpsert(s: WorkstreamState, u: UpsertInput, at: string, by?: string): WorkstreamState {
  const status = plainCard(u.statusLine);
  const next = u.nextStep === null ? { text: undefined, stripped: false } : plainCard(u.nextStep);
  const waiting = u.waitingOnOperator
    ? u.waitingOnOperator
        .filter((w) => w && typeof w.question === 'string' && w.question.trim())
        .slice(0, 10)
        .map((w) => ({
          question: clip(w.question, TEXT_MAX)!,
          ...(w.options?.length ? { options: w.options.slice(0, 6).map((o) => clip(String(o), 80)!).filter(Boolean) } : {}),
          ...(w.recommended ? { recommended: clip(w.recommended, 80) } : {}),
          askedAt: w.askedAt ?? at,
        }))
    : s.waitingOnOperator;
  const stage: WorkstreamStage = u.stage ?? (u.waitingOnOperator && waiting.length > 0 ? 'waiting' : s.stage);
  const out: WorkstreamState = {
    ...s,
    title: clip(u.title, TITLE_MAX) ?? s.title,
    repo: u.repo ?? s.repo,
    ownerLane: u.ownerLane ?? s.ownerLane,
    stage,
    progress: u.progress === null ? undefined : (clip(u.progress ?? undefined, 40) ?? s.progress),
    statusLine: status.text ?? s.statusLine,
    nextStep: u.nextStep === null ? undefined : (next.text ?? s.nextStep),
    waitingOnOperator: waiting,
    links: u.links ? u.links.filter((l) => l && l.label && (l.url || l.localPath)).slice(0, 20) : s.links,
    refs: mergeRefs(s.refs, u.refs),
    updatedAt: at,
    updatedBy: by ?? s.updatedBy,
  };
  if (stage !== s.stage || (status.text && status.text !== s.statusLine)) {
    out.history = pushCapped(s.history, { at, stage, text: status.text ?? STAGE_LABEL[stage], by }, HISTORY_CAP);
  }
  const technical = [u.detail, status.stripped ? `status (as written): ${u.statusLine}` : undefined].filter(Boolean).join(' · ');
  if (technical) out.details = pushCapped(s.details, { at, source: 'upsert', text: clip(technical, 600)! }, DETAILS_CAP);
  return out;
}

/** A captured event (workstream_touch): the writer words it, the raw goes to Details. */
export function applyTouch(s: WorkstreamState, e: CaptureEvent, writer: StatusWriter, at: string): WorkstreamState {
  const w = writer(e, s.stage);
  // Never silently pull a stream backwards out of a human-set waiting/paused
  // state because a background event fired; record it, keep the stage.
  const sticky = s.stage === 'waiting' || s.stage === 'paused';
  const stage: WorkstreamStage = sticky && w.stage !== 'done' ? s.stage : (w.stage ?? s.stage);
  const out: WorkstreamState = {
    ...s,
    repo: s.repo ?? e.repo,
    ownerLane: s.ownerLane ?? e.lane,
    stage,
    progress: clip(e.progress, 40) ?? s.progress,
    statusLine: w.statusLine,
    nextStep: w.nextStep ?? (stage === 'done' ? undefined : s.nextStep),
    refs: mergeRefs(s.refs, [...(e.refs ?? [])]),
    updatedAt: at,
    updatedBy: e.lane ?? s.updatedBy,
  };
  if (stage !== s.stage || w.statusLine !== s.statusLine) {
    out.history = pushCapped(s.history, { at, stage, text: w.statusLine, by: e.lane }, HISTORY_CAP);
  }
  const raw = [e.source, e.outcome, e.raw].filter(Boolean).join(' · ');
  out.details = pushCapped(s.details, { at, source: e.source, text: clip(raw, 600)! }, DETAILS_CAP);
  return out;
}
