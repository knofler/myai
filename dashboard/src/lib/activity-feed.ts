// "Today's activity" rows for the Swarm Control Room. A lane that claims a
// dozen files in a minute used to fill the feed with a dozen near-identical
// path rows (operator's iPhone, 2026-10-28); here consecutive claims from the
// same lane within CLAIM_BURST_MS fold into ONE row ("personal claimed 12 files
// in ai_management/dashboard/src") whose files expand underneath. Mail, merge
// and work events always keep their own row. Pure — control-room.tsx renders it.
import type { SwarmEvent } from './swarm-control';

/** Claims from one lane closer together than this are one burst. */
export const CLAIM_BURST_MS = 5 * 60_000;

export interface ClaimedFile {
  /** Last path segment (a directory claim keeps its trailing name + "/"). */
  name: string;
  /** The full `repo:path` the lane claimed. */
  full: string;
}

export interface ActivityRow {
  key: string;
  /** Newest event's time in the row. */
  t: string;
  lane: string;
  kind: SwarmEvent['kind'];
  label: string;
  /** Claim rows only: every file in the burst, newest first. */
  files?: ClaimedFile[];
}

function splitClaim(label: string): { repo: string; path: string } {
  const i = label.indexOf(':');
  return i > 0 ? { repo: label.slice(0, i), path: label.slice(i + 1) } : { repo: '', path: label };
}

function baseName(path: string): string {
  const dir = path.endsWith('/');
  const parts = path.split('/').filter(Boolean);
  const last = parts[parts.length - 1] ?? path;
  return dir ? `${last}/` : last;
}

/** Deepest directory every path shares ('' when they share none). */
function commonDir(paths: string[]): string {
  const split = paths.map((p) => p.split('/').filter(Boolean));
  const dirs = split.map((s, i) => (paths[i].endsWith('/') ? s : s.slice(0, -1)));
  const out: string[] = [];
  for (let i = 0; i < Math.min(...dirs.map((d) => d.length)); i++) {
    const seg = dirs[0][i];
    if (dirs.every((d) => d[i] === seg)) out.push(seg);
    else break;
  }
  return out.join('/');
}

function claimLabel(files: ClaimedFile[]): string {
  const parts = files.map((f) => splitClaim(f.full));
  const repos = new Set(parts.map((p) => p.repo));
  if (files.length === 1) return `claimed ${files[0].name}`;
  const repo = repos.size === 1 ? [...repos][0] : '';
  const dir = repo ? commonDir(parts.map((p) => p.path)) : '';
  const where = repo ? ` in ${repo}${dir ? `/${dir}` : ''}` : ` across ${repos.size} repos`;
  return `claimed ${files.length} files${where}`;
}

/**
 * Feed rows, newest first, at most `limit`. `events` is the aggregate's list
 * (oldest first, as SwarmLive carries it).
 */
export function activityRows(events: SwarmEvent[], limit = 12): ActivityRow[] {
  const rows: ActivityRow[] = [];
  let burst: { row: ActivityRow; oldest: number } | null = null;
  for (const e of [...events].reverse()) {
    const at = Date.parse(e.t);
    if (e.kind === 'claim') {
      const file = { name: baseName(splitClaim(e.label).path), full: e.label };
      if (burst && burst.row.lane === e.lane && burst.oldest - at <= CLAIM_BURST_MS) {
        burst.row.files!.push(file);
        burst.oldest = at;
        continue;
      }
      if (rows.length >= limit) break;
      const row: ActivityRow = { key: `claim:${e.lane}:${e.t}`, t: e.t, lane: e.lane, kind: 'claim', label: '', files: [file] };
      rows.push(row);
      burst = { row, oldest: at };
      continue;
    }
    if (rows.length >= limit) break;
    // Any other event from the burst's lane ends it; another lane's doesn't.
    if (burst && burst.row.lane === e.lane) burst = null;
    rows.push({ key: `${e.kind}:${e.lane}:${e.t}:${rows.length}`, t: e.t, lane: e.lane, kind: e.kind, label: e.label });
  }
  for (const r of rows) if (r.files) r.label = claimLabel(r.files);
  return rows;
}
