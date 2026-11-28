// Why a task is stuck, in plain words, and the one action that unblocks it
// (dashboard redesign phase 5: "Stuck items say why in plain words and offer
// the one action that unblocks them"). Pure — the Work page's Stuck tab renders
// it. Patterns match the error text runners actually leave on a task
// (lastError for dead-lettered tasks, notes for blocked ones); anything we
// can't classify says how often it failed and quotes the error, never guesses.

export type StuckAction = 'retry' | 'archive' | 'open';

export interface StuckInput {
  status: string;
  lastError?: string;
  notes?: string;
  retryCount?: number;
}

export interface StuckReason {
  why: string;
  action: StuckAction;
  /** The secondary button. */
  alt: StuckAction;
}

const QUOTE_MAX = 140;

function quote(text: string): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > QUOTE_MAX ? `${one.slice(0, QUOTE_MAX - 1)}…` : one;
}

function times(n?: number): string {
  if (!n || n < 1) return 'more than once';
  return n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`;
}

const RULES: Array<{ re: RegExp; reason: (n?: number) => Omit<StuckReason, 'alt'> & { alt?: StuckAction } }> = [
  {
    // Runners may not open or merge PRs into main (feedback: no autonomous PRs).
    re: /(open|merg)\w*[^.]{0,40}\bPR\b[^.]{0,20}(test\s*(→|->|to)\s*main|into main)|ship (it|test)|autoship/i,
    reason: () => ({ why: 'Runners aren’t allowed to open or merge PRs into main, so only you can ship it. Open it to ship, then its reviews can close.', action: 'open' }),
  },
  {
    re: /\b(401|403)\b|unauthori[sz]ed|not logged in|login (has )?expired|auth(entication)? (failed|expired|error)|oauth|credential|invalid api key/i,
    reason: () => ({ why: 'The runner couldn’t sign in: its login had expired or was refused. Once it is signed in again, a retry should run.', action: 'retry' }),
  },
  {
    re: /\b(429|529)\b|rate.?limit|usage limit|quota|overloaded|over capacity|credit balance/i,
    reason: () => ({ why: 'It hit a usage or rate limit, not a problem with the task itself. A retry in a quieter window should run.', action: 'retry' }),
  },
  {
    re: /timed? ?out|timeout|etimedout|deadline exceeded/i,
    reason: (n) => ({ why: `It ran out of time ${times(n)}. Retry it, or split it into smaller tasks.`, action: 'retry' }),
  },
  {
    re: /not a git repo|no such file or directory|enoent|repo(sitory)? (not found|does not exist|missing)|unknown repo|cannot find repo|not a real repo/i,
    reason: () => ({ why: 'Its repo couldn’t be found on the runner’s Mac, so it can’t run there.', action: 'archive', alt: 'open' }),
  },
  {
    re: /merge conflict|conflict(s)? (in|with)|rebase failed/i,
    reason: () => ({ why: 'It hit a merge conflict it couldn’t resolve on its own. Open it to resolve the conflict by hand.', action: 'open' }),
  },
  {
    re: /(tests?|tsc|type.?check|lint|build|ci)\b.{0,40}\bfail|failing (tests?|checks?)/i,
    reason: (n) => ({ why: `Its checks kept failing (tests, types or build), ${times(n)}. Open it to see what broke.`, action: 'open' }),
  },
];

/** Plain-language reason + action for a dead-lettered or blocked task. */
export function explainStuck(t: StuckInput): StuckReason {
  const text = (t.status === 'blocked' ? t.notes || t.lastError : t.lastError || t.notes) ?? '';
  for (const rule of RULES) {
    if (rule.re.test(text)) {
      const r = rule.reason(t.retryCount);
      return { why: r.why, action: r.action, alt: r.alt ?? (r.action === 'archive' ? 'open' : 'archive') };
    }
  }
  if (t.status === 'blocked') {
    return text
      ? { why: `The agent stopped and said: “${quote(text)}”`, action: 'open', alt: 'retry' }
      : { why: 'The agent stopped and left no reason. Open it to see how far it got.', action: 'open', alt: 'retry' };
  }
  return text
    ? { why: `It failed ${times(t.retryCount)}. Last error: “${quote(text)}”`, action: 'retry', alt: 'archive' }
    : { why: `It failed ${times(t.retryCount)} and left no error message.`, action: 'retry', alt: 'archive' };
}

export const STUCK_ACTION_LABEL: Record<StuckAction, string> = {
  retry: 'Retry',
  archive: 'Archive',
  open: 'Open',
};
