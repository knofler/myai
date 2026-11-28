// Renders lib/plan-markdown.ts's tree in the plan-page look (plan/visual/cairn-plan
// .html and fleet-sim-plan.html): one reading column, mono uppercase table
// heads, tinted inline code, quotes as the "already built" callout box,
// mermaid fences as diagrams. React elements only — no raw HTML.
import Link from 'next/link';
import { Fragment, type ReactNode } from 'react';
import type { Block, Inline } from '@/lib/plan-markdown';
import { Mermaid } from '@/components/plans/mermaid';

export function InlineNodes({ nodes }: { nodes: Inline[] }) {
  return (
    <>
      {nodes.map((n, i) => {
        switch (n.t) {
          case 'text':
            return <Fragment key={i}>{n.v}</Fragment>;
          case 'code':
            return (
              <code key={i} className="rounded bg-[rgb(var(--accent))]/12 px-1.5 py-px font-plan-mono text-[0.85em] [overflow-wrap:anywhere]">
                {n.v}
              </code>
            );
          case 'strong':
            return <strong key={i} className="font-semibold text-[rgb(var(--text-primary))]"><InlineNodes nodes={n.c} /></strong>;
          case 'em':
            return <em key={i}><InlineNodes nodes={n.c} /></em>;
          case 'del':
            return <del key={i} className="text-[rgb(var(--text-muted))]"><InlineNodes nodes={n.c} /></del>;
          case 'br':
            return <br key={i} />;
          case 'link': {
            const external = /^https?:|^mailto:/i.test(n.href);
            const cls = 'font-medium text-[rgb(var(--accent))] underline-offset-2 hover:underline [overflow-wrap:anywhere]';
            return external ? (
              <a key={i} href={n.href} target="_blank" rel="noreferrer noopener" className={cls}><InlineNodes nodes={n.c} /></a>
            ) : n.href.startsWith('#') ? (
              <a key={i} href={n.href} className={cls}><InlineNodes nodes={n.c} /></a>
            ) : (
              // A relative link points into the repo, which the app doesn't serve: show it, don't break it.
              <span key={i} className="font-medium text-[rgb(var(--text-primary))]" title={n.href}><InlineNodes nodes={n.c} /></span>
            );
          }
        }
      })}
    </>
  );
}

const ALIGN = { left: 'text-left', center: 'text-center', right: 'text-right' } as const;

export function MarkdownBlocks({ blocks }: { blocks: Block[] }): ReactNode {
  return blocks.map((b, i) => <MarkdownBlock key={i} b={b} />);
}

function MarkdownBlock({ b }: { b: Block }): ReactNode {
  switch (b.t) {
    case 'heading': {
      const cls = 'scroll-mt-24 text-balance';
      if (b.level <= 2) return <h2 id={b.id} className={`${cls} font-plan-display text-body font-semibold`}><InlineNodes nodes={b.c} /></h2>;
      if (b.level === 3) return <h3 id={b.id} className={`${cls} pt-2 text-body font-semibold text-[rgb(var(--text-primary))]`}><InlineNodes nodes={b.c} /></h3>;
      return <h4 id={b.id} className={`${cls} pt-1 font-plan-mono text-label font-semibold uppercase tracking-wider text-[rgb(var(--text-secondary))]`}><InlineNodes nodes={b.c} /></h4>;
    }
    case 'para':
      return <p className="max-w-[68ch] [overflow-wrap:anywhere]"><InlineNodes nodes={b.c} /></p>;
    case 'hr':
      return <hr className="border-[rgb(var(--border-subtle))]" />;
    case 'code':
      if (b.lang === 'mermaid') return <Mermaid code={b.v} />;
      return (
        <pre className="m-0 overflow-x-auto rounded-lg border border-[rgb(var(--border-subtle))] bg-[rgb(var(--bg-surface))] p-3.5 font-plan-mono text-label leading-relaxed text-[rgb(var(--text-secondary))]">
          <code>{b.v}</code>
        </pre>
      );
    case 'quote':
      return (
        <blockquote className="m-0 grid gap-2 rounded-lg bg-[rgb(var(--accent))]/10 px-4 py-3.5 text-meta text-[rgb(var(--text-secondary))]">
          <MarkdownBlocks blocks={b.blocks} />
        </blockquote>
      );
    case 'list': {
      const items = b.items.map((it, k) => (
        <li key={k} className={it.task ? 'flex list-none gap-2' : 'pl-1'}>
          {it.task && (
            <span
              aria-label={it.task === 'done' ? 'Done' : it.task === 'doing' ? 'In progress' : 'Not done'}
              className={
                it.task === 'done'
                  ? 'mt-1 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded bg-[rgb(var(--ok))] text-label font-bold text-white'
                  : it.task === 'doing'
                    ? 'mt-1 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border-2 border-[rgb(var(--accent))] after:block after:h-1.5 after:w-1.5 after:rounded-full after:bg-[rgb(var(--accent))]'
                    : 'mt-1 inline-block h-4 w-4 shrink-0 rounded border border-[rgb(var(--border-strong))]'
              }
            >
              {it.task === 'done' ? '✓' : ''}
            </span>
          )}
          <div className="grid min-w-0 gap-1.5"><MarkdownBlocks blocks={it.blocks} /></div>
        </li>
      ));
      const cls = `m-0 grid gap-1.5 ${b.items.every((it) => it.task) ? 'pl-0' : 'pl-5'}`;
      return b.ordered ? <ol start={b.start} className={`${cls} list-decimal`}>{items}</ol> : <ul className={`${cls} list-disc`}>{items}</ul>;
    }
    case 'table':
      return (
        <div className="min-w-0 overflow-x-auto">
          <table className="w-full border-collapse text-meta [font-variant-numeric:tabular-nums]">
            <thead>
              <tr>
                {b.head.map((h, k) => (
                  <th key={k} className={`border-b border-[rgb(var(--border-subtle))] px-2.5 py-2 align-top font-plan-mono text-label font-semibold uppercase tracking-wide text-[rgb(var(--text-muted))] ${ALIGN[b.align[k] ?? 'left']}`}>
                    <InlineNodes nodes={h} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((r, k) => (
                <tr key={k}>
                  {r.map((c, j) => (
                    <td key={j} className={`border-b border-[rgb(var(--border-subtle))] px-2.5 py-2 align-top text-[rgb(var(--text-primary))] ${ALIGN[b.align[j] ?? 'left']}`}>
                      <InlineNodes nodes={c} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}

/** A link to another plan by id (used by prev/next and breadcrumbs). */
export function PlanLink({ planId, children, className }: { planId: string; children: ReactNode; className?: string }) {
  return <Link href={`/plans/${encodeURIComponent(planId)}`} className={className}>{children}</Link>;
}
