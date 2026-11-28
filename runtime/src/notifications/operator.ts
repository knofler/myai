/**
 * "Needs you" notifications — the ones that buzz the operator's phone
 * (coordinator spec 2026-10-28): a new question waiting on you, a production
 * release done or failed, a lane blocked or stuck, a merge-go that needs you.
 *
 * They ride the ordinary bus (event-bus.ts → service.ts): recorded to history,
 * shown in the app, gated by preferences ("operator" family) and quiet hours —
 * but marked `urgent`, so push goes out even while a dashboard tab is open on
 * the Mac (otherwise an open tab on the desk silences the phone all day), and
 * each carries the page to open (`url`).
 *
 * Sources: workstreams/store.ts (a question added → waiting; a stream moved to
 * blocked → stuck) and the operator_notify tool / scripts/notify_operator.sh
 * (releases, merge-go, watchdogs).
 */
import { emitNotifyEvent } from './event-bus.js';
import type { NotificationLevel } from './notifier.js';

export const OPERATOR_KINDS = ['waiting', 'release_done', 'release_failed', 'lane_stuck', 'merge_go'] as const;
export type OperatorKind = (typeof OPERATOR_KINDS)[number];
export const isOperatorKind = (k: unknown): k is OperatorKind => OPERATOR_KINDS.includes(k as OperatorKind);

const LEVEL: Record<OperatorKind, NotificationLevel> = {
  waiting: 'warning',
  release_done: 'info',
  release_failed: 'error',
  lane_stuck: 'warning',
  merge_go: 'warning',
};

export interface OperatorNotice {
  kind: OperatorKind;
  title: string;
  message?: string;
  /** In-app path the push opens ("/?stream=…", "/plans/…"); external URLs are dropped. */
  url?: string;
  /** Dedup subject — repeats within the storm window collapse (dedup.ts). */
  subject?: string;
}

/** Only a same-origin path: a push must never open somewhere else. */
export function safeAppPath(url: unknown): string | undefined {
  return typeof url === 'string' && /^\/(?!\/)[\w\-./?=&%#~+:@]*$/.test(url) && url.length <= 300 ? url : undefined;
}

export function notifyOperator(tenantId: string, n: OperatorNotice): void {
  const title = n.title.trim().slice(0, 140);
  if (!title) return;
  emitNotifyEvent({
    type: `operator.${n.kind}`,
    tenantId,
    title,
    message: n.message?.trim().slice(0, 300) || undefined,
    level: LEVEL[n.kind],
    source: 'operator',
    data: { urgent: true, url: safeAppPath(n.url) ?? '/', subject: n.subject ?? `${n.kind}:${title}` },
  });
}

type StreamLike = { streamId: string; title: string; stage: string; waitingOnOperator: Array<{ question: string }> };

/** What a workstream change should tell the operator (pure — workstreams/store.ts emits it). */
export function noticesForStreamChange(before: StreamLike | null, after: StreamLike): OperatorNotice[] {
  const url = `/?stream=${encodeURIComponent(after.streamId)}`;
  const out: OperatorNotice[] = [];
  const had = new Set((before?.waitingOnOperator ?? []).map((w) => w.question.trim().toLowerCase()));
  for (const w of after.waitingOnOperator) {
    if (had.has(w.question.trim().toLowerCase())) continue;
    out.push({ kind: 'waiting', title: `${after.title} needs you`, message: w.question, url, subject: `waiting:${after.streamId}:${w.question}` });
  }
  if (after.stage === 'blocked' && before?.stage !== 'blocked') {
    out.push({ kind: 'lane_stuck', title: `${after.title} is blocked`, url, subject: `blocked:${after.streamId}` });
  }
  return out;
}
