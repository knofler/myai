/**
 * Plans — the pure half (operator 2026-10-28: "all the plans … in the vercel
 * app … what's been done, and what next"). A plan is a document — markdown
 * (with mermaid blocks) or a self-contained HTML page — plus a phase tracker.
 * The gateway stores them in `plan_docs` (plans/store.ts); scripts/plans_sync.sh
 * imports each repo's plan files. This module owns every decision: ids, what
 * kind a file is, its title and summary, and reading phases out of the text.
 *
 * The older plan store (repos/plan-store.ts, plan_set) holds 10-day plan DAYS —
 * a schedule, shown under Routines — and is untouched.
 */
import { createHash } from 'node:crypto';

export const PLAN_KINDS = ['plan', 'mock', 'jam', 'brief', 'routine'] as const;
export type PlanKind = (typeof PLAN_KINDS)[number];
export const PLAN_FORMATS = ['md', 'html'] as const;
export type PlanFormat = (typeof PLAN_FORMATS)[number];
export const PHASE_STATUSES = ['done', 'doing', 'next', 'later'] as const;
export type PhaseStatus = (typeof PHASE_STATUSES)[number];

export interface PlanPhase {
  name: string;
  status: PhaseStatus;
  note?: string;
}

/** A design mock's decision (operator 2026-10-28: "mocks like this"). */
export const DECISION_STATES = ['awaiting', 'picked', 'built'] as const;
export type DecisionState = (typeof DECISION_STATES)[number];
export const isDecisionState = (s: unknown): s is DecisionState => DECISION_STATES.includes(s as DecisionState);

export interface PlanDecision {
  state: DecisionState;
  /** The operator's choices, in plain words ("all recommended"). */
  picks?: string;
  pickedAt?: string;
  note?: string;
}

export interface PlanLink {
  label: string;
  url?: string;
  localPath?: string;
}

/** Bump when parsing changes: the next sync re-reads every file-backed plan. */
export const PARSER_VERSION = 1;

/** Bodies above this are cut (the gateway's JSON limit is 1 MB; escaping inflates text). */
export const BODY_CAP = 700_000;
export const HISTORY_CAP = 20;
export const PHASES_CAP = 40;

export const isKind = (k: unknown): k is PlanKind => PLAN_KINDS.includes(k as PlanKind);
export const isFormat = (f: unknown): f is PlanFormat => PLAN_FORMATS.includes(f as PlanFormat);
export const isPhaseStatus = (s: unknown): s is PhaseStatus => PHASE_STATUSES.includes(s as PhaseStatus);

export function hashBody(body: string): string {
  return createHash('sha256').update(body).digest('hex').slice(0, 16);
}

