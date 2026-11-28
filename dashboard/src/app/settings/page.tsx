// /settings — Settings' landing page, Connections (dashboard redesign phase 6).
// Top: what each Mac's last 08:00 boot PROVED about the tools agents reach
// through myAI (gateway, tool list, bridge handshake, repo MCP servers, Docker
// lanes), with the fix beside anything not connected (lib/connections.ts).
// Below: the tenant's connector bundle and toggles (was /connectors, which now
// redirects here). The side menu comes from the shell (SettingsMenu).
import { PageHeader } from '@/components/page-header';
import ConnectorManager from '@/components/settings/connector-manager';
import { SectionHead } from '@/components/ui/section-head';
import { bootAgeDays, readBootReports, sortReports, type BootReport } from '@/lib/boot-reports';
import { connectionRows, STATE_LABEL, type ConnectionState } from '@/lib/connections';
import { fmtSydney } from '@/lib/format';
import { cn } from '@/lib/utils';

export const dynamic = 'force-dynamic';

const CHIP: Record<ConnectionState, string> = {
  ok: 'bg-[rgb(var(--ok))]/15 text-[rgb(var(--ok))]',
  warn: 'bg-[rgb(var(--warn))]/15 text-[rgb(var(--warn))]',
  fail: 'bg-[rgb(var(--err))]/15 text-[rgb(var(--err))]',
  unknown: 'bg-[rgb(var(--bg-hover))] text-[rgb(var(--text-muted))]',
};

function checkedWhen(r: BootReport): string {
  const age = bootAgeDays(r);
  if (!r.startedAt || age === null) return 'last boot time unknown';
  const at = fmtSydney(r.startedAt);
  if (age === 0) return `checked at today’s boot · ${at}`;
  return `checked ${age === 1 ? 'yesterday' : `${age} days ago`} · ${at}`;
}

function MacConnections({ report }: { report: BootReport }) {
  const rows = connectionRows(report);
  const bad = rows.filter((r) => r.state === 'fail' || r.state === 'warn').length;
  return (
    <section aria-label={`Connections on ${report.host}`} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="font-mono text-body font-semibold text-[rgb(var(--text-primary))]">{report.host}</h2>
        <span className="text-label text-[rgb(var(--text-muted))]">{checkedWhen(report)}</span>
        {bad > 0 && <span className="text-label font-semibold text-[rgb(var(--warn))]">{bad} need{bad === 1 ? 's' : ''} you</span>}
      </div>
      <ul className="divide-y divide-[rgb(var(--border-subtle))] rounded-[var(--radius)] border border-[rgb(var(--border-subtle))] bg-[rgb(var(--bg-surface))]">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-col gap-1.5 px-4 py-3 sm:flex-row sm:items-start sm:gap-4">
            <div className="min-w-0 flex-1">
              <p className="text-meta font-semibold text-[rgb(var(--text-primary))]">{r.name}</p>
              <p className="text-label text-[rgb(var(--text-secondary))]">{r.what}</p>
              {r.detail && <p className="mt-1 text-label text-[rgb(var(--text-muted))] break-words">{r.detail}</p>}
              {r.fix && (
                <p className="mt-1 text-label text-[rgb(var(--text-primary))]">
                  <span className="font-semibold text-[rgb(var(--warn))]">Fix: </span>
                  {r.fix}
                </p>
              )}
            </div>
            <span className={cn('inline-flex w-fit shrink-0 items-center rounded-full px-2.5 py-1 text-label font-semibold', CHIP[r.state])}>
              {STATE_LABEL[r.state]}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default async function SettingsConnectionsPage() {
  const reports = sortReports(await readBootReports());
  return (
    <div className="max-w-5xl">
      <PageHeader
        icon="connectors"
        title="Connections"
        summary="The tools your agents can use, and whether each Mac's last boot proved they work. Anything not connected says how to fix it."
        subtitle="Settings · Setup"
      />
      <div className="mt-6 flex flex-col gap-8">
        {reports.length === 0 ? (
          <p className="text-meta text-[rgb(var(--text-muted))]">
            No boot report yet. Each Mac writes one at its 08:00 boot (state/boot/BOOT_REPORT.&lt;host&gt;.md); run myai doctor for a check now.
          </p>
        ) : (
          reports.map((r) => <MacConnections key={r.host} report={r} />)
        )}
        <section aria-label="Connectors" className="flex flex-col gap-3">
          <SectionHead title="Connectors your agents can use" />
          <p className="text-meta text-[rgb(var(--text-secondary))]">
            A curated bundle is wired up on day one; switch any off, or add your own.
          </p>
          <ConnectorManager />
        </section>
      </div>
    </div>
  );
}
