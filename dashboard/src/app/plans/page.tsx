// /plans — every plan, design mock, jam, brief and routine across the fleet's
// repos, in the hosted app (operator 2026-10-28: "so i dont need to go through
// the code to see the plan … whats been done, and what next"). Data: the
// gateway's plan_doc_list (Atlas on the hosted app; scripts/plans_sync.sh
// keeps it current). Routines below read the same Mongo collections as Work ›
// Schedule — recurring runner tasks, scheduled runs, the next plan days — so
// they work hosted too.
import Link from 'next/link';
import { callGatewayAsTenant } from '@/lib/gateway';
import { connectDB, PlanDay, RecurringTask, Schedule } from '@/lib/db';
import { getActiveTenant, tenantFilter } from '@/lib/tenant';
import { plansSummary, type PlanCard } from '@/lib/plans';
import { timeUntil } from '@/lib/format';
import { PageHeader } from '@/components/page-header';
import { PlansIndex } from '@/components/plans/index-view';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Plans' };

interface Routine {
  id: string;
  name: string;
  what: string;
  repo?: string;
  when?: string;
  on: boolean;
}

async function loadRoutines(): Promise<{ recurring: Routine[]; schedules: Routine[]; days: Routine[] } | null> {
  try {
    await connectDB();
    const tf = tenantFilter(await getActiveTenant());
    const [rec, sch, days] = await Promise.all([
      RecurringTask.find(tf).sort({ enabled: -1, nextFireAt: 1 }).limit(50).lean() as unknown as Promise<Array<{ recurringId: string; name: string; title: string; repo: string; cronExpr: string; enabled: boolean; nextFireAt?: Date }>>,
      Schedule.find(tf).sort({ enabled: -1, nextRun: 1 }).limit(50).lean() as unknown as Promise<Array<{ scheduleId: string; name: string; repo?: string; kind: string; cronExpr: string; enabled: boolean; nextRun?: Date }>>,
      PlanDay.find({ ...tf, status: { $in: ['enabled', 'blocked'] }, fireAt: { $gte: new Date(Date.now() - 86_400_000) } }).sort({ fireAt: 1 }).limit(20).lean() as unknown as Promise<Array<{ repo: string; day: number; focus: string; status: string; fireAt: Date }>>,
    ]);
    return {
      recurring: rec.map((r) => ({ id: r.recurringId, name: r.name, what: r.title, repo: r.repo, when: r.enabled && r.nextFireAt ? `next ${timeUntil(r.nextFireAt)} · ${r.cronExpr}` : r.cronExpr, on: r.enabled })),
      schedules: sch.map((s) => ({ id: s.scheduleId, name: s.name, what: s.kind, repo: s.repo, when: s.enabled && s.nextRun ? `next ${timeUntil(s.nextRun)} · ${s.cronExpr}` : s.cronExpr, on: s.enabled })),
      days: days.map((d) => ({ id: `${d.repo}-${d.day}`, name: `Day ${d.day}`, what: d.focus, repo: d.repo, when: timeUntil(d.fireAt), on: d.status === 'enabled' })),
    };
  } catch {
    return null;
  }
}

export default async function PlansPage({ searchParams }: { searchParams: Promise<{ product?: string; q?: string }> }) {
  const sp = await searchParams;
  const [listed, routines] = await Promise.all([callGatewayAsTenant<{ plans: PlanCard[] } | null>('plan_doc_list', null, {}), loadRoutines()]);
  const plans = listed.data?.plans ?? [];

  return (
    <div className="mx-auto grid max-w-[1180px] gap-8 pb-16">
      <PageHeader title="Plans" icon="docs" summary={listed.ok ? plansSummary(plans) : 'Couldn’t load the plans right now.'} subtitle="Every plan, design, jam, brief and routine, by product." />
      {listed.ok && <PlansIndex plans={plans} initialProduct={sp.product} initialQuery={sp.q} />}

      {routines && (routines.recurring.length > 0 || routines.schedules.length > 0 || routines.days.length > 0) && (
        <section id="routines" aria-labelledby="routines-h" className="grid scroll-mt-24 gap-4">
          <h2 id="routines-h" className="flex items-baseline justify-between gap-2 border-b border-[rgb(var(--border-subtle))] pb-2 font-plan-display text-body font-semibold text-[rgb(var(--text-primary))]">
            Routines
            <Link href="/work?tab=schedule" className="font-sans text-meta font-normal text-[rgb(var(--accent))] hover:underline">Manage in Work →</Link>
          </h2>
          <RoutineList label="Recurring runner tasks" items={routines.recurring} />
          <RoutineList label="Scheduled runs" items={routines.schedules} />
          <RoutineList label="Plan days coming up" items={routines.days} />
        </section>
      )}
    </div>
  );
}

function RoutineList({ label, items }: { label: string; items: Routine[] }) {
  if (!items.length) return null;
  return (
    <div className="grid gap-2">
      <h3 className="font-plan-mono text-label uppercase tracking-[0.08em] text-[rgb(var(--accent))]">{label} · {items.length}</h3>
      <ul className="m-0 grid list-none gap-1.5 p-0 md:grid-cols-2">
        {items.map((r) => (
          <li key={r.id} className="grid min-w-0 gap-0.5 rounded-xl border border-[rgb(var(--border-subtle))] bg-[rgb(var(--bg-surface))] px-3.5 py-2.5">
            <span className="flex min-w-0 items-baseline justify-between gap-2">
              <span className="min-w-0 text-meta font-semibold text-[rgb(var(--text-primary))] [overflow-wrap:anywhere]">{r.name}</span>
              <span className={`shrink-0 font-plan-mono text-label ${r.on ? 'text-[rgb(var(--ok))]' : 'text-[rgb(var(--text-muted))]'}`}>{r.on ? 'on' : 'off'}</span>
            </span>
            <span className="text-label text-[rgb(var(--text-secondary))] [overflow-wrap:anywhere]">{[r.what, r.repo].filter(Boolean).join(' · ')}</span>
            {r.when && <span className="font-plan-mono text-label text-[rgb(var(--text-muted))] [overflow-wrap:anywhere]">{r.when}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
