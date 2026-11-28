'use client';

// LanesPanel — "Lanes & swarm master" on /swarm's Live tab (MAIL_LANE_SONNET_
// MASTER brief, ACCEPTANCE 5 / ADDENDUM 5 / FINAL DECISION 4). One block per
// Mac: who holds swarm-coordinator:<host>, every lane's state, the mail
// router's counts, and — next to it — doorway's month-to-date cost against the
// cap, today's spend, live context size and last brain pointer.
//
// Visual language is the Control Room's (control-room.tsx): the same panel
// surface, state dots, rounded-full chips, dl grids and tone tokens. Nothing
// new is themed here. Polled every 10s from GET /api/swarm/lanes; everything a
// writer hasn't reported yet renders as "—" / "Not reporting", never an error.

import { useCallback, useEffect, useRef, useState } from 'react';
import { EmptyState } from '@/components/ui/card';
import { TONE, type Tone } from '@/components/ui/tone';
import { cn } from '@/lib/utils';
import { sydneyTime } from '@/lib/swarm-control';
import {
  ageText,
  tokensText,
  usd,
  type BudgetView,
  type ChatView,
  type HostCard,
  type LaneStatus,
  type LaneView,
  type LanesPanel as LanesPanelData,
  type LanesPanelResponse,
  type RouterView,
  ROUTER_CONTAINER,
  secondsSince,
} from '@/lib/lanes-panel';

const POLL_MS = 10_000;

const panel = 'rounded-[var(--radius)] border border-[rgb(var(--border-subtle))] bg-[rgb(var(--bg-raised))]';
const chip = 'rounded-full px-2 py-0.5 text-label font-semibold';
const mutedChip = 'bg-[rgb(var(--bg-hover))] text-[rgb(var(--text-secondary))]';
const dt = 'text-[rgb(var(--text-muted))]';
const dd = 'min-w-0 text-[rgb(var(--text-secondary))]';

const STATUS: Record<LaneStatus, { dot: string; label: string; chip: string }> = {
  busy: { dot: 'bg-[rgb(var(--accent))]', label: 'Busy', chip: cn(TONE.accent.box, TONE.accent.glyph) },
  idle: { dot: 'bg-[rgb(var(--text-muted))]', label: 'Idle', chip: mutedChip },
  dead: { dot: 'bg-[rgb(var(--err))]', label: 'Dead', chip: cn(TONE.err.box, TONE.err.glyph) },
  unknown: { dot: 'border border-dashed border-[rgb(var(--text-muted))]', label: 'No heartbeat', chip: mutedChip },
  up: { dot: 'bg-[rgb(var(--ok))]', label: 'Up', chip: cn(TONE.ok.box, TONE.ok.glyph) },
  down: { dot: 'bg-[rgb(var(--err))]', label: 'Down', chip: cn(TONE.err.box, TONE.err.glyph) },
  off: { dot: 'border border-dashed border-[rgb(var(--text-muted))]', label: 'Not running', chip: mutedChip },
};

// THE RULE (operator 2026-11-21): doorway (the decider) holds swarm-coordinator and is
// the master; the myai-mail router only carries the mail (mail-router lease).
const ROLE_LABEL: Record<NonNullable<LaneView['role']>, string> = { decider: 'Decider', comms: 'Comms', heavy: 'Heavy' };
const MASTER_TONE: Record<HostCard['masterState'], Tone> = { ok: 'ok', failover: 'warn', vacant: 'warn', breach: 'err' };

const DEAD_WHY: Record<NonNullable<LaneView['deadReason']>, string> = {
  router: 'mail reports it dead',
  'stale-tick': 'its swarm tick stopped',
  'no-session': 'expected on this Mac, no live session',
};

const FILL: Record<BudgetView['tone'], string> = {
  ok: 'bg-[rgb(var(--ok))]',
  warn: 'bg-[rgb(var(--warn))]',
  err: 'bg-[rgb(var(--err))]',
};

