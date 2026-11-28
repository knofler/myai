'use client';

// AccountMenu — the narrow top bar’s account control. Below lg the account chip
// (name, plan or "Operator", Sign out) and the theme toggle don't fit inline —
// together they pushed the top bar to ~506px and the whole page scrolled
// sideways at 390 (operator report, 2026-10-28) — so they sit behind one
// avatar button. Same components as the desktop cluster, so sign-out and
// tenant switching behave identically. Closes on outside tap and Escape.
import { useEffect, useRef, useState } from 'react';
import { TenantSwitcher } from '@/components/tenant-switcher';
import { ThemeToggle } from '@/components/theme-toggle';
import { useTenant } from '@/lib/tenant-context';
import { cn } from '@/lib/utils';

function initials(name: string): string {
  const parts = name.replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '')).toUpperCase() || '·';
}

export function AccountMenu({ className }: { className?: string }) {
  const { current, operator } = useTenant();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const name = current?.name ?? operator?.user ?? '';

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className={cn('relative', className)}>
      <button
        type="button"
        aria-label={name ? `Account: ${name}` : 'Account and appearance'}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex min-h-tap min-w-tap items-center justify-center rounded-[var(--radius)]"
      >
        <span className="gel-brand flex h-8 w-8 items-center justify-center rounded-md text-label font-bold text-teal-200">
          {initials(name)}
        </span>
      </button>
      {open && (
        <div className="absolute right-0 top-full z-50 mt-2 flex w-[min(18rem,calc(100vw-2rem))] flex-col gap-1 rounded-xl border border-[rgb(var(--border-subtle))] bg-[rgb(var(--bg-raised))] p-2 shadow-xl">
          <TenantSwitcher />
          <ThemeToggle />
        </div>
      )}
    </div>
  );
}