export function slug(s: string): string {
  return s
    .toLowerCase()
    .replace(/\.[a-z0-9]+$/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'plan';
}

/** Stable id for a file-backed plan: repo + path, so a re-sync lands on the same doc. */
export function planIdForPath(repo: string, path: string): string {
  const base = path.replace(/^\.?\/+/, '').replace(/^plan\//, '');
  return `${slug(repo)}--${slug(base.replace(/\//g, '-'))}`;
}

export function formatForPath(path: string): PlanFormat | null {
  if (/\.html?$/i.test(path)) return 'html';
  if (/\.md$/i.test(path)) return 'md';
  return null;
}

export function kindForPath(path: string): PlanKind {
  const p = path.toLowerCase();
  if (/mock/.test(p.split('/').pop() ?? '')) return 'mock';
  if (/(^|\/)jam\//.test(p)) return 'jam';
  if (/(runbook|routine)/.test(p.split('/').pop() ?? '')) return 'routine';
  if (/(^|\/)briefs?\//.test(p)) return 'brief';
  return 'plan';
}

// ── reading a file ───────────────────────────────────────────────────────────

/** `---\nkey: value\n---` at the top of a markdown file (flat keys only). */
export function frontmatter(body: string): { meta: Record<string, string>; rest: string } {
  const m = body.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { meta: {}, rest: body };
  const meta: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z][\w-]*)\s*:\s*(.*)$/);
    if (kv) meta[kv[1].toLowerCase()] = kv[2].trim().replace(/^["']|["']$/g, '');
  }
  return { meta, rest: body.slice(m[0].length) };
}

const decode = (s: string) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const stripMd = (s: string) => s.replace(/[*_`]+/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ').trim();

export function titleOf(format: PlanFormat, body: string, path: string): string {
  if (format === 'html') {
    const t = body.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1] ?? body.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1];
    if (t) return decode(t.replace(/<[^>]+>/g, '')).trim().slice(0, 200);
  } else {
    const { meta, rest } = frontmatter(body);
    if (meta.title) return meta.title.slice(0, 200);
    const h = rest.match(/^#\s+(.+)$/m)?.[1];
    if (h) return stripMd(h).slice(0, 200);
  }
  const name = path.split('/').pop() ?? path;
  return name.replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ').trim();
}

/** The first real paragraph, as one plain line (the list shows it under the title). */
export function summaryOf(format: PlanFormat, body: string): string | undefined {
  let text: string;
  if (format === 'html') {
    const meta = body.match(/<meta\s+name=["']description["']\s+content=["']([^"']+)["']/i)?.[1];
    if (meta) return decode(meta).slice(0, 240);
    const p = body.match(/<p[^>]*>([\s\S]*?)<\/p>/i)?.[1];
    if (!p) return undefined;
    text = decode(p.replace(/<[^>]+>/g, ' '));
  } else {
    const { meta, rest } = frontmatter(body);
    if (meta.summary) return meta.summary.slice(0, 240);
    const blocks = rest.split(/\r?\n\s*\r?\n/).map((b) => b.trim());
    const para = blocks.find((b) => b && !/^(#|```|\||-{3,}|<!--)/.test(b));
    if (!para) return undefined;
    text = para.replace(/^>\s?/gm, '').replace(/^[-*]\s+/gm, '');
  }
  const line = stripMd(text);
  if (!line) return undefined;
  return line.length > 240 ? `${line.slice(0, 237).trimEnd()}…` : line;
}

function statusFromWords(s: string): PhaseStatus | null {
  const t = s.toLowerCase();
  if (/(✅|☑|\bdone\b|\bmerged\b|\bshipped\b|\bcomplete(d)?\b|\blive\b)/.test(t)) return 'done';
  if (/(🔄|🚧|⏳|\bdoing\b|in[ -]progress|\bbuilding\b|\bwip\b|\bactive\b|\bunderway\b)/.test(t)) return 'doing';
  if (/(\bnext\b|\bqueued\b|\bup next\b)/.test(t)) return 'next';
  if (/(\blater\b|\bparked\b|\bfuture\b|\bbacklog\b|\btodo\b|\bplanned\b|⬜|☐)/.test(t)) return 'later';
  return null;
}

/** First unfinished phase after the done/doing ones is "next"; the rest are "later". */
function settle(phases: Array<{ name: string; status: PhaseStatus | null; note?: string }>): PlanPhase[] {
  const out: PlanPhase[] = [];
  let sawNext = phases.some((p) => p.status === 'next');
  for (const p of phases) {
    let status = p.status;
    if (!status) {
      status = sawNext ? 'later' : 'next';
      sawNext = true;
    }
    out.push({ name: p.name.slice(0, 160), status, ...(p.note ? { note: p.note.slice(0, 240) } : {}) });
  }
  return out.slice(0, PHASES_CAP);
}

const PHASE_HEADING = /^#{2,4}\s+.*\b(phases?|roadmap|milestones?|status|progress|plan)\b/i;

/**
 * Phases, from (in order): frontmatter-free sources only —
 *  - HTML: <script type="application/json" id="plan-meta">{"phases":[…]}</script>
 *  - markdown: a checklist under a Phases/Roadmap/Status heading
 *    (`- [x] name — note` done, `- [~]`/"(doing)" doing, `- [ ]` next/later),
 *    or a table with a Phase column and a Status column.
 */