export function LanesPanel() {
  const [data, setData] = useState<LanesPanelResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const mounted = useRef(true);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/swarm/lanes', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as LanesPanelResponse;
      if (mounted.current) {
        setData(body);
        setFailed(false);
      }
    } catch {
      if (mounted.current) setFailed(true);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void load();
    const t = setInterval(() => void load(), POLL_MS);
    return () => {
      mounted.current = false;
      clearInterval(t);
    };
  }, [load]);

  return (
    <section aria-labelledby="lanes-master-h" className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h2 id="lanes-master-h" className="text-body font-semibold text-[rgb(var(--text-primary))]">
          Lanes &amp; swarm master
        </h2>
        {data?.available && (
          <span className="text-meta text-[rgb(var(--text-muted))]" aria-live="polite">
            Updated {sydneyTime(data.fetchedAt)} · every 10s
          </span>
        )}
      </div>
      {!data ? (
        failed ? (
          <EmptyState>The dashboard couldn’t load lane data. It retries every 10 seconds.</EmptyState>
        ) : (
          <div className={cn(panel, 'h-48 animate-pulse')} aria-busy="true" aria-label="Loading lanes and swarm master" />
        )
      ) : !data.available ? (
        <EmptyState>{data.reason}</EmptyState>
      ) : (
        <LanesPanelView panel={data.panel} partial={data.partial} />
      )}
    </section>
  );
}

/** Pure renderer — exported for tests (renderToStaticMarkup) and fixtures. */
export function LanesPanelView({ panel: data, partial = [] }: { panel: LanesPanelData; partial?: string[] }) {
  const now = new Date(data.generatedAt);
  return (
    <div className="space-y-6">
      {partial.length > 0 && (
        <p className="rounded-[var(--radius)] border border-[rgb(var(--border-subtle))] px-4 py-2.5 text-meta text-[rgb(var(--text-secondary))]">
          Not reporting right now: {partial.join(', ')}. The rest is live.
        </p>
      )}
      {data.hosts.length === 0 ? (
        <EmptyState>No Mac has reported a lane or a coordinator lease yet.</EmptyState>
      ) : (
        data.hosts.map((h) => <HostBlock key={h.key} host={h} now={now} />)
      )}
    </div>
  );
}

function HostBlock({ host, now }: { host: HostCard; now: Date }) {
  const dead = host.lanes.filter((l) => l.status === 'dead').length;
  return (
    <article aria-label={`${host.host}${host.label ? ` (${host.label})` : ''}`} className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(280px,340px)]">
      <div className={cn(panel, 'min-w-0 space-y-4 p-4')}>
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-body font-semibold text-[rgb(var(--text-primary))] [overflow-wrap:anywhere]">{host.host}</h3>
          {host.label && <span className={cn(chip, mutedChip)}>{host.label}</span>}
          {dead > 0 && (
            <span className={cn(chip, TONE.err.box, TONE.err.glyph)}>
              {dead} dead {dead === 1 ? 'lane' : 'lanes'}
            </span>
          )}
          <CoordinatorChip host={host} />
        </div>

        <p className="text-meta text-[rgb(var(--text-secondary))] [overflow-wrap:anywhere]">{host.masterLine}</p>
        <LeaseBlock host={host} />
        <RouterCounts router={host.router} now={now} />

        <div className="space-y-2">
          <h4 className="text-meta font-semibold text-[rgb(var(--text-primary))]">Lanes</h4>
          {host.lanes.length === 0 ? (
            <p className="text-meta text-[rgb(var(--text-muted))]">No lane has reported on this Mac yet.</p>
          ) : (
            <ul className="divide-y divide-[rgb(var(--border-subtle))] rounded-[var(--radius)] border border-[rgb(var(--border-subtle))]">
              {host.lanes.map((l) => (
                <LaneLine key={l.lane} lane={l} />
              ))}
            </ul>
          )}
        </div>
      </div>

      <DoorwayBlock budget={host.budget} chat={host.chat} now={now} />
    </article>
  );
}

