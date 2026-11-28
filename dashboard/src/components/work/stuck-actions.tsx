'use client';

// StuckActions — the one action that unblocks a stuck task, plus its
// alternative (Work › Stuck, dashboard redesign phase 5). Retry and Archive
// POST /api/tasks/[taskId]/action (operator sign-in, gateway-audited); Open is
// a plain link to the task. A 401 means the browser is on the loopback
// auto-login without an operator sign-in, so the notice links to sign-in.
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { STUCK_ACTION_LABEL, type StuckAction } from '@/lib/stuck-reasons';

const btn =
  'inline-flex min-h-tap items-center justify-center rounded-[var(--radius)] border border-[rgb(var(--border-subtle))] px-3 text-meta font-medium text-[rgb(var(--text-primary))] transition-colors hover:bg-[rgb(var(--bg-hover))] disabled:opacity-50';
const btnPrimary =
  'inline-flex min-h-tap items-center justify-center rounded-[var(--radius)] bg-[rgb(var(--accent))] px-3 text-meta font-semibold text-[rgb(var(--accent-fg))] transition-opacity hover:opacity-90 disabled:opacity-50';

const DONE: Record<'retry' | 'archive', string> = {
  retry: 'Back in the queue — it runs in the next free window.',
  archive: 'Moved to the trash (restorable for 30 days).',
};

export function StuckActions({ taskId, action, alt, title }: { taskId: string; action: StuckAction; alt: StuckAction; title: string }) {
  const router = useRouter();
  const [pending, setPending] = useState<StuckAction | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string; signIn?: boolean } | null>(null);

  async function run(verb: 'retry' | 'archive') {
    setPending(verb);
    setNotice(null);
    try {
      const res = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/action`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ verb }),
      });
      const body = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (res.ok && body?.ok) {
        setNotice({ ok: true, text: DONE[verb] });
        router.refresh();
      } else {
        setNotice({ ok: false, text: body?.error ?? `Action failed (HTTP ${res.status})`, signIn: res.status === 401 });
      }
    } catch {
      setNotice({ ok: false, text: 'The dashboard couldn’t reach its server. Nothing was done.' });
    } finally {
      setPending(null);
    }
  }

  function button(a: StuckAction, primary: boolean) {
    const cls = primary ? btnPrimary : btn;
    if (a === 'open') {
      return (
        <Link key={a} href={`/work/${encodeURIComponent(taskId)}`} className={cls}>
          {STUCK_ACTION_LABEL.open}
        </Link>
      );
    }
    return (
      <button
        key={a}
        type="button"
        className={cls}
        disabled={pending !== null}
        aria-label={`${STUCK_ACTION_LABEL[a]}: ${title}`}
        onClick={() => void run(a)}
      >
        {pending === a ? `${STUCK_ACTION_LABEL[a]}…` : STUCK_ACTION_LABEL[a]}
      </button>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {button(action, true)}
        {alt !== action && button(alt, false)}
      </div>
      {notice && (
        <p role="status" className={`text-meta ${notice.ok ? 'text-[rgb(var(--ok))]' : 'text-[rgb(var(--err))]'}`}>
          {notice.text}{' '}
          {notice.signIn && (
            <Link href="/operator-login?next=/work?tab=stuck" className="font-medium text-[rgb(var(--accent))] hover:underline">
              Sign in as operator →
            </Link>
          )}
        </p>
      )}
    </div>
  );
}
