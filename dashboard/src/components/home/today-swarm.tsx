'use client';

// Today's swarm pieces (dashboard redesign phase 4): what the swarm is waiting
// on you for, and a one-card summary of who's doing what. Both read the same
// swarm_live snapshot as /swarm's Control Room, with the same Needs-you rules
// (lib/swarm-control deriveNeeds), so a decision appears in the same words on
// both screens.
import Link from 'next/link';
import { useState } from 'react';
import { SectionHead } from '@/components/ui/section-head';
import { Sheet } from '@/components/ui/sheet';
import { NeedCard } from '@/components/swarm/control-room';
import { useSwarmControl } from '@/components/swarm/use-swarm-control';
import { allCoordinators, deriveNeeds, type Need, type SwarmLive } from '@/lib/swarm-control';

const NEED_WORDS: Record<string, [string, string]> = {
  claim: ['stale claim', 'stale claims'],
  merge: ['ready to merge', 'ready to merge'],
  fix: ['failing check', 'failing checks'],
};

/** "5 stale claims · 1 ready to merge" — the phone's one-row summary. */
export function needsLine(needs: Pick<Need, 'kind'>[]): string {
  const counts = new Map<string, number>();
  for (const n of needs) counts.set(n.kind, (counts.get(n.kind) ?? 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${n} ${(NEED_WORDS[k] ?? [k, k])[n === 1 ? 0 : 1]}`)
    .join(' · ');
}

const quiet =
  'rounded-2xl bg-[rgb(var(--bg-surface))]/60 px-4 py-5 text-center text-meta text-[rgb(var(--text-muted))]';

export function TodaySwarmNeeds() {
  const data = useSwarmControl();
  const needs = data?.available ? deriveNeeds(data.live) : [];
  return (
    <section aria-labelledby="today-needs-h" className="space-y-3">
      <SectionHead title="Needs you · today" count={needs.length} href="/swarm" linkLabel="Open Swarm ›" tone="warn" />
      {data === null ? (
        <p className={quiet} aria-busy="true">Checking the swarm…</p>
      ) : !data.available ? (
        <p className={quiet}>Swarm decisions appear here once the gateway serves live swarm data.</p>
      ) : needs.length === 0 ? (
        <p className={quiet}>Nothing from the swarm is waiting on you.</p>
      ) : (
        <>
          {/* Phone: one row that opens the list in a sheet (the full list made Today ~11k px tall). */}
          <PhoneNeeds needs={needs} />
          <ul className="hidden space-y-3 lg:block">
            {needs.map((n) => (
              <NeedCard key={n.id} need={n} />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function PhoneNeeds({ needs }: { needs: Need[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="lg:hidden">
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex min-h-tap w-full items-center gap-3 rounded-2xl border border-[rgb(var(--border-subtle))] bg-[rgb(var(--bg-surface))] px-4 py-3 text-left"
      >
        <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-[rgb(var(--warn))] px-2 text-label font-bold text-white">{needs.length}</span>
        <span className="min-w-0 flex-1 text-meta text-[rgb(var(--text-primary))] [overflow-wrap:anywhere]">System · {needsLine(needs)}</span>
        <span aria-hidden="true" className="text-[rgb(var(--text-muted))]">›</span>
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} side="bottom" title="Needs you · today">
        <ul className="space-y-3 p-4">
          {needs.map((n) => (
            <NeedCard key={n.id} need={n} />
          ))}
        </ul>
      </Sheet>
    </div>
  );
}

function summary(live: SwarmLive) {
  const count = (s: string) => live.lanes.filter((l) => l.state === s).length;
  return {
    coordinators: allCoordinators(live),
    busy: count('busy'),
    idle: count('idle'),
    unknown: count('unknown'),
    claims: live.claims.filter((c) => !c.stale).length,
    unread: live.mail.unread,
  };
}

export function TodaySwarmSummary() {
  const data = useSwarmControl();
  if (!data?.available) return null;
  const s = summary(data.live);
  return (
    <section aria-labelledby="today-swarm-h" className="space-y-3">
      <h2 id="today-swarm-h" className="text-body font-semibold text-[rgb(var(--text-primary))]">
        Swarm
      </h2>
      <Link
        href="/swarm"
        className="tap-press block space-y-2 rounded-2xl border border-[rgb(var(--border-subtle))] bg-[rgb(var(--bg-surface))] p-4 transition-colors hover:border-[rgb(var(--border-strong))]"
      >
        <p className="text-meta text-[rgb(var(--text-primary))]">
          {s.coordinators.length === 0
            ? 'No coordinator'
            : s.coordinators.map((c) => `${c.lane} on ${c.host}`).join(' · ')}{' '}
          <span className="text-[rgb(var(--text-muted))]">coordinating</span>
        </p>
        <p className="text-meta text-[rgb(var(--text-secondary))]">
          {s.busy} working · {s.idle} idle{s.unknown > 0 ? ` · ${s.unknown} not reporting` : ''}
        </p>
        <p className="text-label text-[rgb(var(--text-muted))]">
          {s.claims} {s.claims === 1 ? 'file' : 'files'} claimed · {s.unread} unread mail
        </p>
        <span className="text-label font-medium text-[rgb(var(--accent))]">Open Swarm →</span>
      </Link>
    </section>
  );
}