function CoordinatorChip({ host }: { host: HostCard }) {
  const { router } = host;
  const mt = MASTER_TONE[host.masterState];
  const masterText =
    host.masterState === 'breach'
      ? 'Rule broken: router holds the badge'
      : host.masterState === 'vacant'
        ? `No master (should be ${host.masterLane})`
        : host.masterState === 'failover'
          ? `Master: ${host.masterLane} · failover`
          : `Master: ${host.masterLane}`;
  const commsTone: Tone = host.comms ? 'ok' : 'warn';
  return (
    <span className="ml-auto flex flex-wrap items-center gap-2">
      <span className={cn(chip, TONE[mt].box, TONE[mt].glyph)}>{masterText}</span>
      <span className={cn(chip, TONE[commsTone].box, TONE[commsTone].glyph)}>{host.comms ? `Comms: ${host.comms}` : 'No comms lease'}</span>
      <span
        className={cn(
          chip,
          !router.reporting ? mutedChip : router.up ? cn(TONE.ok.box, TONE.ok.glyph) : cn(TONE.err.box, TONE.err.glyph),
        )}
      >
        {!router.reporting ? 'mail not reporting' : router.up ? 'mail up' : 'mail down'}
      </span>
    </span>
  );
}

function LeaseBlock({ host }: { host: HostCard }) {
  const { lease, router } = host;
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-label sm:grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1fr)]">
      <dt className={dt} title="swarm-coordinator lease — the master's badge (doorway)">Master badge</dt>
      <dd className={cn(dd, 'truncate font-mono', host.masterState === 'breach' && TONE.err.glyph)} title={lease?.holder}>
        {lease ? lease.holder : 'Nobody holds swarm-coordinator for this Mac'}
      </dd>
      <dt className={dt}>Epoch</dt>
      <dd className={cn(dd, 'tabular-nums')}>{lease ? lease.epoch : '—'}</dd>
      <dt className={dt}>Held for</dt>
      <dd className={cn(dd, 'tabular-nums')}>{lease ? ageText(lease.heldSec) : '—'}</dd>
      <dt className={dt}>Heartbeat</dt>
      <dd className={cn(dd, 'tabular-nums', lease?.stale && TONE.warn.glyph)}>
        {lease?.heartbeatAgeSec != null ? `${ageText(lease.heartbeatAgeSec)} ago${lease.stale ? ' · stale' : ''}` : '—'}
      </dd>
      <dt className={dt} title={ROUTER_CONTAINER}>mail</dt>
      <dd className={cn(dd, router.reporting && !router.up && TONE.err.glyph)}>
        {!router.reporting ? 'Not reporting' : router.up ? 'Up' : router.pollStale ? 'Down · last poll too old' : 'Down'}
      </dd>
    </dl>
  );
}

function RouterCounts({ router, now }: { router: RouterView; now: Date }) {
  const mailAge = secondsSince(router.lastMailAt, now);
  const lastMail = mailAge != null ? `${ageText(mailAge)} ago` : '—';
  const items: { label: string; value: string; tone?: Tone }[] = [
    { label: 'Routed', value: router.routed == null ? '—' : String(router.routed) },
    { label: 'Escalated', value: router.escalated == null ? '—' : String(router.escalated), tone: router.escalated ? 'warn' : undefined },
    { label: 'Queued for decider', value: router.queuedForDecider == null ? '—' : String(router.queuedForDecider), tone: router.queuedForDecider ? 'warn' : undefined },
    { label: 'Last mail', value: lastMail },
  ];
  return (
    <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="mail counts">
      {items.map((i) => (
        <li key={i.label} className="rounded-[var(--radius)] bg-[rgb(var(--bg-hover))] px-3 py-2">
          <span className={cn('block text-body font-semibold tabular-nums text-[rgb(var(--text-primary))]', i.tone && TONE[i.tone].glyph)}>{i.value}</span>
          <span className="block text-label text-[rgb(var(--text-muted))]">{i.label}</span>
        </li>
      ))}
    </ul>
  );
}

