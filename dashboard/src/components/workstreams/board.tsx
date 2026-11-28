'use client';

// WorkstreamsBoard — the top of Today (operator picks 2026-10-28): the pinned
// "Waiting on you" strip, then one card per piece of work — stage columns from
// lg, one list with stage chips below it (no sideways scroll at 375). A card
// opens the drawer (Timeline · Details · Links). Answering a waiting question
// from here is a later phase: the strip is read-only for now.
import { useState } from 'react';
import { cn } from '@/lib/utils';
import {
  ageLabel,
  COLUMNS,
  groupStreams,
  progressPercent,
  STAGE_LABEL,
  waitingItems,
  type StreamCard,
} from '@/lib/workstreams';
import { WorkstreamDrawer } from '@/components/workstreams/drawer';

/** Cards shown in the phone list before "Show all" (Today was ~11k px tall at 390). */
export const PHONE_CARD_CAP = 8;

const TONE_DOT: Record<string, string> = {
  accent: 'bg-[rgb(var(--accent))]',
  warn: 'bg-[rgb(var(--warn))]',
  muted: 'bg-[rgb(var(--text-muted))]',
};

function WaitingStrip({ streams, onOpen }: { streams: StreamCard[]; onOpen: (id: string) => void }) {
  const items = waitingItems(streams);
  if (items.length === 0) return null;
  return (
    <section
      aria-labelledby="waiting-h"
      className="space-y-3 rounded-2xl border border-[rgb(var(--warn))]/40 bg-[rgb(var(--warn))]/10 p-4"
    >
      <h2 id="waiting-h" className="flex items-center gap-2 text-body font-semibold text-[rgb(var(--text-primary))]">
        <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-[rgb(var(--warn))] px-2 text-label font-bold text-white">
          {items.length}
        </span>
        Waiting on you
      </h2>
      <ul className="grid gap-3 md:grid-cols-2">
        {items.map((w, i) => (
          <li key={`${w.streamId}-${i}`}>
            <button
              type="button"
              onClick={() => onOpen(w.streamId)}
              className="flex h-full w-full flex-col gap-2 rounded-xl border border-[rgb(var(--border-subtle))] bg-[rgb(var(--bg-surface))] p-3 text-left transition-colors hover:border-[rgb(var(--border-strong))]"
            >
              <span className="text-label text-[rgb(var(--text-muted))]">
                {w.streamTitle}
                {w.lane && <> · from {w.lane}</>}
              </span>
              <span className="text-meta font-semibold text-[rgb(var(--text-primary))] [overflow-wrap:anywhere]">{w.question}</span>
              {(w.options?.length ?? 0) > 0 && (
                <span className="flex flex-wrap gap-1.5">
                  {w.options!.map((o) => (
                    <span
                      key={o}
                      className={cn(
                        'rounded-full border px-2.5 py-0.5 text-label',
                        o === w.recommended
                          ? 'border-[rgb(var(--accent))] font-semibold text-[rgb(var(--accent))]'
                          : 'border-[rgb(var(--border-subtle))] text-[rgb(var(--text-secondary))]',
                      )}
                    >
                      {o}
                      {o === w.recommended && ' (recommended)'}
                    </span>
                  ))}
                </span>
              )}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Card({ s, onOpen }: { s: StreamCard; onOpen: (id: string) => void }) {
  const pct = progressPercent(s.progress);
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen(s.streamId)}
        className="flex w-full flex-col gap-2 rounded-2xl border border-[rgb(var(--border-subtle))] bg-[rgb(var(--bg-surface))] p-4 text-left transition-colors hover:border-[rgb(var(--border-strong))]"
      >
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-label text-[rgb(var(--text-muted))]">
          {s.ownerLane && <span className="font-semibold text-[rgb(var(--accent))]">{s.ownerLane}</span>}
          {s.repo && <span className="[overflow-wrap:anywhere]">{s.repo}</span>}
          {(s.stage === 'waiting' || s.stage === 'blocked' || s.stage === 'paused') && (
            <span className={cn('font-semibold', s.stage === 'blocked' ? 'text-[rgb(var(--err))]' : 'text-[rgb(var(--warn))]')}>
              {STAGE_LABEL[s.stage]}
            </span>
          )}
        </span>
        <span className="text-body font-semibold leading-snug text-[rgb(var(--text-primary))] [overflow-wrap:anywhere]">{s.title}</span>
        {s.statusLine && <span className="text-meta leading-relaxed text-[rgb(var(--text-secondary))] [overflow-wrap:anywhere]">{s.statusLine}</span>}
        {s.nextStep && (
          <span className="text-meta text-[rgb(var(--text-primary))] [overflow-wrap:anywhere]">
            <span className="text-[rgb(var(--text-muted))]">Next: </span>
            {s.nextStep}
          </span>
        )}
        {pct !== null && (
          <span className="block h-1.5 overflow-hidden rounded-full bg-[rgb(var(--bg-hover))]" aria-label={`Progress: ${s.progress}`}>
            <span className="block h-full rounded-full bg-[rgb(var(--accent))]" style={{ width: `${pct}%` }} />
          </span>
        )}
        <span className="flex justify-between gap-2 text-label text-[rgb(var(--text-muted))]">
          <span>{s.progress ?? ''}</span>
          <span>{ageLabel(s.updatedAt)}</span>
        </span>
      </button>
    </li>
  );
}

export function WorkstreamsBoard({ streams, initialOpen }: { streams: StreamCard[]; initialOpen?: string }) {
  // `/?stream=<id>` (a plan's "Open its workstream") opens that drawer.
  const [open, setOpen] = useState<string | null>(initialOpen && streams.some((s) => s.streamId === initialOpen) ? initialOpen : null);
  const [chip, setChip] = useState<string>('all');
  const [showAll, setShowAll] = useState(false);
  const { columns, done } = groupStreams(streams);
  const active = columns.flatMap((c) => c.streams);
  const listed = chip === 'all' ? active : chip === 'done' ? done : (columns.find((c) => c.id === chip)?.streams ?? []);

  return (
    <div className="space-y-5">
      <WaitingStrip streams={streams} onOpen={setOpen} />

      {streams.length === 0 ? (
        <p className="rounded-2xl bg-[rgb(var(--bg-surface))]/60 px-4 py-5 text-center text-meta text-[rgb(var(--text-muted))]">
          Nothing tracked yet. Work shows up here as sessions start, plans are made and runner jobs pick things up.
        </p>
      ) : (
        <>
          {/* Desktop: stage columns. */}
          <div className="hidden gap-4 lg:grid lg:grid-cols-4">
            {columns.map((c) => (
              <section key={c.id} aria-label={c.label} className="min-w-0 space-y-3">
                <h2 className="flex items-center gap-2 text-label font-semibold uppercase tracking-wider text-[rgb(var(--text-muted))]">
                  <span aria-hidden="true" className={cn('h-2 w-2 rounded-full', TONE_DOT[c.tone])} />
                  {c.label} · {c.streams.length}
                </h2>
                <ul className="space-y-3">
                  {c.streams.map((s) => <Card key={s.streamId} s={s} onOpen={setOpen} />)}
                </ul>
              </section>
            ))}
          </div>

          {/* Phone + tablet: one list, filtered by stage chips. */}
          <div className="space-y-3 lg:hidden">
            <div role="group" aria-label="Filter by stage" className="flex flex-wrap gap-2">
              {[{ id: 'all', label: 'All', n: active.length }, ...columns.map((c) => ({ id: c.id, label: c.label, n: c.streams.length })), { id: 'done', label: 'Done', n: done.length }]
                .filter((c) => c.id === 'all' || c.n > 0)
                .map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    aria-pressed={chip === c.id}
                    onClick={() => setChip(c.id)}
                    className={cn(
                      'min-h-tap rounded-full border px-3 text-meta',
                      chip === c.id
                        ? 'border-[rgb(var(--accent))] bg-[rgb(var(--accent))]/10 font-semibold text-[rgb(var(--text-primary))]'
                        : 'border-[rgb(var(--border-subtle))] text-[rgb(var(--text-secondary))]',
                    )}
                  >
                    {c.label} {c.n}
                  </button>
                ))}
            </div>
            <ul className="space-y-3">
              {(showAll ? listed : listed.slice(0, PHONE_CARD_CAP)).map((s) => <Card key={s.streamId} s={s} onOpen={setOpen} />)}
            </ul>
            {!showAll && listed.length > PHONE_CARD_CAP && (
              <button
                type="button"
                onClick={() => setShowAll(true)}
                className="min-h-tap w-full rounded-xl border border-[rgb(var(--border-subtle))] text-meta text-[rgb(var(--text-secondary))]"
              >
                Show all {listed.length}
              </button>
            )}
          </div>

          {done.length > 0 && (
            <details className="group hidden rounded-2xl border border-dashed border-[rgb(var(--border-subtle))] p-4 lg:block">
              <summary className="flex min-h-tap cursor-pointer list-none items-center gap-2 text-meta text-[rgb(var(--text-secondary))]">
                <span aria-hidden="true">✓</span> Finished in the last 30 days · {done.length}
                <span aria-hidden="true" className="ml-auto text-[rgb(var(--text-muted))] group-open:rotate-90">›</span>
              </summary>
              <ul className="mt-3 grid gap-3 lg:grid-cols-3">
                {done.map((s) => <Card key={s.streamId} s={s} onOpen={setOpen} />)}
              </ul>
            </details>
          )}
        </>
      )}

      <WorkstreamDrawer streamId={open} onClose={() => setOpen(null)} />
    </div>
  );
}
