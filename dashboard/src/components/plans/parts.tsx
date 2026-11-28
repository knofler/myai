// Small shared pieces of the Plans pages: stage + kind chips, the phase
// tracker ("done / doing / next" at the top of a plan), and a design mock's
// decision box (awaiting your pick / picked / built).
import { cn } from '@/lib/utils';
import { ageLabel } from '@/lib/workstreams';
import { DECISION_LABEL, KIND_LABEL, STAGE_LABEL, type PlanCard, type PlanDecision, type PlanPhase, type PlanStage } from '@/lib/plans';

const STAGE_TONE: Record<PlanStage, string> = {
  doing: 'bg-[rgb(var(--accent))]/12 text-[rgb(var(--accent))]',
  next: 'bg-[rgb(var(--warn))]/12 text-[rgb(var(--warn))]',
  done: 'bg-[rgb(var(--ok))]/12 text-[rgb(var(--ok))]',
  reference: 'border border-[rgb(var(--border-subtle))] text-[rgb(var(--text-muted))]',
  archived: 'border border-dashed border-[rgb(var(--border-subtle))] text-[rgb(var(--text-muted))]',
};

const chip = 'inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 font-plan-mono text-label';

export function StageChip({ stage }: { stage: PlanStage }) {
  return <span className={cn(chip, STAGE_TONE[stage])}>{STAGE_LABEL[stage]}</span>;
}

export function DecisionChip({ decision }: { decision?: PlanDecision }) {
  if (!decision) return null;
  const tone = decision.state === 'awaiting' ? 'bg-[rgb(var(--warn))]/15 text-[rgb(var(--warn))]' : decision.state === 'built' ? 'bg-[rgb(var(--ok))]/12 text-[rgb(var(--ok))]' : 'bg-[rgb(var(--accent))]/12 text-[rgb(var(--accent))]';
  return <span className={cn(chip, tone)}>{DECISION_LABEL[decision.state]}</span>;
}

export function KindChip({ kind }: { kind: PlanCard['kind'] }) {
  return <span className={cn(chip, 'border border-[rgb(var(--border-subtle))] text-[rgb(var(--text-secondary))]')}>{KIND_LABEL[kind]}</span>;
}

const PHASE_DOT: Record<PlanPhase['status'], string> = {
  done: 'bg-[rgb(var(--ok))] text-white',
  doing: 'bg-[rgb(var(--accent))] text-[rgb(var(--accent-fg))]',
  next: 'border-2 border-[rgb(var(--warn))] text-[rgb(var(--warn))]',
  later: 'border border-[rgb(var(--border-strong))] text-[rgb(var(--text-muted))]',
};
const PHASE_WORD: Record<PlanPhase['status'], string> = { done: 'Done', doing: 'Now', next: 'Next', later: 'Later' };

/** Every phase in order, each marked done / now / next / later. Wraps; never scrolls sideways. */
export function PhaseTracker({ phases, progress }: { phases: PlanPhase[]; progress?: string }) {
  if (!phases.length) return null;
  return (
    <section aria-labelledby="phases-h" className="grid gap-3 rounded-xl border border-[rgb(var(--border-subtle))] bg-[rgb(var(--bg-surface))] p-4">
      <h2 id="phases-h" className="flex flex-wrap items-baseline justify-between gap-2 font-plan-display text-body font-semibold">
        Where it stands
        {progress && <span className="font-plan-mono text-label font-normal text-[rgb(var(--text-muted))]">{progress}</span>}
      </h2>
      <ol className="m-0 grid list-none gap-2 p-0 sm:grid-cols-2 lg:grid-cols-3">
        {phases.map((p, i) => (
          <li key={`${p.name}-${i}`} className={cn('flex min-w-0 gap-2.5 rounded-lg p-2', p.status === 'doing' && 'bg-[rgb(var(--accent))]/8')}>
            <span aria-hidden="true" className={cn('mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-label font-bold', PHASE_DOT[p.status])}>
              {p.status === 'done' ? '✓' : i + 1}
            </span>
            <span className="grid min-w-0 gap-0.5">
              <span className="text-meta font-semibold text-[rgb(var(--text-primary))] [overflow-wrap:anywhere]">
                <span className="sr-only">{PHASE_WORD[p.status]}: </span>
                {p.name}
              </span>
              <span className="text-label text-[rgb(var(--text-muted))] [overflow-wrap:anywhere]">
                {PHASE_WORD[p.status]}
                {p.note && <> · {p.note}</>}
              </span>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** A design mock's decision: awaiting your pick, picked (with the operator's choices), or built. */
export function DecisionBox({ decision }: { decision?: PlanDecision }) {
  if (!decision) return null;
  const when = decision.pickedAt ? new Date(decision.pickedAt).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', timeZone: 'Australia/Sydney' }) : null;
  return (
    <section
      aria-label="Decision"
      className={cn(
        'grid gap-1 rounded-xl border p-4',
        decision.state === 'awaiting' ? 'border-[rgb(var(--warn))]/50 bg-[rgb(var(--warn))]/8' : 'border-[rgb(var(--accent))]/50 bg-[rgb(var(--bg-surface))]',
      )}
    >
      <span className="font-plan-mono text-label uppercase tracking-wider text-[rgb(var(--text-muted))]">Decision</span>
      <p className="text-body font-semibold text-[rgb(var(--text-primary))]">
        {DECISION_LABEL[decision.state]}
        {decision.picks && <span className="font-normal">: {decision.picks}</span>}
        {when && decision.state !== 'awaiting' && <span className="font-normal text-[rgb(var(--text-secondary))]"> · {when}</span>}
      </p>
      {decision.note && <p className="text-meta text-[rgb(var(--text-secondary))]">{decision.note}</p>}
    </section>
  );
}

/** "updated 2 h ago · owner tech · ai_management" */
export function MetaLine({ plan }: { plan: Pick<PlanCard, 'updatedAt' | 'ownerLane' | 'repo'> }) {
  return (
    <span className="text-label text-[rgb(var(--text-muted))]">
      {[`updated ${ageLabel(plan.updatedAt)}`, plan.ownerLane && `owner ${plan.ownerLane}`, plan.repo].filter(Boolean).join(' · ')}
    </span>
  );
}
