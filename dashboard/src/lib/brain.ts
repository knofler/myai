// Brain explorer data — mirrors the gateway `brain_explore` tool output
// (runtime/src/core/brain.ts → brainExplore). Read-only, tenant-scoped: the
// gateway resolves the tenant from the local bridge token and serves that
// tenant's brain store only (ADR-010 directory isolation).

import { cachedGatewayRead } from './server-cache';
import { fetchBrainExploreFromRemote } from './brain-git-remote';

export interface BrainAtomMeta {
  path: string;
  file: string;
  kind: 'session' | 'handoff' | 'memory';
  repo: string;
  slug: string;
  host: string;
  written: string;
  sha8: string;
  /** From the atom (gateway brain_explore); absent from older gateways and the git-remote fallback. */
  topic?: string;
  title?: string;
  excerpt?: string;
  code?: { repo?: string; branch?: string; sha?: string; commits: string[] };
}

export interface BrainNamespaceSummary {
  name: string;
  sessions: number;
  handoffs: number;
  hasBrief: boolean;
  hasWorking: boolean;
}

export interface BrainStashDetail {
  slug: string;
  path: string;
  file: string;
  from?: string;
  repo?: string;
  host?: string;
  written?: string;
  preview: string;
}

export interface BrainLogEntry {
  sha: string;
  short: string;
  date: string;
  subject: string;
}

export interface BrainBlameEntry {
  sha: string;
  short: string;
  date: string;
  subject: string;
  atoms: string[];
  code: { repo?: string; branch?: string; sha?: string; commits: string[] };
}

export interface BrainExplore {
  dir: string;
  initialized: boolean;
  branch?: string;
  lastCommit?: string;
  namespaces: BrainNamespaceSummary[];
  memoryAtoms: number;
  totals: { sessions: number; handoffs: number; memory: number; namespaces: number };
  atoms: BrainAtomMeta[];
  atomsTruncated: boolean;
  stashes: BrainStashDetail[];
  branches: { sessions: string[]; ideas: string[] };
  recentCommits: BrainLogEntry[];
  provenance: BrainBlameEntry[];
}

/** The three EXPENSIVE explorer sections, one per dashboard tab. Omit for all;
 *  pass only the active tab's section so an off-tab load skips the atom file
 *  reads / per-stash previews / provenance blame walk it never renders. */
export type BrainSection = 'atoms' | 'stashes' | 'provenance';

/**
 * Prefers the gateway (`brain_explore` MCP tool — full local read, the fast
 * path on any deployment that can reach it). When the gateway is unreachable
 * (GATEWAY_MCP_URL still on its Docker-internal default, e.g. on Vercel) and
 * BRAIN_GIT_REMOTE is configured, falls back to reading the brain straight
 * from its own git remote (brain-git-remote.ts) — no gateway required.
 */
export async function fetchBrainExplore(sections?: BrainSection[]): Promise<BrainExplore | null> {
  const viaGateway = await cachedGatewayRead<BrainExplore>('brain_explore', sections ? { sections } : {});
  if (viaGateway) return viaGateway;
  return fetchBrainExploreFromRemote(sections);
}

// ── Brain health — composite index (BRAIN health-score) ─────────────────────
// Mirrors the gateway `brain_health` tool (runtime/src/core/brain-health.ts):
// ONE 0-100 score + grade rolling up freshness / coverage gaps / contradictions
// / recall hit-rate, plus the recorded trend so this page can render a trend
// line. Distinct from per-atom recall analytics (most-recalled/staleness) —
// this is the one number to watch over time.

export type BrainHealthGrade = 'excellent' | 'good' | 'fair' | 'poor';

export interface BrainHealthSignals {
  freshnessDays: number | null;
  coverageGaps: number;
  namespaceTotal: number;
  contradictionCount: number;
  contradictionWindowDays: number;
  recallHitRate: number | null;
  /** W5.3 fraction (0-1) of observed sessions that produced a captured atom; null/undefined when
   *  no sessions were observed in the window (fresh brain, hooks never fired, gateway down). */
  captureCoverage?: number | null;
  /** Observed sessions captureCoverage was computed over; 0 when captureCoverage is null. */
  captureCoverageSampleSize?: number;
  /** Size (days) of the trailing window session-observation was considered over. */
  captureCoverageWindowDays?: number;
}