function LaneLine({ lane }: { lane: LaneView }) {
  const s = STATUS[lane.status];
  const idle = lane.status === 'busy' ? 'active now' : lane.status === 'idle' && lane.idleSec != null ? `idle ${ageText(lane.idleSec)}` : '—';
  return (
    <li className="flex flex-col gap-1 px-3 py-2.5 text-meta sm:flex-row sm:items-center sm:gap-3">
      <span className="flex min-w-0 items-center gap-2 sm:w-44 sm:shrink-0">
        <span aria-hidden="true" className={cn('h-2.5 w-2.5 shrink-0 rounded-full', s.dot)} />
        <span className="truncate font-medium text-[rgb(var(--text-primary))]">{lane.lane}</span>
        {lane.isCoordinator && lane.role !== 'comms' && <span className={cn(chip, TONE.ok.box, TONE.ok.glyph)}>Master</span>}
        {lane.isCoordinator && lane.role === 'comms' && <span className={cn(chip, TONE.err.box, TONE.err.glyph)}>Holds badge · rule broken</span>}
        {lane.role === 'decider' && !lane.isCoordinator && <span className={cn(chip, mutedChip)}>{ROLE_LABEL.decider}</span>}
        {lane.role === 'comms' && <span className={cn(chip, mutedChip)}>{ROLE_LABEL.comms}</span>}
      </span>
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1 sm:flex-1">
        <span className={cn(chip, s.chip)} title={lane.deadReason ? DEAD_WHY[lane.deadReason] : undefined}>
          {s.label}
        </span>
        {lane.kind === 'container' ? (
          <span className="text-label text-[rgb(var(--text-muted))]">container {ROUTER_CONTAINER} · no model</span>
        ) : (
          <span className="tabular-nums text-[rgb(var(--text-secondary))]">{idle}</span>
        )}
        {lane.kind === 'session' && (lane.profile || lane.model || lane.tab) && (
          <span className="text-label text-[rgb(var(--text-muted))]">
            {lane.profile ?? '—'} · {lane.model ?? '—'} · {lane.tab ? `tab ${lane.tab}` : 'tab —'}
          </span>
        )}
        {lane.deadReason && <span className={cn('text-label', TONE.err.glyph)}>{DEAD_WHY[lane.deadReason]}</span>}
      </span>
    </li>
  );
}

