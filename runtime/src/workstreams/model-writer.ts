/**
 * Workstreams writer, model half (operator pick 2026-10-28: "templates plus
 * the cheap model for free text"). Templates (logic.ts) word every event; this
 * only REWORDS the status line of an event that carries free text the template
 * can't read — a runner's result, a wrap-up summary, a failed cron's error —
 * into one plain sentence for the operator.
 *
 * Guard rails, so the card never gets worse than the template:
 *  - only when WORKSTREAM_WRITER=model and the event has `raw` text;
 *  - the budget tier (cheapest model), ≤80 output tokens, a 4s timeout;
 *  - the answer goes through the same jargon lint (plainCard); empty, too
 *    long, or still technical after the lint → keep the template's line.
 * The raw text itself still lands in Details either way.
 */
import { complete, type LlmRequest, type LlmResponse } from '../llm/provider.js';
import { plainCard, type CaptureEvent, type Written } from './logic.js';

export const MODEL_TIMEOUT_MS = 4000;
const MAX_LINE = 200;
const REWRITE_SOURCES = new Set<CaptureEvent['source']>(['task-result', 'wrap-up', 'cron']);

const SYSTEM = [
  'You write one status line for a person following their own projects in an app.',
  'Rewrite the technical update you are given as ONE plain sentence (max 25 words) saying what changed and what it means for them.',
  'Never include pull request numbers, commit hashes, test counts, file paths, code, tool or command names.',
  'No preamble, no quotes — just the sentence.',
].join(' ');

export type Completer = (req: LlmRequest) => Promise<LlmResponse | null>;

export function wantsModel(event: CaptureEvent, env: NodeJS.ProcessEnv = process.env): boolean {
  return env.WORKSTREAM_WRITER === 'model' && REWRITE_SOURCES.has(event.source) && !!event.raw?.trim();
}

/** Template line in, maybe-better plain line out. Never throws. */
export async function rewordWithModel(event: CaptureEvent, template: Written, completer: Completer = complete): Promise<Written> {
  try {
    const prompt = `Work: ${event.title}\nWhat the system reported: ${(event.raw ?? '').slice(0, 1500)}\nCurrent plain status: ${template.statusLine}`;
    const res = await Promise.race([
      completer({ systemPrompt: SYSTEM, messages: [{ role: 'user', content: prompt }], maxTokens: 80, routingContext: { tier: 'budget' } }),
      new Promise<null>((r) => setTimeout(() => r(null), MODEL_TIMEOUT_MS)),
    ]);
    const raw = res?.content?.trim().replace(/^["'“]|["'”]$/g, '');
    if (!raw) return template;
    const linted = plainCard(raw);
    if (!linted.text || linted.stripped || linted.text.length > MAX_LINE) return template;
    return { ...template, statusLine: linted.text };
  } catch {
    return template;
  }
}

// ── titles ───────────────────────────────────────────────────────────────────

const TITLE_SYSTEM = [
  'You name a piece of work for a card in a person\'s project app.',
  'Turn the request you are given into a short plain title: at most 7 words, like "Runsheet: prod vs dev figures differ" or "Cairn storage app".',
  'No quotes, no trailing full stop, no pull request numbers, hashes, file paths or command names.',
].join(' ');
const MAX_TITLE = 60;

/** Only for a NEW card from a session's first prompt, and only with WORKSTREAM_WRITER=model. */
export function wantsModelTitle(event: CaptureEvent, env: NodeJS.ProcessEnv = process.env): boolean {
  return env.WORKSTREAM_WRITER === 'model' && event.source === 'session-start' && !!(event.raw ?? event.title)?.trim();
}

/** A request in, a short plain title out — or null (keep the hook's own title). Never throws. */
export async function titleWithModel(event: CaptureEvent, completer: Completer = complete): Promise<string | null> {
  try {
    const res = await Promise.race([
      completer({ systemPrompt: TITLE_SYSTEM, messages: [{ role: 'user', content: (event.raw ?? event.title).slice(0, 600) }], maxTokens: 24, routingContext: { tier: 'budget' } }),
      new Promise<null>((r) => setTimeout(() => r(null), MODEL_TIMEOUT_MS)),
    ]);
    const raw = res?.content?.trim().split('\n')[0].replace(/^["'“]|["'”.]$/g, '').trim();
    if (!raw) return null;
    const linted = plainCard(raw);
    if (!linted.text || linted.stripped || linted.text.length > MAX_TITLE || linted.text.split(/\s+/).length > 9) return null;
    return linted.text.replace(/[.]+$/, '');
  } catch {
    return null;
  }
}
