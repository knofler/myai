// /plans/[planId] — one plan, in the reference plan look (operator
// 2026-10-28: every plan page looks like plan/visual/cairn-plan.html):
// breadcrumbs, the answer first, a mock's decision, the phase tracker, then
// the plan — markdown as section cards with diagrams and an on-page contents
// list, or the self-contained HTML page in a sandboxed frame — then prev/next
// inside its product. Gateway locally, Atlas on the hosted app.
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { callGatewayAsTenant } from '@/lib/gateway';
import { parseMarkdown, planSections } from '@/lib/plan-markdown';
import { DECISION_LABEL, KIND_GROUP, KIND_LABEL, STAGE_LABEL, neighbours, phaseSummary, planStage, type PlanCard, type PlanFull } from '@/lib/plans';
import { ageLabel } from '@/lib/workstreams';
import { MarkdownBlocks } from '@/components/plans/markdown';
import { PlanFrame } from '@/components/plans/plan-frame';
import { Toc } from '@/components/plans/toc';
import { DecisionBox, MetaLine, PhaseTracker } from '@/components/plans/parts';

export const dynamic = 'force-dynamic';

const ID_RE = /^[A-Za-z0-9_.-]{1,200}$/;

export async function generateMetadata({ params }: { params: Promise<{ planId: string }> }) {
  const { planId } = await params;
  return { title: `${planId.replace(/^[^-]+--/, '').replace(/-/g, ' ')} · Plans` };
}

export default async function PlanPage({ params }: { params: Promise<{ planId: string }> }) {
  const { planId } = await params;
  if (!ID_RE.test(planId)) notFound();
  const [got, listed] = await Promise.all([
    callGatewayAsTenant<PlanFull | { error?: string } | null>('plan_doc_get', null, { planId }),
    callGatewayAsTenant<{ plans: PlanCard[] } | null>('plan_doc_list', null, {}),
  ]);
  const missing = (got.ok && (!got.data || 'error' in got.data)) || /No plan/i.test(got.error ?? '');
  if (missing) notFound();
  if (!got.ok || !got.data) {
    return (
      <div className="mx-auto grid max-w-[900px] gap-3 py-10">
        <Crumbs />
        <p className="text-body text-[rgb(var(--text-primary))]">Couldn’t load this plan right now.</p>
        <p className="text-meta text-[rgb(var(--text-secondary))]">The plan store didn’t answer. Try again in a moment.</p>
      </div>
    );
  }
  // plan_doc_get returns the stored plan; the stage and phase line are computed (as the list does).
  const raw = got.data as PlanFull;
  const plan: PlanFull = { ...raw, phases: raw.phases ?? [], history: raw.history ?? [], stage: planStage(raw.phases ?? [], !!raw.archived), progress: phaseSummary(raw.phases ?? []) };
  const { prev, next } = neighbours(listed.data?.plans ?? [], plan.planId);
  const md = plan.format === 'md' ? planSections(parseMarkdown(plan.body)) : null;
  const eyebrow = [KIND_LABEL[plan.kind], plan.decision ? DECISION_LABEL[plan.decision.state] : STAGE_LABEL[plan.stage], plan.progress].filter(Boolean).join(' · ');

  return (
    <article className="mx-auto grid max-w-[1180px] gap-8 pb-16">
      <Crumbs product={plan.product} title={plan.title} />

      <header className="grid max-w-[900px] gap-2.5">
        <span className="font-plan-mono text-label uppercase tracking-[0.08em] text-[rgb(var(--accent))]">{eyebrow}</span>
        {/* An HTML plan opens with its own hero inside the frame: keep this header to one line. */}
        <h1 className={md ? 'font-plan-display text-title font-semibold text-balance text-[rgb(var(--text-primary))]' : 'text-body font-semibold text-[rgb(var(--text-primary))]'}>{plan.title}</h1>
        {md && (md.lede.length > 0 ? (
          <div className="grid gap-3 text-body text-[rgb(var(--text-secondary))]"><MarkdownBlocks blocks={md.lede} /></div>
        ) : (
          plan.summary && <p className="max-w-[68ch] text-body text-[rgb(var(--text-secondary))]">{plan.summary}</p>
        ))}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <MetaLine plan={plan} />
          {plan.workstreamId && (
            <Link href={`/?stream=${encodeURIComponent(plan.workstreamId)}`} className="text-meta font-medium text-[rgb(var(--accent))] hover:underline">
              Open its workstream →
            </Link>
          )}
        </div>
        {plan.truncated && <p className="text-label text-[rgb(var(--warn))]">This plan is longer than the app shows; the end is cut. The full file is in the repo.</p>}
      </header>

      {plan.kind === 'mock' && <div className="max-w-[900px]"><DecisionBox decision={plan.decision} /></div>}
      {plan.phases.length > 0 && <div className="max-w-[900px]"><PhaseTracker phases={plan.phases} progress={plan.progress} /></div>}

      {md ? (
        <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_13rem]">
          <div className="lg:order-2">
            <Toc items={md.sections.map((s) => ({ id: s.id, title: s.title }))} />
          </div>
          <div className="grid min-w-0 max-w-[900px] gap-9 text-body leading-relaxed text-[rgb(var(--text-primary))]">
            {md.sections.length === 0 && md.lede.length === 0 && <p className="text-[rgb(var(--text-muted))]">This plan is empty.</p>}
            {md.sections.map((s) => (
              <section key={s.id} id={s.id} aria-labelledby={`${s.id}-h`} className="grid min-w-0 scroll-mt-24 gap-3">
                <h2 id={`${s.id}-h`} className="font-plan-display text-body font-semibold text-balance">{s.title}</h2>
                <MarkdownBlocks blocks={s.blocks} />
              </section>
            ))}
          </div>
        </div>
      ) : (
        <PlanFrame planId={plan.planId} title={plan.title} wide={plan.kind === 'mock'} />
      )}

      {plan.history.length > 0 && (
        <details className="group max-w-[900px] rounded-xl border border-[rgb(var(--border-subtle))] p-4">
          <summary className="flex min-h-tap cursor-pointer list-none items-center gap-2 text-meta text-[rgb(var(--text-secondary))]">
            Changes · {plan.history.length}
            <span aria-hidden="true" className="ml-auto text-[rgb(var(--text-muted))] group-open:rotate-90">›</span>
          </summary>
          <ol className="mt-3 grid list-none gap-2 p-0">
            {[...plan.history].reverse().map((h, i) => (
              <li key={`${h.at}-${i}`} className="grid grid-cols-[6rem_minmax(0,1fr)] gap-3 text-meta">
                <time dateTime={h.at} className="font-plan-mono text-label text-[rgb(var(--text-muted))]">{ageLabel(h.at)}</time>
                <span className="text-[rgb(var(--text-primary))] [overflow-wrap:anywhere]">{h.text}{h.by && <span className="text-[rgb(var(--text-muted))]"> · {h.by}</span>}</span>
              </li>
            ))}
          </ol>
          {plan.path && <p className="mt-3 font-plan-mono text-label text-[rgb(var(--text-muted))] [overflow-wrap:anywhere]">{plan.repo} · {plan.path}</p>}
        </details>
      )}

      {(prev || next) && (
        <nav aria-label={`More in ${plan.product}`} className="grid max-w-[900px] gap-3 sm:grid-cols-2">
          {prev ? <Neighbour plan={prev} dir="prev" /> : <span className="hidden sm:block" />}
          {next && <Neighbour plan={next} dir="next" />}
        </nav>
      )}
    </article>
  );
}

