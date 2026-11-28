'use client';

// The detail page's body for an HTML plan or design mock: the sandboxed frame
// (lib/plan-frame.ts), sized to its content, plus the table of contents built
// from the h2s the frame reports. Also the index's mock thumbnails.
import { useEffect, useRef, useState } from 'react';
import { FRAME_MESSAGE } from '@/lib/plan-frame';
import { Toc, type TocItem } from '@/components/plans/toc';

type Head = { id: string; text: string; top: number };

function useTheme(): 'light' | 'dark' | null {
  const [theme, setTheme] = useState<'light' | 'dark' | null>(null);
  useEffect(() => {
    const read = () => setTheme(document.documentElement.classList.contains('light') ? 'light' : 'dark');
    read();
    const mo = new MutationObserver(read);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => mo.disconnect();
  }, []);
  return theme;
}

const SANDBOX = 'allow-scripts allow-popups allow-popups-to-escape-sandbox';

export function PlanFrame({ planId, title, wide }: { planId: string; title: string; wide?: boolean }) {
  const theme = useTheme();
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(640);
  const [heads, setHeads] = useState<Head[]>([]);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!ref.current || e.source !== ref.current.contentWindow) return;
      const d = e.data as { type?: string; height?: number; heads?: Head[] } | null;
      if (d?.type !== FRAME_MESSAGE) return;
      if (typeof d.height === 'number' && d.height > 0) setHeight(Math.min(Math.ceil(d.height) + 2, 40_000));
      if (Array.isArray(d.heads)) setHeads(d.heads.filter((h) => h && typeof h.id === 'string' && typeof h.text === 'string').slice(0, 40));
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const items: TocItem[] = heads.map((h) => ({ id: h.id, title: h.text }));
  const jump = (id: string) => {
    const h = heads.find((x) => x.id === id);
    if (!h || !ref.current) return;
    const top = ref.current.getBoundingClientRect().top + window.scrollY + h.top - 80;
    window.scrollTo({ top, behavior: 'smooth' });
  };

  return (
    <div className={wide ? 'grid gap-6' : 'grid gap-6 lg:grid-cols-[minmax(0,1fr)_13rem]'}>
      {items.length > 1 && (
        <div className={wide ? '' : 'lg:order-2'}>
          <Toc items={items} onJump={jump} sticky={!wide} />
        </div>
      )}
      <div className="min-w-0 overflow-hidden rounded-xl border border-[rgb(var(--border-subtle))]">
        {theme && (
          <iframe
            ref={ref}
            title={title}
            src={`/api/plan-frames/plan/${encodeURIComponent(planId)}?theme=${theme}`}
            sandbox={SANDBOX}
            referrerPolicy="no-referrer"
            className="block w-full border-0"
            style={{ height }}
          />
        )}
      </div>
    </div>
  );
}

/** A small live preview of a mock for the index: the page at desktop width, scaled down, not interactive. */
export function PlanThumb({ planId, title }: { planId: string; title: string }) {
  const theme = useTheme();
  return (
    <div aria-hidden="true" className="relative h-40 overflow-hidden rounded-t-xl border-b border-[rgb(var(--border-subtle))] bg-[rgb(var(--bg-surface))]">
      {theme && (
        <iframe
          title={`${title} preview`}
          src={`/api/plan-frames/plan/${encodeURIComponent(planId)}?theme=${theme}`}
          sandbox={SANDBOX}
          loading="lazy"
          tabIndex={-1}
          className="pointer-events-none absolute left-0 top-0 origin-top-left border-0"
          style={{ width: 1280, height: 800, transform: 'scale(0.25)' }}
        />
      )}
    </div>
  );
}