export function phasesOf(format: PlanFormat, body: string): PlanPhase[] {
  if (format === 'html') {
    const json = body.match(/<script[^>]*id=["']plan-meta["'][^>]*>([\s\S]*?)<\/script>/i)?.[1];
    if (!json) return [];
    try {
      const meta = JSON.parse(json) as { phases?: Array<{ name?: string; status?: string; note?: string }> };
      return settle((meta.phases ?? []).filter((p) => p?.name).map((p) => ({ name: String(p.name), status: isPhaseStatus(p.status) ? p.status : null, note: p.note })));
    } catch {
      return [];
    }
  }
  const lines = frontmatter(body).rest.split(/\r?\n/);
  // 1) a checklist under a phase heading
  for (let i = 0; i < lines.length; i++) {
    if (!PHASE_HEADING.test(lines[i])) continue;
    const items: Array<{ name: string; status: PhaseStatus | null; note?: string }> = [];
    for (let j = i + 1; j < lines.length && !/^#{1,4}\s/.test(lines[j]); j++) {
      const m = lines[j].match(/^\s{0,3}[-*]\s+\[([ xX~\-/])\]\s+(.+)$/);
      if (!m) continue;
      const [name, note] = stripMd(m[2]).split(/\s+[—–]\s+|\s+-\s+(?=\S)/, 2);
      const mark = m[1].toLowerCase();
      const doing = mark === '~' || mark === '-' || mark === '/' || /\(doing\)|in progress/i.test(m[2]);
      items.push({ name: name.replace(/\((doing|in progress)\)/i, '').trim(), status: mark === 'x' ? 'done' : doing ? 'doing' : null, note });
    }
    if (items.length) return settle(items);
  }
  // 2) a table with Phase + Status columns
  for (let i = 0; i < lines.length - 2; i++) {
    if (!/^\s*\|/.test(lines[i]) || !/^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) continue;
    const head = lines[i].split('|').slice(1, -1).map((c) => c.trim().toLowerCase());
    const nameCol = head.findIndex((h) => /^(phase|milestone|step|stage)/.test(h));
    const statusCol = head.findIndex((h) => /^(status|state)/.test(h));
    if (nameCol < 0 || statusCol < 0) continue;
    const noteCol = head.findIndex((h, k) => k !== nameCol && k !== statusCol && /(what|goal|scope|deliver|note|summary)/.test(h));
    const rows: Array<{ name: string; status: PhaseStatus | null; note?: string }> = [];
    for (let j = i + 2; j < lines.length && /^\s*\|/.test(lines[j]); j++) {
      const cells = lines[j].split('|').slice(1, -1).map((c) => stripMd(c));
      if (!cells[nameCol]) continue;
      rows.push({ name: cells[nameCol], status: statusFromWords(cells[statusCol] ?? ''), note: noteCol >= 0 ? cells[noteCol] || undefined : undefined });
    }
    if (rows.length) return settle(rows);
  }
  // 3) "## Phase 1: …" headings — only when a heading or its section's
  //    "Status:" line says where it stands (a guessed tracker misleads).
  const heads: Array<{ name: string; status: PhaseStatus | null }> = [];
  for (let i = 0; i < lines.length; i++) {
    const h = lines[i].match(/^#{2,3}\s+((?:phase|milestone|wave|sprint)\b\s*[0-9A-Za-z][^\n]*)$/i);
    if (!h) continue;
    let status = statusFromWords(h[1]);
    for (let j = i + 1; !status && j < Math.min(i + 8, lines.length) && !/^#{1,3}\s/.test(lines[j]); j++) {
      const st = lines[j].match(/^\s*(?:[-*>]\s*)?\**(?:status|state)\**\s*[:—–-]\s*(.+)$/i);
      if (st) status = statusFromWords(st[1]);
      else if (/^\s*(?:[-*>]\s*)?(✅|🔄|🚧)/.test(lines[j])) status = statusFromWords(lines[j]);
    }
    const name = stripMd(h[1]).replace(/\s*[([](?:p\d|✅|done|shipped|complete[d]?|in progress|doing)[^)\]]*[)\]]\s*$/i, '').replace(/\s*(✅|🔄|🚧)\s*/g, ' ').trim();
    heads.push({ name, status });
  }
  if (heads.length >= 2 && heads.some((h) => h.status)) return settle(heads);
  return [];
}

/** "2 of 5 done · doing: Screen" — the one line under a plan's title. */
export function phaseSummary(phases: PlanPhase[]): string | undefined {
  if (!phases.length) return undefined;
  const done = phases.filter((p) => p.status === 'done').length;
  const doing = phases.find((p) => p.status === 'doing') ?? phases.find((p) => p.status === 'next');
  const head = `${done} of ${phases.length} done`;
  if (done === phases.length) return head;
  return doing ? `${head} · ${doing.status === 'doing' ? 'now' : 'next'}: ${doing.name}` : head;
}

/** Where a plan stands overall — the list groups by this. */
export function planStage(phases: PlanPhase[], archived = false): 'doing' | 'next' | 'done' | 'reference' | 'archived' {
  if (archived) return 'archived';
  if (!phases.length) return 'reference';
  if (phases.every((p) => p.status === 'done')) return 'done';
  if (phases.some((p) => p.status === 'doing') || phases.some((p) => p.status === 'done')) return 'doing';
  return 'next';
}

/** How the app names a repo when it is the category ("myAI", not "ai_management"). */
const REPO_LABELS: Record<string, string> = { ai_management: 'myAI', ai: 'myAI' };

export function repoLabel(repo: string | undefined): string {
  if (!repo) return 'Other';
  return REPO_LABELS[repo.toLowerCase()] ?? repo;
}

const titleCase = (s: string) => s.replace(/(^|[\s-])([a-z])/g, (_m, a: string, b: string) => `${a}${b.toUpperCase()}`);

/**
 * The index category (operator: "under the right category" — product first):
 * an explicit `product:` (frontmatter or <meta name="product">), else a visual
 * plan's file name ("fleet-sim-plan.html" → "Fleet Sim"), else the repo's label.
 */
export function productOf(repo: string, path: string, format: PlanFormat, raw: string): string {
  const explicit = format === 'md' ? frontmatter(raw).meta.product : raw.match(/<meta\s+name=["']product["']\s+content=["']([^"']+)["']/i)?.[1];
  if (explicit) return decode(explicit).trim().slice(0, 60);
  const m = path.match(/(?:^|\/)visual\/([^/]+?)(?:[-_](?:plan|mock|mockup|design))?\.html?$/i);
  if (m) return titleCase(m[1].replace(/[_-]+/g, ' ').trim()).slice(0, 60);
  return repoLabel(repo);
}

export interface ParsedPlanFile {
  planId: string;
  title: string;
  product: string;
  kind: PlanKind;
  format: PlanFormat;
  summary?: string;
  phases: PlanPhase[];
  workstreamId?: string;
  ownerLane?: string;
  body: string;
  truncated: boolean;
  hash: string;
}

/** Everything the store needs from one plan file. Returns null for a file that isn't a plan. */
export function parsePlanFile(repo: string, path: string, raw: string): ParsedPlanFile | null {
  const format = formatForPath(path);
  if (!format) return null;
  const truncated = raw.length > BODY_CAP;
  const body = truncated ? `${raw.slice(0, BODY_CAP)}\n\n…(cut: the file is longer than the app shows)` : raw;
  const meta = format === 'md' ? frontmatter(raw).meta : {};
  return {
    planId: planIdForPath(repo, path),
    title: titleOf(format, raw, path),
    product: productOf(repo, path, format, raw),
    kind: isKind(meta.kind) ? meta.kind : kindForPath(path),
    format,
    summary: summaryOf(format, raw),
    phases: phasesOf(format, raw),
    workstreamId: meta.workstream || meta.workstreamid || undefined,
    ownerLane: meta.owner || meta.lane || undefined,
    body,
    truncated,
    hash: hashBody(raw),
  };
}
