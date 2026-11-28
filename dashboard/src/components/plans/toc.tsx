'use client';

// "On this page" — sticky beside the plan on desktop, a collapsed fold above
// it on a phone. Markdown plans link to section ids; HTML plans pass onJump
// (the sections live inside the frame).
export interface TocItem {
  id: string;
  title: string;
}

export function Toc({ items, onJump, sticky = true }: { items: TocItem[]; onJump?: (id: string) => void; sticky?: boolean }) {
  if (items.length < 2) return null;
  const list = (
    <ol className="m-0 grid list-none gap-0.5 p-0">
      {items.map((it) => (
        <li key={it.id}>
          <a
            href={`#${it.id}`}
            onClick={(e) => {
              if (!onJump) return;
              e.preventDefault();
              onJump(it.id);
            }}
            className="block rounded-md px-2 py-1.5 text-meta text-[rgb(var(--text-secondary))] hover:bg-[rgb(var(--bg-hover))] hover:text-[rgb(var(--text-primary))] [overflow-wrap:anywhere]"
          >
            {it.title}
          </a>
        </li>
      ))}
    </ol>
  );
  return (
    <nav aria-label="On this page" className={sticky ? 'lg:sticky lg:top-6' : ''}>
      <details className="group rounded-xl border border-[rgb(var(--border-subtle))] bg-[rgb(var(--bg-surface))] lg:hidden">
        <summary className="flex min-h-tap cursor-pointer list-none items-center justify-between px-4 text-meta font-semibold text-[rgb(var(--text-primary))]">
          On this page · {items.length}
          <span aria-hidden="true" className="text-[rgb(var(--text-muted))] group-open:rotate-90">›</span>
        </summary>
        <div className="border-t border-[rgb(var(--border-subtle))] p-2">{list}</div>
      </details>
      <div className="hidden lg:block">
        <p className="mb-2 px-2 font-plan-mono text-label uppercase tracking-wider text-[rgb(var(--text-muted))]">On this page</p>
        {list}
      </div>
    </nav>
  );
}
