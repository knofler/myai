"use client";

// Client half of /login — single-operator sign-in for the control plane (see
// app/lib/operator-auth.ts + proxy.ts). Posts to /api/auth/operator and
// follows ?next= back to the page the operator was denied. When the server
// says Auth0 is configured (page.tsx), it also offers "Continue with Auth0",
// which lands on the same operator session for allowlisted emails only.

import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { branding } from "@/app/lib/branding";

const AUTH0_ERRORS: Record<string, string> = {
  auth0_not_configured: "Auth0 sign-in is not configured on this deployment.",
  auth0_denied: "Auth0 sign-in was cancelled.",
  auth0_state: "That sign-in link expired. Please try again.",
  auth0_token: "Auth0 did not accept the sign-in. Please try again.",
  auth0_verify: "Could not verify the Auth0 sign-in.",
  auth0_email_unverified: "Verify your email with Auth0 first, then sign in again.",
  auth0_not_allowed: "That account is not allowed to operate this app.",
  session_unavailable: "The session secret is not configured on this deployment.",
};

export function LoginForm({ auth0Enabled }: { auth0Enabled: boolean }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const next = searchParams.get("next") || "/";
  const errorCode = searchParams.get("error");

  const [user, setUser] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(
    errorCode ? (AUTH0_ERRORS[errorCode] ?? "Sign in failed.") : null,
  );

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/operator", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user: user.trim(), password }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "sign in failed");
      router.push(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "sign in failed");
    } finally {
      setBusy(false);
    }
  }

  const inputCls =
    "w-full px-3 py-2 rounded-lg border border-border bg-card text-sm outline-none focus:border-foreground/40 transition-colors";

  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center p-8">
      <h1 className="text-2xl font-bold tracking-tight">{branding.name}</h1>
      <p className="mt-1 text-sm text-muted-foreground">Sign in as the operator to continue.</p>

      {error && (
        <div className="mt-4 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {error}
        </div>
      )}

      <form onSubmit={onSubmit} className="mt-4 space-y-3">
        <label className="block">
          <span className="mb-1 block text-xs text-muted-foreground">User</span>
          <input
            autoComplete="username"
            value={user}
            onChange={(e) => setUser(e.target.value)}
            className={inputCls}
            required
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs text-muted-foreground">Password</span>
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={inputCls}
            required
          />
        </label>
        <button
          type="submit"
          disabled={busy || !user.trim() || !password}
          className="w-full rounded-lg bg-foreground px-3 py-2 text-sm font-medium text-background transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>

      {auth0Enabled && (
        <>
          <div className="my-4 flex items-center gap-3 text-xs text-muted-foreground">
            <span className="h-px flex-1 bg-border" />
            or
            <span className="h-px flex-1 bg-border" />
          </div>
          <a
            href={`/api/auth/auth0/start?next=${encodeURIComponent(next)}`}
            className="block w-full rounded-lg border border-border bg-card px-3 py-2 text-center text-sm font-medium transition hover:border-foreground/40"
          >
            Continue with Auth0
          </a>
        </>
      )}
    </main>
  );
}
