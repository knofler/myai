'use client';

// SettingsMenu — Settings' side menu (dashboard redesign phase 6): Setup,
// Account and Business, one list for every Settings page. The shell renders it
// beside any page the Settings section owns (app-shell-v2.tsx), so each page
// keeps its URL and its own content. Desktop only: on a phone the shell's
// section strip lists the same links.
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { isActive, settingsMenu } from '@/lib/nav-v2';
import { cn } from '@/lib/utils';

export function SettingsMenu({ className }: { className?: string }) {
  const pathname = usePathname() ?? '';
  return (
    <nav aria-label="Settings sections" className={cn('flex flex-col gap-4', className)}>
      {settingsMenu().map(({ group, links }) => (
        <div key={group} className="flex flex-col gap-0.5">
          <span className="px-3 pb-1 text-label font-semibold uppercase tracking-wider text-[rgb(var(--text-muted))]">{group}</span>
          {links.map((l) => {
            const active = isActive(pathname, l.href);
            return (
              <Link
                key={l.href}
                href={l.href}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex min-h-tap items-center rounded-[var(--radius)] px-3 text-meta transition-colors',
                  active
                    ? 'bg-[rgb(var(--accent))]/15 font-semibold text-[rgb(var(--text-primary))]'
                    : 'text-[rgb(var(--text-secondary))] hover:bg-[rgb(var(--bg-hover))] hover:text-[rgb(var(--text-primary))]',
                )}
              >
                {l.label}
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
}
