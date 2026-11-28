// Workstreams on the Today screen (operator picks 2026-10-28: Today becomes
// Workstreams, stage columns on desktop, finished streams stay 30 days). The
// gateway owns the data (runtime/src/workstreams); this is the screen's pure
// half — types as workstream_list / workstream_get return them, the columns,
// the aggregated "Waiting on you" list and the one-line summary.

export type Stage = 'idea' | 'planning' | 'waiting' | 'in-progress' | 'checking' | 'done' | 'paused' | 'blocked';

export interface WaitingItem {
  question: string;
  options?: string[];
  recommended?: string;
  askedAt?: string;
}

export interface TimelineEntry {
  at: string;
  stage: Stage;
  text: string;
  by?: string;
}

export interface StreamCard {
  streamId: string;
  title: string;
  repo?: string;
  ownerLane?: string;
  stage: Stage;
  progress?: string;
  statusLine?: string;
  nextStep?: string;
  waitingOnOperator: WaitingItem[];
  links: Array<{ label: string; url?: string; localPath?: string }>;
  recent?: TimelineEntry[];
  updatedAt: string;
  createdAt?: string;
}

export interface StreamFull extends StreamCard {
  history: TimelineEntry[];
  details: Array<{ at: string; source: string; text: string }>;
}

export interface StreamList {
  streams: StreamCard[];
  waitingCount: number;
}

/** The four desktop columns, left to right, and which stages each holds. */
export const COLUMNS: Array<{ id: string; label: string; stages: Stage[]; tone: 'accent' | 'warn' | 'muted' }> = [
  { id: 'doing', label: 'In progress', stages: ['in-progress', 'waiting', 'blocked'], tone: 'accent' },
  { id: 'checking', label: 'Checking', stages: ['checking'], tone: 'warn' },
  { id: 'planning', label: 'Planning', stages: ['planning'], tone: 'muted' },
  { id: 'ideas', label: 'Ideas', stages: ['idea', 'paused'], tone: 'muted' },
];

export const STAGE_LABEL: Record<Stage, string> = {
  idea: 'Idea',
  planning: 'Planning',
  waiting: 'Waiting on you',
  'in-progress': 'In progress',
  checking: 'Checking',
  done: 'Done',
  paused: 'Paused',
  blocked: 'Blocked',
};

const byNewest = (a: StreamCard, b: StreamCard) => b.updatedAt.localeCompare(a.updatedAt);

/** Columns with their streams (newest first) plus the finished ones. */
export function groupStreams(streams: StreamCard[]): { columns: Array<(typeof COLUMNS)[number] & { streams: StreamCard[] }>; done: StreamCard[] } {
  const columns = COLUMNS.map((c) => ({ ...c, streams: streams.filter((s) => c.stages.includes(s.stage)).sort(byNewest) }));
  return { columns, done: streams.filter((s) => s.stage === 'done').sort(byNewest) };
}

/** Every open question any stream is waiting on, oldest first. */
export function waitingItems(streams: StreamCard[]): Array<WaitingItem & { streamId: string; streamTitle: string; lane?: string }> {
  return streams
    .flatMap((s) => s.waitingOnOperator.map((w) => ({ ...w, streamId: s.streamId, streamTitle: s.title, lane: s.ownerLane })))
    .sort((a, b) => (a.askedAt ?? '').localeCompare(b.askedAt ?? ''));
}

/** "6 things moving · 2 need you · 3 finished this week". */
export function summaryLine(streams: StreamCard[], now: Date = new Date()): string {
  const moving = streams.filter((s) => s.stage !== 'done' && s.stage !== 'paused' && s.stage !== 'idea').length;
  const needs = waitingItems(streams).length;
  const weekAgo = now.getTime() - 7 * 86_400_000;
  const finished = streams.filter((s) => s.stage === 'done' && Date.parse(s.updatedAt) >= weekAgo).length;
  const parts = [`${moving} ${moving === 1 ? 'thing' : 'things'} moving`];
  if (needs) parts.push(`${needs} ${needs === 1 ? 'needs' : 'need'} you`);
  if (finished) parts.push(`${finished} finished this week`);
  return parts.join(' · ');
}

/** "12 min ago" / "3 h ago" / "yesterday" / "4 d ago". */
export function ageLabel(iso: string | undefined, now: Date = new Date()): string {
  if (!iso) return '';
  const mins = Math.max(0, Math.round((now.getTime() - Date.parse(iso)) / 60_000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? 'yesterday' : `${days} d ago`;
}

/** "phase 2 of 5" → 40, else null (a bar only when the work has real phases). */
export function progressPercent(progress: string | undefined): number | null {
  const m = progress?.match(/(\d+)\s*(?:of|\/)\s*(\d+)/i);
  if (!m) return null;
  const [n, total] = [Number(m[1]), Number(m[2])];
  return total > 0 && n >= 0 && n <= total ? Math.round((n / total) * 100) : null;
}