export interface BrainHealthSubscores {
  freshness: number;
  coverage: number;
  contradictions: number;
  recall: number | null;
  /** null when captureCoverage is unavailable — excluded from the weighted composite, not assumed. */
  captureCoverage?: number | null;
}

export interface BrainHealthSnapshot {
  at: string;
  score: number;
  grade: BrainHealthGrade;
}

export interface BrainHealth {
  score: number;
  grade: BrainHealthGrade;
  signals: BrainHealthSignals;
  subscores: BrainHealthSubscores;
  computedAt: string;
  history: BrainHealthSnapshot[];
}

/** `record: false` so a dashboard page load never counts as a trend snapshot —
 *  only `myai brain status` / a deliberate MCP call records one. */
export function fetchBrainHealth(): Promise<BrainHealth | null> {
  return cachedGatewayRead<BrainHealth>('brain_health', { record: false });
}

// ── Retrieval bandit stats (BRAIN B-7 follow-up, task-49fda69b) ─────────────
// Mirrors the gateway `brain_bandit_stats` tool (runtime/src/repos/bandit-stats.ts)
// — a read-only snapshot of scripts/retrieval_bandit.py's bandit_arms table:
// which retrieval config (k, rerank on/off) the bandit currently favors per
// query context, and the per-arm pull/reward stats backing that pick. Distinct
// from BrainHealth — this is retrieval-config tuning state, not memory hygiene.

export interface BanditArmStat {
  arm: string;
  k: number;
  rerankOn: boolean;
  pulls: number;
  rewardSum: number;
  meanReward: number;
}

export interface BanditFavoredArm {
  k: number;
  rerank_on: boolean;
}

export interface BanditContextStat {
  context: string;
  favoredArm: BanditFavoredArm | null;
  pullsTotal: number;
  arms: BanditArmStat[];
}

export interface BanditStats {
  available: boolean;
  totalPulls: number;
  contexts: BanditContextStat[];
}

export function fetchBanditStats(): Promise<BanditStats | null> {
  return cachedGatewayRead<BanditStats>('brain_bandit_stats', {});
}

// ── Router-training readiness (BRAIN B-7.1, task-7fdc970b) ──────────────────
// Mirrors the gateway `brain_router_train_readiness` tool
// (runtime/src/repos/router-train-readiness.ts → brain_router_train_ready.py):
// labeled route-prediction traces banked vs the 500-trace LoRA training
// floor, plus the trailing ingestion rate and ETA to that floor. A readiness
// CHECK only — training itself stays gated/manual (train_router_lora.py).

export interface RouterTrainSources {
  liveRouteEvalLabeled: number;
  harvestedSpikeLabeled: number;
}

export interface RouterTrainIngestion {
  windowDays: number;
  recentLabeled: number;
  perDay: number;
}

export interface RouterTrainReadiness {
  available: boolean;
  ready: boolean;
  traceCount: number;
  minTracesRequired: number;
  tracesRemaining: number;
  sources: RouterTrainSources;
  ingestion: RouterTrainIngestion;
  /** 0 when ready; null when nothing labeled landed in the window. */
  etaDays: number | null;
  estimatedReadyAt: string | null;
  trainingStatus: string;
}

export function fetchRouterTrainReadiness(): Promise<RouterTrainReadiness | null> {
  return cachedGatewayRead<RouterTrainReadiness>('brain_router_train_readiness', {});
}

/** Render a brain UTC stamp (`YYYYMMDDTHHMMSSZ`) as a locale date-time; falls
 *  back to the raw value when it isn't the expected shape. */
export function formatBrainStamp(stamp?: string): string {
  if (!stamp) return '—';
  const dt = parseBrainStamp(stamp);
  return dt ? dt.toLocaleString() : stamp;
}

/** Parse a brain UTC stamp (`YYYYMMDDTHHMMSSZ`) into a Date, or null when the
 *  string isn't in that shape — lets callers feed `written` into relative-time
 *  helpers (e.g. `timeAgo`) instead of just the locale string above. */
export function parseBrainStamp(stamp?: string): Date | null {
  if (!stamp) return null;
  const m = stamp.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  const dt = new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}Z`);
  return Number.isNaN(dt.getTime()) ? null : dt;
}
