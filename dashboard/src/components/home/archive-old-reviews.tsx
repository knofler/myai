'use client';

// ArchiveOldReviews — Today › Runner reviews: "Archive everything older than 7
// days" (dashboard redesign phase 4). Two steps on purpose: the first tap only
// says what will happen; the second POSTs /api/tasks/archive-reviews (operator
// sign-in, gateway-audited). Archived reviews move to done with an
// "[archived unreviewed …]" marker in their notes — reversible, nothing deleted.
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

const btn =
  'flex min-h-tap flex-1 items-center justify-center rounded-xl bg-[rgb(var(--bg-canvas))] px-3 text-meta font-medium text-[rgb(var(--text-secondary))] transition-colors hover:text-[rgb(var(--text-primary))] disabled:opacity-50';

export function ArchiveOldReviews({ count }: { count: number }) {
  const router = useRouter();
  const [stage, setStage] = useState<'idle' | 'confirm' | 'busy'>('idle');
  const [notice, setNotice] = useState<{ ok: boolean; text: string; signIn?: boolean } | null>(null);

  async function run() {
    setStage('busy');
    setNotice(null);
    try {
      const res = await fetch('/api/tasks/archive-reviews', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ confirm: true }),
      });
      const body = (await res.json().catch(() => null)) as { ok?: boolean; archived?: number; failed?: number; error?: string } | null;
      if (res.ok && body?.ok) {
        const failed = body.failed ? ` ${body.failed} could not be archived.` : '';
        setNotice({ ok: true, text: `Archived ${body.archived ?? 0} old reviews — they’re marked “archived unreviewed”.${failed}` });
        router.refresh();
      } else {
        setNotice({ ok: false, text: body?.error ?? `Archive failed (HTTP ${res.status}). Nothing was archived.`, signIn: res.status === 401 });
      }
    } catch {
      setNotice({ ok: false, text: 'The dashboard couldn’t reach its server. Nothing was archived.' });
    } finally {
      setStage('idle');
    }
  }

  return (
    <div className="flex w-full flex-col gap-2">
      {stage === 'confirm' ? (
        <div className="flex flex-col gap-2 rounded-xl border border-[rgb(var(--warn))]/40 p-3">
          <p className="text-meta text-[rgb(var(--text-primary))]">
            Archive {count} reviews untouched for 7+ days? They move to done, marked “archived unreviewed”. Their results stay on each task.
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={btn} onClick={() => setStage('idle')}>
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void run()}
              className="flex min-h-tap flex-1 items-center justify-center rounded-xl bg-[rgb(var(--accent))] px-3 text-meta font-semibold text-[rgb(var(--accent-fg))] hover:opacity-90"
            >
              Archive {count}
            </button>
          </div>
        </div>
      ) : (
        <button type="button" className={btn} disabled={stage === 'busy'} onClick={() => setStage('confirm')}>
          {stage === 'busy' ? 'Archiving…' : `Archive everything older than 7 days (${count})`}
        </button>
      )}
      {notice && (
        <p role="status" className={`text-meta ${notice.ok ? 'text-[rgb(var(--ok))]' : 'text-[rgb(var(--err))]'}`}>
          {notice.text}{' '}
          {notice.signIn && (
            <Link href="/operator-login?next=/" className="font-medium text-[rgb(var(--accent))] hover:underline">
              Sign in as operator →
            </Link>
          )}
        </p>
      )}
    </div>
  );
}
