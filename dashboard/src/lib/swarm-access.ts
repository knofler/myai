// What the Control Room may do right now, from /api/swarm/control's response
// (personal's hosted relay, #664): on this Mac's gateway every action runs; on
// a FRESH hosted snapshot only the relay's verbs run (queued for that Mac's
// gateway — handoff never relays); on a STALE snapshot nothing runs. One rule,
// one sentence — control-room.tsx applies it to every button. Pure.
import type { RelayStatus, SwarmActionVerb, SwarmControlResponse, SwarmLiveSource } from './swarm-control';

export interface ActionAccess {
  can: (verb: SwarmActionVerb) => boolean;
  /** Said once near the actions when they are limited; absent on the gateway. */
  note?: string;
  /** Read-only (nothing runs) vs relayed (some run, via another Mac). */
  mode: 'live' | 'relay' | 'read-only';
}

type Available = Extract<SwarmControlResponse, { available: true }>;

export function actionAccess(r: Pick<Available, 'relay' | 'readOnly'>): ActionAccess {
  if (r.readOnly) return { mode: 'read-only', can: () => false, note: r.readOnly.reason };
  if (r.relay) {
    const verbs = new Set<string>(r.relay.verbs);
    return { mode: 'relay', can: (v) => verbs.has(v), note: r.relay.note };
  }
  return { mode: 'live', can: () => true };
}

/** "as of 11:42, from mac1" for a snapshot view, or null on the live gateway. */
export function sourceLine(source: SwarmLiveSource | undefined, time: (iso: string) => string): { text: string; stale: boolean } | null {
  if (!source || source.kind !== 'snapshot') return null;
  return { text: `as of ${time(source.asOf)}, from ${source.host}`, stale: source.stale };
}

const TERMINAL: ReadonlySet<RelayStatus> = new Set(['done', 'refused', 'expired', 'failed']);
export function relayFinished(status: RelayStatus): boolean {
  return TERMINAL.has(status);
}

export type RelayPoll =
  | { kind: 'view'; view: import('./swarm-control').RelayView }
  | { kind: 'error'; status: number; error?: string }
  | { kind: 'blip' };

export type RelayOutcome =
  | { done: boolean; message: string; tone: 'ok' | 'err' }
  | { done: false; message: string; tone: 'err'; signIn: boolean };

/**
 * Follow a relayed action (POST answered 202) to its end: poll every `everyMs`
 * until done / refused / expired / failed, or `giveUpMs` passes. `onUpdate`
 * sees each in-flight message. A network blip keeps polling; an HTTP error
 * stops. Clock, sleep and fetch are injected so this is testable.
 */
export async function followRelay(
  first: import('./swarm-control').RelayView,
  poll: (requestId: string) => Promise<RelayPoll>,
  opts: { everyMs: number; giveUpMs: number; sleep: (ms: number) => Promise<void>; now: () => number; onUpdate: (message: string) => void },
): Promise<RelayOutcome> {
  let view = first;
  opts.onUpdate(view.message);
  const giveUp = opts.now() + opts.giveUpMs;
  while (!relayFinished(view.status) && opts.now() < giveUp) {
    await opts.sleep(opts.everyMs);
    const r = await poll(view.requestId);
    if (r.kind === 'blip') continue;
    if (r.kind === 'error') {
      return { done: false, tone: 'err', signIn: r.status === 401, message: r.error ?? `Couldn’t follow the relayed action (HTTP ${r.status}).` };
    }
    view = r.view;
    if (!relayFinished(view.status)) opts.onUpdate(view.message);
  }
  if (!relayFinished(view.status)) {
    return { done: false, tone: 'err', message: `Still ${view.status} on ${view.host} after 2 minutes — check the Mac’s gateway.` };
  }
  return { done: view.status === 'done', tone: view.status === 'done' ? 'ok' : 'err', message: view.message };
}