function Crumbs({ product, title }: { product?: string; title?: string }) {
  return (
    <nav aria-label="Plan location" className="min-w-0 text-meta text-[rgb(var(--text-muted))]">
      <ol className="m-0 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 p-0">
        <li className="list-none"><Link href="/plans" className="hover:text-[rgb(var(--text-primary))] hover:underline">Plans</Link></li>
        {product && (
          <li className="flex list-none items-center gap-1.5">
            <span aria-hidden="true">›</span>
            <Link href={`/plans?product=${encodeURIComponent(product)}`} className="hover:text-[rgb(var(--text-primary))] hover:underline">{product}</Link>
          </li>
        )}
        {title && (
          <li className="flex min-w-0 list-none items-center gap-1.5">
            <span aria-hidden="true">›</span>
            <span aria-current="page" className="min-w-0 truncate text-[rgb(var(--text-secondary))]">{title}</span>
          </li>
        )}
      </ol>
    </nav>
  );
}

function Neighbour({ plan, dir }: { plan: PlanCard; dir: 'prev' | 'next' }) {
  return (
    <Link
      href={`/plans/${encodeURIComponent(plan.planId)}`}
      rel={dir}
      className={`grid min-w-0 gap-1 rounded-xl border border-[rgb(var(--border-subtle))] p-4 transition-colors hover:border-[rgb(var(--border-strong))] ${dir === 'next' ? 'sm:text-right' : ''}`}
    >
      <span className="font-plan-mono text-label uppercase tracking-wider text-[rgb(var(--text-muted))]">{dir === 'prev' ? '← Previous' : 'Next →'} · {KIND_GROUP[plan.kind]}</span>
      <span className="text-meta font-semibold text-[rgb(var(--text-primary))] [overflow-wrap:anywhere]">{plan.title}</span>
    </Link>
  );
}
