'use client';

import { RouteError } from '@/components/boundary/route-error';

export default function SettingsError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <RouteError title="Settings" error={error} reset={reset} />;
}
