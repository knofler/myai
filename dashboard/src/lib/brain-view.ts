// Brain page wording (dashboard redesign, Brain as one page): how an atom
// reads as a title, which atoms were written "today" (Sydney), and the health
// trend in words. Pure — views/brain.tsx renders it.
import type { BrainAtomMeta, BrainHealthSnapshot } from './brain';
import { parseBrainStamp } from './brain';

/** "mac1-dev-wrap-u-2026-10-19" → "Mac1 dev wrap u · 19 Oct". */
export function atomTitle(slug: string): string {
  const date = slug.match(/-?(\d{4})-(\d{2})-(\d{2})$/);
  const words = (date ? slug.slice(0, date.index) : slug).replace(/[-_]+/g, ' ').trim();
  const head = words ? words[0].toUpperCase() + words.slice(1) : slug;
  if (!date) return head;
  const month = new Date(Date.UTC(+date[1], +date[2] - 1, 1)).toLocaleString('en-AU', { month: 'short', timeZone: 'UTC' });
  return `${head} · ${+date[3]} ${month}`;
}

function sydneyDay(d: Date): string {
  return d.toLocaleDateString('en-CA', { timeZone: 'Australia/Sydney' });
}

/** Atoms written on `now`'s Sydney calendar day, newest first. */
export function writtenToday(atoms: BrainAtomMeta[], now: Date = new Date()): BrainAtomMeta[] {
  const today = sydneyDay(now);
  return atoms
    .filter((a) => {
      const at = parseBrainStamp(a.written);
      return at !== null && sydneyDay(at) === today;
    })
    .sort((a, b) => (b.written ?? '').localeCompare(a.written ?? ''));
}

/** Newest first, optionally one kind. */
export function newestAtoms(atoms: BrainAtomMeta[], kinds?: BrainAtomMeta['kind'][], limit = 50): BrainAtomMeta[] {
  return atoms
    .filter((a) => !kinds || kinds.includes(a.kind))
    .sort((a, b) => (b.written ?? '').localeCompare(a.written ?? ''))
    .slice(0, limit);
}

/** "steady for 5 checks" / "up 4 since the last check" / "down 3 since …". */
export function healthTrend(history: BrainHealthSnapshot[]): string {
  const h = [...history].sort((a, b) => a.at.localeCompare(b.at));
  if (h.length < 2) return 'first check';
  const last = h[h.length - 1].score;
  const prev = h[h.length - 2].score;
  if (Math.abs(last - prev) > 1) return `${last > prev ? 'up' : 'down'} ${Math.abs(last - prev)} since the last check`;
  let steady = 1;
  for (let i = h.length - 2; i >= 0 && Math.abs(h[i].score - last) <= 1; i--) steady++;
  return `steady for ${steady} checks`;
}

export interface AtomGroup {
  atom: BrainAtomMeta;
  /** How many atoms with this title, kind and repo the newest one stands for. */
  count: number;
}

/** Fold repeats — e.g. a dozen auto "checkpoint" atoms in a day — into one
 *  row per (kind, repo, title), keeping the newest and its position. */
export function foldRepeats(atoms: BrainAtomMeta[]): AtomGroup[] {
  const out: AtomGroup[] = [];
  const at = new Map<string, AtomGroup>();
  for (const a of atoms) {
    const key = `${a.kind}|${a.repo}|${atomTitle(a.slug)}`;
    const g = at.get(key);
    if (g) g.count++;
    else {
      const ng = { atom: a, count: 1 };
      at.set(key, ng);
      out.push(ng);
    }
  }
  return out;
}
