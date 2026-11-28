// Plans in the myAI app (operator 2026-10-28: every plan, mock, jam, brief and
// routine in the hosted app, "what's been done, and what next"). The gateway
// owns the data (runtime/src/plans, collection `plan_docs`); this is the
// screen's pure half — the types as plan_doc_list / plan_doc_get return them,
// and the stage + phase line, mirrored from runtime/src/plans/logic.ts so the
// hosted Atlas path (lib/gateway-atlas.ts) returns the same cards.

export type PlanKind = 'plan' | 'mock' | 'jam' | 'brief' | 'routine';
export type PhaseStatus = 'done' | 'doing' | 'next' | 'later';
export type PlanStage = 'doing' | 'next' | 'done' | 'reference' | 'archived';

export interface PlanPhase {
  name: string;
  status: PhaseStatus;
  note?: string;
}

export interface PlanDecision {
  state: 'awaiting' | 'picked' | 'built';
  picks?: string;
  pickedAt?: string;
  note?: string;
}

export interface PlanCard {
  planId: string;
  title: string;
  product: string;
  repo?: string;
  ownerLane?: string;
  kind: PlanKind;
  format: 'md' | 'html';
  summary?: string;
  truncated?: boolean;
  phases: PlanPhase[];
  decision?: PlanDecision;
  links: Array<{ label: string; url?: string; localPath?: string }>;
  workstreamId?: string;
  source: 'file' | 'app';
  path?: string;
  archived: boolean;
  stage: PlanStage;
  progress?: string;
  updatedBy?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PlanFull extends PlanCard {
  body: string;
  history: Array<{ at: string; text: string; by?: string }>;
}

/** Where a plan stands overall (runtime/src/plans/logic.ts planStage). */
export function planStage(phases: PlanPhase[], archived = false): PlanStage {
  if (archived) return 'archived';
  if (!phases.length) return 'reference';
  if (phases.every((p) => p.status === 'done')) return 'done';
  if (phases.some((p) => p.status === 'doing' || p.status === 'done')) return 'doing';
  return 'next';
}

/** "2 of 5 done · now: Screen" (runtime/src/plans/logic.ts phaseSummary). */
export function phaseSummary(phases: PlanPhase[]): string | undefined {
  if (!phases.length) return undefined;
  const done = phases.filter((p) => p.status === 'done').length;
  const head = `${done} of ${phases.length} done`;
  if (done === phases.length) return head;
  const doing = phases.find((p) => p.status === 'doing') ?? phases.find((p) => p.status === 'next');
  return doing ? `${head} · ${doing.status === 'doing' ? 'now' : 'next'}: ${doing.name}` : head;
}

// ── the index: categories, sort, search, prev/next ───────────────────────────

/** Kinds in the order a product's plans are listed, with their group names. */
export const KIND_ORDER: PlanKind[] = ['plan', 'mock', 'jam', 'brief', 'routine'];
export const KIND_GROUP: Record<PlanKind, string> = { plan: 'Plans', mock: 'Designs', jam: 'Jams', brief: 'Briefs', routine: 'Routines' };
export const KIND_LABEL: Record<PlanKind, string> = { plan: 'Plan', mock: 'Design', jam: 'Jam', brief: 'Brief', routine: 'Routine' };
export const STAGE_LABEL: Record<PlanStage, string> = { doing: 'In progress', next: 'Up next', done: 'Done', reference: 'Reference', archived: 'Archived' };
export const DECISION_LABEL: Record<PlanDecision['state'], string> = { awaiting: 'Awaiting your pick', picked: 'Picked', built: 'Built' };

export type PlanSort = 'recent' | 'stage' | 'name';
const STAGE_RANK: Record<PlanStage, number> = { doing: 0, next: 1, reference: 2, done: 3, archived: 4 };

export function sortPlans(plans: PlanCard[], sort: PlanSort): PlanCard[] {
  const byRecent = (a: PlanCard, b: PlanCard) => String(b.updatedAt).localeCompare(String(a.updatedAt));
  const byName = (a: PlanCard, b: PlanCard) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true });
  const cmp = sort === 'name' ? byName : sort === 'stage' ? (a: PlanCard, b: PlanCard) => STAGE_RANK[a.stage] - STAGE_RANK[b.stage] || byRecent(a, b) : byRecent;
  return [...plans].sort(cmp);
}

