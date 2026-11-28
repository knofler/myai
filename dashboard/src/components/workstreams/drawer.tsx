'use client';

// WorkstreamDrawer — one stream in full (mock section 2): the plain Timeline
// first, then Details (the technical record — PRs, test counts, raw results —
// one tap away and never on the card), then Links. Loads
// GET /api/workstreams/[streamId] when opened.
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Sheet } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import { ageLabel, STAGE_LABEL, type StreamFull } from '@/lib/workstreams';

type Tab = 'timeline' | 'details' | 'links';
type LinkedPlan = { planId: string; title: string; kind: string; progress?: string };

export function WorkstreamDrawer({ streamId, onClose }: { streamId: string | null; onClose: () => void }) {
  const [stream, setStream] = useState<StreamFull | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('timeline');
  const [plans, setPlans] = useState<LinkedPlan[]>([]);

  useEffect(() => {
    if (!streamId) return;
    let live = true;
    setStream(null);
    setError(null);
    setTab('timeline');
    setPlans([]);
    // The plan(s) this work follows (Plans pages link back with ?stream=).
    fetch(`/api/plans?workstreamId=${encodeURIComponent(streamId)}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => live && Array.isArray(b?.plans) && setPlans(b.plans as LinkedPlan[]))
      .catch(() => undefined);
    fetch(`/api/workstreams/${encodeURIComponent(streamId)}`, { cache: 'no-store' })
      .then(async (r) => {
        const body = await r.json().catch(() => null);
        if (!live) return;
        if (!r.ok) setError(body?.error ?? 'Couldn’t load this workstream.');
        else setStream(body as StreamFull);
      })
      .catch(() => live && setError('Couldn’t load this workstream.'));
    return () => {
      live = false;
    };
  }, [streamId]);

  const tabs: Array<{ id: Tab; label: string; n?: number }> = [
    { id: 'timeline', label: 'Timeline', n: stream?.history.length },
    { id: 'details', label: 'Details', n: stream?.details.length },
    { id: 'links', label: 'Links', n: (stream?.links.length ?? 0) + plans.length || undefined },
  ];

  return (
    <Sheet open={!!streamId} onClose={onClose} side="right" title={stream?.title ?? 'Workstream'} className="w-[34rem]! max-w-full! sm:max-w-[90vw]!">
      {error && <p className="p-4 text-meta text-[rgb(var(--err))]">{error}</p>}
      {!error && !stream && <p className="p-4 text-meta text-[rgb(var(--text-muted))]" aria-busy="true">Loading…</p>}
      {stream && (
        <div className="flex flex-col">
          <div className="space-y-1 border-b border-[rgb(var(--border-subtle))] p-4">
            <p className="text-label font-semibold uppercase tracking-wider text-[rgb(var(--accent))]">
              {STAGE_LABEL[stream.stage]}
              {stream.progress && <> · {stream.progress}</>}
            </p>
            <p className="text-meta text-[rgb(var(--text-secondary))]">
              {[stream.ownerLane && `owner ${stream.ownerLane}`, stream.repo, `updated ${ageLabel(stream.updatedAt)}`].filter(Boolean).join(' · ')}
            </p>
            {stream.statusLine && <p className="pt-1 text-body text-[rgb(var(--text-primary))]">{stream.statusLine}</p>}
            {stream.nextStep && (
              <p className="text-meta text-[rgb(var(--text-primary))]">
                <span className="text-[rgb(var(--text-muted))]">Next: </span>
                {stream.nextStep}
              </p>
            )}
            {plans.map((p) => (
              <Link key={p.planId} href={`/plans/${encodeURIComponent(p.planId)}`} className="block pt-1 text-meta font-medium text-[rgb(var(--accent))] hover:underline [overflow-wrap:anywhere]">
                {p.kind === 'mock' ? 'Design' : 'Plan'}: {p.title}
                {p.progress && <span className="font-normal text-[rgb(var(--text-muted))]"> · {p.progress}</span>} →
              </Link>
            ))}
          </div>

          <div role="tablist" aria-label="Workstream views" className="flex gap-5 border-b border-[rgb(var(--border-subtle))] px-4">
            {tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                onClick={() => setTab(t.id)}
                className={cn(
                  'min-h-tap text-meta',
                  tab === t.id ? 'font-semibold text-[rgb(var(--text-primary))] shadow-[inset_0_-2px_0_rgb(var(--accent))]' : 'text-[rgb(var(--text-muted))]',
                )}
              >
                {t.label}
                {t.n ? ` · ${t.n}` : ''}
              </button>
            ))}
          </div>

          {tab === 'timeline' && (
            <ol className="space-y-4 p-4">
              {stream.history.length === 0 && <li className="text-meta text-[rgb(var(--text-muted))]">No updates yet.</li>}
              {[...stream.history].reverse().map((h, i) => (
                <li key={`${h.at}-${i}`} className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-3">
                  <time className="font-mono text-label text-[rgb(var(--text-muted))]" dateTime={h.at}>
                    {ageLabel(h.at)}
                  </time>
                  <div className="min-w-0">
                    <p className="text-label font-semibold text-[rgb(var(--accent))]">{STAGE_LABEL[h.stage] ?? h.stage}</p>
                    <p className="text-meta text-[rgb(var(--text-primary))] [overflow-wrap:anywhere]">{h.text}</p>
                  </div>
                </li>
              ))}
            </ol>
          )}

          {tab === 'details' && (
            <ol className="space-y-2 p-4 font-mono text-label text-[rgb(var(--text-secondary))]">
              {stream.details.length === 0 && <li className="font-sans text-meta text-[rgb(var(--text-muted))]">Nothing technical recorded.</li>}
              {[...stream.details].reverse().map((d, i) => (
                <li key={`${d.at}-${i}`} className="[overflow-wrap:anywhere]">
                  <span className="text-[rgb(var(--text-muted))]">{ageLabel(d.at)} · {d.source} · </span>
                  {d.text}
                </li>
              ))}
            </ol>
          )}

          {tab === 'links' && (
            <ul className="space-y-2 p-4">
              {stream.links.length === 0 && plans.length === 0 && <li className="text-meta text-[rgb(var(--text-muted))]">No links yet.</li>}
              {plans.map((p) => (
                <li key={p.planId} className="text-meta [overflow-wrap:anywhere]">
                  <Link href={`/plans/${encodeURIComponent(p.planId)}`} className="font-medium text-[rgb(var(--accent))] hover:underline">
                    {p.kind === 'mock' ? 'Design' : 'Plan'}: {p.title} →
                  </Link>
                </li>
              ))}
              {stream.links.map((l) => (
                <li key={`${l.label}-${l.url ?? l.localPath}`} className="text-meta [overflow-wrap:anywhere]">
                  {l.url ? (
                    <a href={l.url} target="_blank" rel="noreferrer" className="font-medium text-[rgb(var(--accent))] hover:underline">
                      {l.label} ↗
                    </a>
                  ) : (
                    <span className="text-[rgb(var(--text-primary))]">
                      {l.label} <code className="font-mono text-label text-[rgb(var(--text-muted))]">{l.localPath}</code>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Sheet>
  );
}
