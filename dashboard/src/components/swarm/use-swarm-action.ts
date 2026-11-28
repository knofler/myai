'use client';

// useSwarmAction — run one audited operator action (POST /api/swarm/action)
// and keep a one-line notice of how it went. `pending` is the id of the thing
// being acted on, so only that button shows progress. A 401 means the browser
// is on the loopback auto-login without an operator sign-in: the notice then
// carries a sign-in link back to this page.
//
// On the hosted app an action is RELAYED to the Mac whose snapshot the page
// shows (personal's #664). A 202 (QUEUED / RUNNING) is not an error: the
// button stays pending and the hook polls GET /api/swarm/relay/<requestId>
// every 2s until the request is done, refused, expired or failed, showing the
// relay's own one-line message.
import { useCallback, useState } from 'react';
import type { RelayView, SwarmActionRequest, SwarmActionResult } from '@/lib/swarm-control';
import { followRelay } from '@/lib/swarm-access';

export interface ActionNotice {
  tone: 'ok' | 'err';
  text: string;
  signIn?: boolean;
}

const DONE: Record<SwarmActionRequest['verb'], string> = {
  tell: 'Message sent',
  ack: 'Marked read',
  release_claim: 'Claim released',
  handoff: 'Coordinator stepped down',
  stop_swarm: 'Swarm stopped',
};

const RELAY_POLL_MS = 2_000;
/** A queued request expires after 2 minutes; stop polling a little after. */
const RELAY_GIVE_UP_MS = 150_000;

type ActionReply = (SwarmActionResult & { code?: string; relay?: RelayView }) | null;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function useSwarmAction(onDone: () => void) {
  const [pending, setPending] = useState<string | null>(null);
  const [notice, setNotice] = useState<ActionNotice | null>(null);

  /** Poll a relayed request to its end (lib/swarm-access.ts); returns whether it was done. */
  const follow = useCallback(async (first: RelayView): Promise<boolean> => {
    const out = await followRelay(
      first,
      async (requestId) => {
        const res = await fetch(`/api/swarm/relay/${encodeURIComponent(requestId)}`, { cache: 'no-store' }).catch(() => null);
        if (!res) return { kind: 'blip' };
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { error?: string } | null;
          return { kind: 'error', status: res.status, error: body?.error };
        }
        return { kind: 'view', view: (await res.json()) as RelayView };
      },
      { everyMs: RELAY_POLL_MS, giveUpMs: RELAY_GIVE_UP_MS, sleep, now: Date.now, onUpdate: (text) => setNotice({ tone: 'ok', text }) },
    );
    setNotice({ tone: out.tone, text: out.message, signIn: 'signIn' in out ? out.signIn : undefined });
    return out.done;
  }, []);

  const run = useCallback(
    async (id: string, req: SwarmActionRequest): Promise<boolean> => {
      setPending(id);
      setNotice(null);
      try {
        const res = await fetch('/api/swarm/action', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(req),
        });
        const body = (await res.json().catch(() => null)) as ActionReply;
        if (res.status === 202 && body?.relay) return await follow(body.relay);
        if (res.ok && body?.ok) {
          setNotice({ tone: 'ok', text: body.relay ? body.relay.message : `${DONE[req.verb]} · ${body.target}` });
          return true;
        }
        setNotice({
          tone: 'err',
          text: body && !body.ok ? body.error : `Action failed (HTTP ${res.status})`,
          signIn: res.status === 401,
        });
        return false;
      } catch {
        setNotice({ tone: 'err', text: 'The dashboard couldn’t reach its server. Nothing was done.' });
        return false;
      } finally {
        setPending(null);
        onDone();
      }
    },
    [onDone, follow],
  );

  return { run, pending, notice, clearNotice: () => setNotice(null) };
}