function DoorwayBlock({ budget, chat, now }: { budget: BudgetView | null; chat: ChatView | null; now: Date }) {
  const pct = budget?.ratio != null ? Math.round(budget.ratio * 100) : null;
  const asOf = (iso: string | null) => {
    const age = secondsSince(iso, now);
    return age != null ? `as of ${ageText(age)} ago` : null;
  };
  return (
    <aside className={cn(panel, 'min-w-0 space-y-4 p-4')} aria-label="Doorway cost and context">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="text-body font-semibold text-[rgb(var(--text-primary))]">Doorway cost</h4>
        {budget?.paused && <span className={cn(chip, 'ml-auto', TONE.err.box, TONE.err.glyph)}>Routing paused</span>}
      </div>

      {!budget ? (
        <p className="text-meta text-[rgb(var(--text-muted))]">Not reporting — no budget figure from this Mac yet.</p>
      ) : (
        <div className="space-y-2">
          <p className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-3xl font-semibold leading-none tracking-tight tabular-nums text-[rgb(var(--text-primary))]">{usd(budget.fleetMtdUsd)}</span>
            <span className="text-meta text-[rgb(var(--text-secondary))]">of {usd(budget.capUsd)} this month · both Macs</span>
          </p>
          <div
            role="meter"
            aria-label="Doorway month-to-date spend, both Macs, against the shared monthly cap"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct ?? 0}
            aria-valuetext={pct != null ? `${pct}% of the cap` : 'unknown'}
          >
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[rgb(var(--bg-hover))]">
              <div className={cn('h-full rounded-full transition-[width] duration-700 ease-out', FILL[budget.tone])} style={{ width: `${Math.max(0, Math.min(1, budget.ratio ?? 0)) * 100}%` }} />
            </div>
          </div>
          <p className={cn('text-label', budget.tone === 'ok' ? 'text-[rgb(var(--text-muted))]' : TONE[budget.tone].glyph)}>
            {pct != null ? `${pct}% of the cap` : 'Cap use unknown'}
            {budget.paused ? ' · doorway is not woken for routing; decisions wait for your next message' : budget.tone === 'warn' ? ' · past the 70% warning line' : ''}
          </p>
        </div>
      )}

      {budget && budget.classes.length > 0 && (
        <ul className="space-y-1.5" aria-label="Doorway spend by job class, both Macs">
          {budget.classes.map((c) => (
            <li key={c.name} className="grid grid-cols-[5.5rem_minmax(0,1fr)_auto] items-center gap-2 text-label">
              <span className="truncate text-[rgb(var(--text-secondary))]">{c.name}</span>
              <span
                role="meter"
                aria-label={`${c.name} spend against its cap`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={c.ratio != null ? Math.round(c.ratio * 100) : 0}
                className="h-1 w-full overflow-hidden rounded-full bg-[rgb(var(--bg-hover))]"
              >
                <span className={cn('block h-full rounded-full', FILL[c.tone])} style={{ width: `${Math.max(0, Math.min(1, c.ratio ?? 0)) * 100}%` }} />
              </span>
              <span className={cn('tabular-nums', c.tone === 'ok' ? 'text-[rgb(var(--text-muted))]' : TONE[c.tone].glyph)}>
                {usd(c.spentUsd)} / {c.capUsd != null ? usd(c.capUsd) : '—'}{c.tone === 'err' ? ' · capped' : ''}
              </span>
            </li>
          ))}
        </ul>
      )}

      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-label">
        <dt className={dt}>This Mac</dt>
        <dd className={cn(dd, 'tabular-nums')}>{budget ? `${usd(budget.mtdUsd)} this month` : '—'}</dd>
        <dt className={dt}>Today</dt>
        <dd className={cn(dd, 'tabular-nums')}>{budget ? usd(budget.todayUsd) : '—'}</dd>
        <dt className={dt}>Live context</dt>
        <dd className={cn(dd, 'tabular-nums', chat?.contextHigh && TONE.warn.glyph)}>
          {chat?.contextTokens != null ? `${tokensText(chat.contextTokens)} tokens${chat.contextHigh ? ' · over 80k' : ''}` : '—'}
        </dd>
        <dt className={dt}>Brain pointer</dt>
        <dd className={cn(dd, 'font-mono')} title={chat?.pointerSha ?? undefined}>
          {chat?.pointerSha ? chat.pointerSha.slice(0, 8) : '—'}
        </dd>
        {chat?.summary && (
          <>
            <dt className={dt}>Last slice</dt>
            <dd className={cn(dd, '[overflow-wrap:anywhere]')}>{chat.summary}</dd>
          </>
        )}
      </dl>
      {(budget?.stale || chat?.stale) && (
        <p className={cn('text-label', TONE.warn.glyph)}>
          {[budget?.stale ? `Budget ${asOf(budget.updatedAt) ?? 'has no timestamp'}` : null, chat?.stale ? `Context ${asOf(chat.updatedAt) ?? 'has no timestamp'}` : null]
            .filter(Boolean)
            .join(' · ')}
        </p>
      )}
    </aside>
  );
}
