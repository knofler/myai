'use client';

// A ```mermaid block in a markdown plan. The app's own CSP allows no
// third-party script (lib/security-headers.ts), so mermaid runs in a small
// sandboxed frame (/api/plan-frames/diagram, opaque origin) that draws the
// source this component posts in and reports its height. If the diagram
// can't be drawn (offline, a parse error), the source shows instead.
import { useEffect, useRef, useState } from 'react';
import { DIAGRAM_MESSAGE } from '@/lib/plan-frame';

export function Mermaid({ code }: { code: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [theme, setTheme] = useState<'light' | 'dark' | null>(null);
  const [height, setHeight] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setTheme(document.documentElement.classList.contains('light') ? 'light' : 'dark');
  }, []);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!ref.current || e.source !== ref.current.contentWindow) return;
      const d = e.data as { type?: string; kind?: string; height?: number } | null;
      if (d?.type !== DIAGRAM_MESSAGE) return;
      if (d.kind === 'ready') ref.current.contentWindow?.postMessage({ type: DIAGRAM_MESSAGE, kind: 'draw', code }, '*');
      else if (d.kind === 'size' && typeof d.height === 'number' && d.height > 0) setHeight(Math.min(Math.ceil(d.height), 4000));
      else if (d.kind === 'error') setFailed(true);
    };
    window.addEventListener('message', onMessage);
    const giveUp = setTimeout(() => setHeight((h) => (h ? h : (setFailed(true), 0))), 12_000);
    return () => {
      window.removeEventListener('message', onMessage);
      clearTimeout(giveUp);
    };
  }, [code]);

  return (
    <figure className="m-0 overflow-hidden rounded-lg border border-[rgb(var(--border-subtle))] bg-[rgb(var(--bg-surface))] p-3.5">
      {failed ? (
        <pre className="m-0 overflow-x-auto whitespace-pre font-plan-mono text-label text-[rgb(var(--text-secondary))]">{code}</pre>
      ) : (
        theme && (
          <iframe
            ref={ref}
            title="Diagram"
            src={`/api/plan-frames/diagram?theme=${theme}`}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            loading="lazy"
            className="block w-full border-0"
            style={{ height: height || 120 }}
          />
        )
      )}
    </figure>
  );
}
