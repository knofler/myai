// Settings › Connections (dashboard redesign phase 6): the tools your agents
// reach through myAI, with each Mac's verified status and the fix when one is
// not OK. The status is what that Mac's 08:00 boot actually proved (handshakes,
// tool lists — scripts/morning_boot.sh), read from its boot report, so it is
// never a guess from config. Pure: the page passes in parsed reports.
import type { BootCheck, BootReport } from './boot-reports';

export type ConnectionState = 'ok' | 'warn' | 'fail' | 'unknown';

export interface ConnectionRow {
  id: string;
  name: string;
  what: string;
  state: ConnectionState;
  /** The boot's own one-line evidence. */
  detail: string;
  /** Shown only when the state is not ok. */
  fix?: string;
}

interface ConnectionDef {
  id: string;
  name: string;
  what: string;
  phase: RegExp;
  fix: string;
}

// Boot phases that prove a connection, in the order an operator reads them.
const DEFS: ConnectionDef[] = [
  {
    id: 'gateway',
    name: 'myAI gateway',
    what: 'Brain, tasks, mail, swarm and leases for every agent on this Mac.',
    phase: /^gateway \/health$/i,
    fix: 'Start it: docker compose up -d gateway (from the AI folder), then reload.',
  },
  {
    id: 'tools',
    name: 'myAI tools',
    what: 'The MCP tools the gateway exposes to agents.',
    phase: /^MCP tool surface$/i,
    fix: 'Rebuild the gateway: docker compose build gateway && docker compose up -d gateway.',
  },
  {
    id: 'bridge',
    name: 'myAI bridge (Claude Code)',
    what: 'How Claude Code sessions reach the gateway — the stdio bridge in each repo’s .mcp.json.',
    phase: /^myai MCP stdio bridge$/i,
    fix: 'Run myai doctor — it re-checks the bridge and names what is wrong.',
  },
  {
    id: 'fleet-configs',
    name: 'Repo MCP configs',
    what: 'Every managed repo’s .mcp.json points at the bridge.',
    phase: /^fleet MCP configs converged$/i,
    fix: 'Run scripts/rollout_mcp_bridge.sh to converge them.',
  },
  {
    id: 'fleet-handshakes',
    name: 'Repo MCP servers',
    what: 'Each repo’s MCP servers answer a handshake the way Claude Code starts them.',
    phase: /^fleet MCP handshakes/i,
    fix: 'Run scripts/verify_fleet_mcp.sh to see which repo and server failed.',
  },
  {
    id: 'docker',
    name: 'Docker MCP gateway',
    what: 'Lane profiles for the containerised MCP servers.',
    phase: /^docker MCP profiles$/i,
    fix: 'Run myai doctor; it rebuilds missing lane profiles.',
  },
  {
    id: 'antigravity',
    name: 'Antigravity (agy)',
    what: 'The agy lane reaches the same myAI bridge.',
    phase: /^antigravity MCP/i,
    fix: 'Run scripts/rollout_mcp_bridge.sh to rewrite agy’s MCP config.',
  },
];

function stateOf(c: BootCheck | undefined): ConnectionState {
  if (!c) return 'unknown';
  if (c.status === 'PASS') return 'ok';
  if (c.status === 'FAIL') return 'fail';
  if (c.status === 'WARN') return 'warn';
  return 'unknown';
}

/** One Mac's connections, from its boot report. A phase the boot didn't run
 *  (an older script, or a skipped phase) is `unknown`, never assumed OK. */
export function connectionRows(report: Pick<BootReport, 'checks'>): ConnectionRow[] {
  return DEFS.map((d) => {
    const check = report.checks.find((c) => d.phase.test(c.phase));
    const state = stateOf(check);
    return {
      id: d.id,
      name: d.name,
      what: d.what,
      state,
      detail: check?.detail || (state === 'unknown' ? 'Not checked by this Mac’s last boot.' : ''),
      ...(state === 'ok' ? {} : { fix: state === 'unknown' ? 'Run myai doctor on that Mac to check it now.' : d.fix }),
    };
  });
}

export const STATE_LABEL: Record<ConnectionState, string> = {
  ok: 'Connected',
  warn: 'Needs a look',
  fail: 'Failed',
  unknown: 'Not checked',
};