/** Every word of the query appears in the title, summary, product, repo, kind or owner. */
export function searchPlans(plans: PlanCard[], q: string): PlanCard[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return plans;
  return plans.filter((p) => {
    const hay = [p.title, p.summary, p.product, p.repo, KIND_LABEL[p.kind], KIND_GROUP[p.kind], p.ownerLane, p.progress].filter(Boolean).join(' ').toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

export interface PlanCategory {
  product: string;
  count: number;
  updatedAt: string;
  groups: Array<{ kind: PlanKind; label: string; plans: PlanCard[] }>;
}

/**
 * Product first, then kind (operator 2026-10-28: "under the right category").
 * Products are ordered by their latest change ("Other" last); within a product
 * the kinds keep KIND_ORDER and each list follows `sort`.
 */
export function categorise(plans: PlanCard[], sort: PlanSort = 'recent'): PlanCategory[] {
  const byProduct = new Map<string, PlanCard[]>();
  for (const p of plans) byProduct.set(p.product || 'Other', [...(byProduct.get(p.product || 'Other') ?? []), p]);
  const cats = [...byProduct.entries()].map(([product, list]) => ({
    product,
    count: list.length,
    updatedAt: list.reduce((m, p) => (String(p.updatedAt) > m ? String(p.updatedAt) : m), ''),
    groups: KIND_ORDER.map((kind) => ({ kind, label: KIND_GROUP[kind], plans: sortPlans(list.filter((p) => p.kind === kind), sort) })).filter((g) => g.plans.length),
  }));
  return cats.sort((a, b) => (a.product === 'Other' ? 1 : b.product === 'Other' ? -1 : b.updatedAt.localeCompare(a.updatedAt)));
}

/** The plans either side of this one in its product, in index order. */
export function neighbours(plans: PlanCard[], planId: string): { prev?: PlanCard; next?: PlanCard } {
  const me = plans.find((p) => p.planId === planId);
  if (!me) return {};
  const cat = categorise(plans.filter((p) => (p.product || 'Other') === (me.product || 'Other')))[0];
  const ordered = cat ? cat.groups.flatMap((g) => g.plans) : [];
  const i = ordered.findIndex((p) => p.planId === planId);
  return { prev: i > 0 ? ordered[i - 1] : undefined, next: i >= 0 && i < ordered.length - 1 ? ordered[i + 1] : undefined };
}

/** "6 plans across 3 products · 2 in progress · 1 design awaiting your pick". */
export function plansSummary(plans: PlanCard[]): string {
  if (!plans.length) return 'No plans yet.';
  const products = new Set(plans.map((p) => p.product)).size;
  const doing = plans.filter((p) => p.stage === 'doing').length;
  const awaiting = plans.filter((p) => p.kind === 'mock' && p.decision?.state === 'awaiting').length;
  const parts = [`${plans.length} ${plans.length === 1 ? 'plan' : 'plans'} across ${products} ${products === 1 ? 'product' : 'products'}`];
  if (doing) parts.push(`${doing} in progress`);
  if (awaiting) parts.push(`${awaiting} ${awaiting === 1 ? 'design' : 'designs'} awaiting your pick`);
  return parts.join(' · ');
}

/** "2/5" for the index chip, or null without phases. */
export function phaseCount(phases: PlanPhase[]): string | null {
  return phases.length ? `${phases.filter((p) => p.status === 'done').length}/${phases.length}` : null;
}
