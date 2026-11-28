'use client';

// The Plans index (operator 2026-10-28: "plan after plan, sorted, indexed,
// easily navigable, under the right category"). Product first, then kind;
// search, sort (recent / stage / name) and a product filter; design mocks as
// thumbnail cards. All client-side over the card list (no bodies).
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { cn } from '@/lib/utils';
import { categorise, phaseCount, searchPlans, type PlanCard, type PlanSort } from '@/lib/plans';
import { ageLabel } from '@/lib/workstreams';
import { DecisionChip, StageChip } from '@/components/plans/parts';
import { PlanThumb } from '@/components/plans/plan-frame';

const SORTS: Array<{ id: PlanSort; label: string }> = [
  { id: 'recent', label: 'Recently updated' },
  { id: 'stage', label: 'Stage' },
  { id: 'name', label: 'Name' },
];

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');

/** Rows shown per group before "Show all" (a phone scrolls ~80 plans otherwise). */
export const GROUP_CAP = 6;

export function PlansIndex({ plans, initialProduct, initialQuery }: { plans: PlanCard[]; initialProduct?: string; initialQuery?: string }) {
  const [q, setQ] = useState(initialQuery ?? '');
  const [sort, setSort] = useState<PlanSort>('recent');
  const [product, setProduct] = useState<string | null>(initialProduct && plans.some((p) => p.product === initialProduct) ? initialProduct : null);

  const all = useMemo(() => categorise(plans), [plans]);
  const cats = useMemo(() => categorise(searchPlans(plans, q), sort).filter((c) => !product || c.product === product), [plans, q, sort, product]);
  const shown = cats.reduce((n, c) => n + c.count, 0);

  return (
    <div className="grid gap-6">
      <div className="grid gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <label className="min-w-0 flex-1 basis-56">
            <span className="sr-only">Search plans</span>
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search plans, designs, briefs…"
              className="min-h-tap w-full rounded-xl border border-[rgb(var(--border-subtle))] bg-[rgb(var(--bg-surface))] px-3.5 text-meta text-[rgb(var(--text-primary))] placeholder:text-[rgb(var(--text-muted))] focus:border-[rgb(var(--accent))] focus:outline-none"
            />
          </label>
          <label className="flex items-center gap-2 text-meta text-[rgb(var(--text-secondary))]">
            <span>Sort</span>
            <select
              value={sort}
              onChange={(e) => setSort(e.target.value as PlanSort)}
              className="min-h-tap rounded-xl border border-[rgb(var(--border-subtle))] bg-[rgb(var(--bg-surface))] px-3 text-meta text-[rgb(var(--text-primary))]"
            >
              {SORTS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </select>
          </label>
        </div>
        <div role="group" aria-label="Filter by product" className="flex flex-wrap gap-2">
          {[{ product: null as string | null, count: plans.length }, ...all.map((c) => ({ product: c.product as string | null, count: c.count }))].map((c) => (
            <button
              key={c.product ?? 'all'}
              type="button"
              aria-pressed={product === c.product}
              onClick={() => setProduct(c.product)}
              className={cn(
                'min-h-tap rounded-full border px-3 text-meta',
                product === c.product
                  ? 'border-[rgb(var(--accent))] bg-[rgb(var(--accent))]/10 font-semibold text-[rgb(var(--text-primary))]'
                  : 'border-[rgb(var(--border-subtle))] text-[rgb(var(--text-secondary))]',
              )}
            >
              {c.product ?? 'All'} {c.count}
            </button>
          ))}
        </div>
      </div>

      {shown === 0 && (
        <p className="rounded-2xl bg-[rgb(var(--bg-surface))]/60 px-4 py-5 text-center text-meta text-[rgb(var(--text-muted))]">
          {plans.length === 0 ? 'No plans yet. They appear here as each repo’s plan files sync, or as lanes write them.' : 'Nothing matches that search.'}
        </p>
      )}

      {cats.map((c) => (
        <section key={c.product} id={`product-${slug(c.product)}`} aria-labelledby={`product-${slug(c.product)}-h`} className="grid scroll-mt-24 gap-4">
          <h2 id={`product-${slug(c.product)}-h`} className="flex items-baseline gap-2 border-b border-[rgb(var(--border-subtle))] pb-2 font-plan-display text-body font-semibold text-[rgb(var(--text-primary))]">
            {c.product}
            <span className="font-plan-mono text-label font-normal text-[rgb(var(--text-muted))]">{c.count}</span>
          </h2>
          {c.groups.map((g) => (
            <div key={g.kind} className="grid gap-2">
              <h3 className="font-plan-mono text-label uppercase tracking-[0.08em] text-[rgb(var(--accent))]">{g.label} · {g.plans.length}</h3>
              <GroupList plans={g.plans} mock={g.kind === 'mock'} label={`${c.product} ${g.label}`} all={!!q.trim()} />
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}

function GroupList({ plans, mock, label, all }: { plans: PlanCard[]; mock: boolean; label: string; all: boolean }) {
  const [open, setOpen] = useState(false);
  const shown = all || open ? plans : plans.slice(0, GROUP_CAP);
  return (
    <>
      {mock ? (
        <ul className="m-0 grid list-none gap-3 p-0 sm:grid-cols-2 lg:grid-cols-3">
          {shown.map((p) => <MockCard key={p.planId} p={p} />)}
        </ul>
      ) : (
        <ul className="m-0 grid list-none gap-2 p-0">
          {shown.map((p) => <PlanRow key={p.planId} p={p} />)}
        </ul>
      )}
      {shown.length < plans.length && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label={`Show all ${plans.length} ${label}`}
          className="min-h-tap justify-self-start rounded-full border border-[rgb(var(--border-subtle))] px-4 text-meta text-[rgb(var(--text-secondary))] hover:border-[rgb(var(--border-strong))]"
        >
          Show all {plans.length}
        </button>
      )}
    </>
  );
}

function PlanRow({ p }: { p: PlanCard }) {
  const count = phaseCount(p.phases);
  return (
    <li className="grid min-w-0 gap-1 rounded-xl border border-[rgb(var(--border-subtle))] bg-[rgb(var(--bg-surface))] p-3.5 transition-colors hover:border-[rgb(var(--border-strong))]">
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <Link href={`/plans/${encodeURIComponent(p.planId)}`} className="min-w-0 text-body font-semibold leading-snug text-[rgb(var(--text-primary))] hover:underline [overflow-wrap:anywhere]">
          {p.title}
        </Link>
        <span className="flex shrink-0 flex-wrap items-center gap-1.5">
          {count && <span className="font-plan-mono text-label text-[rgb(var(--text-secondary))]" title={p.progress}>{count}</span>}
          <StageChip stage={p.stage} />
        </span>
      </div>
      {p.summary && <p className="line-clamp-2 text-meta text-[rgb(var(--text-secondary))] [overflow-wrap:anywhere]">{p.summary}</p>}
      <RowMeta p={p} />
    </li>
  );
}

function MockCard({ p }: { p: PlanCard }) {
  return (
    <li className="grid min-w-0 overflow-hidden rounded-xl border border-[rgb(var(--border-subtle))] bg-[rgb(var(--bg-surface))] transition-colors hover:border-[rgb(var(--border-strong))]">
      <Link href={`/plans/${encodeURIComponent(p.planId)}`} className="grid" tabIndex={-1} aria-hidden="true">
        {p.format === 'html' ? <PlanThumb planId={p.planId} title={p.title} /> : <div className="h-40 bg-[rgb(var(--bg-hover))]" />}
      </Link>
      <div className="grid gap-1 p-3.5">
        <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-2">
          <Link href={`/plans/${encodeURIComponent(p.planId)}`} className="min-w-0 text-body font-semibold leading-snug text-[rgb(var(--text-primary))] hover:underline [overflow-wrap:anywhere]">
            {p.title}
          </Link>
          <DecisionChip decision={p.decision} />
        </div>
        {p.decision?.picks && <p className="text-meta text-[rgb(var(--text-secondary))]">Picked: {p.decision.picks}</p>}
        {p.summary && !p.decision?.picks && <p className="line-clamp-2 text-meta text-[rgb(var(--text-secondary))]">{p.summary}</p>}
        <RowMeta p={p} />
      </div>
    </li>
  );
}

function RowMeta({ p }: { p: PlanCard }) {
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-label text-[rgb(var(--text-muted))]">
      <span>{ageLabel(p.updatedAt)}</span>
      {p.ownerLane && <span>owner {p.ownerLane}</span>}
      {p.repo && p.repo !== p.product && <span>{p.repo}</span>}
      {p.workstreamId && (
        <Link href={`/?stream=${encodeURIComponent(p.workstreamId)}`} className="font-medium text-[rgb(var(--accent))] hover:underline">
          Workstream →
        </Link>
      )}
    </span>
  );
}
