// Lanes & swarm master — the data model behind the /swarm Live tab's per-Mac
// panel (MAIL_LANE_SONNET_MASTER brief, ACCEPTANCE 5 + ADDENDUM 5 + FINAL
// DECISION guardrail 4). Pure logic — no fetch, no fs, no React — so every rule
// is unit-tested; GET /api/swarm/lanes gathers the inputs and the component
// only renders what comes out of buildLanesPanel().
//
// Sources, all live from the gateway (no new gateway endpoint):
//   - swarm_live                       lanes per host with busy/idle/unknown
//                                      (the same presence + claim leases the
//                                      swarm tick and check_session read)
//   - lease_list swarm-coordinator:    holder, epoch, acquiredAt (lease age)
//   - lease_list lane:                 presence lease meta (profile, model, tab,
//                                      idleSec / lastActivityAt when the tick
//                                      publishes them)
//   - lease_list telemetry:            CONTRACT v2 (2026-11-20): keyed lease
//                                      meta, refreshed by its writer's heartbeat
//                                      (the gateway mounts the repo read-only, so
//                                      STATE.md sections are out):
//                                        telemetry:mail:<host>          router counts
//                                        telemetry:doorway-budget:<host> doorway $
//                                        telemetry:doorway-chat:<host>   pointer + context
//                                      Freshness = the lease's stale flag + heartbeatAt.
// Hosts come from data (config/swarm_hosts.txt, leases) — never a
// hard-coded list, because the framework is distributable.

import type { LaneRow, SwarmLive } from '@/lib/swarm-control';

// ── inputs ───────────────────────────────────────────────────────────────────

/** One keyed lease as lease_list returns it (dates arrive as ISO strings). */
export interface LeaseInput {
  key: string;
  holder: string;
  epoch: number;
  acquiredAt?: string | null;
  heartbeatAt?: string | null;
  leaseUntil?: string | null;
  meta?: Record<string, unknown>;
  stale: boolean;
}

/** One line of config/swarm_roles.txt: `<host|*> master=<lane> decider=<lane> heavy=<lane> comms=<lane>`. */
export interface SwarmRoles {
  master?: string;
  decider?: string;
  heavy?: string;
  comms?: string;
}

export interface HostConfig {
  host: string;
  label?: string;
  note?: string;
}

export interface LanesPanelInput {
  /** null when swarm_live failed — lanes then come from leases + config only. */
  live: SwarmLive | null;
  /** lease_list prefix `swarm-coordinator:` — the master's badge (doorway). */
  coordinatorLeases: LeaseInput[];
  /** lease_list prefix `mail-router:` — the myai-mail router's own lease (comms).
   *  Optional: older gateways / tests pass none. */
  routerLeases?: LeaseInput[];
  presenceLeases: LeaseInput[];
  /** lease_list prefix `telemetry:` — telemetry:<mail|doorway-budget|doorway-chat>:<host>. */
  telemetryLeases: LeaseInput[];
  hosts: HostConfig[];
  /** config/swarm_roles.txt (parseSwarmRoles): host (lower-cased) or '*' → roles.
   *  Optional — absent means no role rules (older checkouts have no file). */
  roles?: Record<string, SwarmRoles>;
  /** boot_lanes.txt: host (lower-cased) or '*' → lanes boot starts there. */
  bootLanes: Record<string, string[]>;
  now: Date;
}

// ── outputs ──────────────────────────────────────────────────────────────────

/** Sessions: busy/idle/dead/unknown. The mail container: up/down (its own
 *  telemetry). The decider: never dead — `off` ("Not running") when it has no
 *  live session, because by design it runs no watcher and may be closed. */
export type LaneStatus = 'busy' | 'idle' | 'dead' | 'unknown' | 'up' | 'down' | 'off';

export interface LeaseView {
  key: string;
  holder: string;
  lane: string;
  epoch: number;
  /** Seconds since acquiredAt — how long this holder has held it. */
  heldSec: number | null;
  /** Seconds since the last heartbeat. */
  heartbeatAgeSec: number | null;
  stale: boolean;
}

export interface RouterView {
  /** False when telemetry:mail:<host> is absent. */
  reporting: boolean;
  /** up = the router says up AND its last inbox poll is under 2 minutes old. */
  up: boolean;
  /** Reported up but the poll is older than ROUTER_POLL_STALE_SEC. */
  pollStale: boolean;
  routed: number | null;
  escalated: number | null;
  queuedForDecider: number | null;
  lastMailAt: string | null;
  lastPollAt: string | null;
  deadLanes: string[];
}

export interface LaneView {
  lane: string;
  /** `container` for the mail service (no model, no tab); everything else is a session. */
  kind: 'session' | 'container';
  /** Its role on this Mac per swarm_roles.txt, when it has one. */
  /** THE RULE (operator 2026-11-21): `decider` (doorway) is the master and holds
   *  swarm-coordinator; `comms` is the myai-mail router (mail-router lease) —
   *  it carries the mail and is never the master. */
  role?: 'decider' | 'comms' | 'heavy';
  status: LaneStatus;
  /** Why it is DEAD: 'router' (the router's deadLanes), 'stale-tick', 'no-session'. */
  deadReason?: 'router' | 'stale-tick' | 'no-session';
  idleSec: number | null;
  lastSeenAt: string | null;
  profile: string | null;
  model: string | null;
  tab: string | null;
  isCoordinator: boolean;
}

export interface BudgetView {
  /** This Mac's own share, month to date. */
  mtdUsd: number | null;
  /** Both Macs together — the $ cap is shared (fleetMtdUsd, else the sum across hosts). */
  fleetMtdUsd: number | null;
  todayUsd: number | null;
  capUsd: number | null;
  /** 0..1+, fleet mtd / cap when both are known, else the reported pct. */
  ratio: number | null;
  paused: boolean;
  tone: 'ok' | 'warn' | 'err';
  updatedAt: string | null;
  stale: boolean;
  /** Per job class (doorway API lane, 2026-11-23): fleet spend vs the class cap.
   *  Empty when the writer sends no classCaps/byClass (older the budget writer). */
  classes: BudgetClassView[];
}

export interface BudgetClassView {
  name: string;
  /** Fleet spend for this class, month to date (sum of every host's byClass). */
  spentUsd: number;
  capUsd: number | null;
  ratio: number | null;
  tone: 'ok' | 'warn' | 'err';
}

export interface ChatView {
  pointerSha: string | null;
  summary: string | null;
  contextTokens: number | null;
  /** Over the addendum's ~80k warning line. */
  contextHigh: boolean;
  updatedAt: string | null;
  stale: boolean;
}

export interface HostCard {
  /** Display name (config casing when the host is configured). */
  host: string;
  /** Lower-cased — the form lease keys and mail addresses use. */
  key: string;
  label: string | null;
  /** The master: the swarm-coordinator holder's lane when a session holds it,
   *  else the decider it should be (swarm_roles.txt decider=, default doorway). */
  masterLane: string;
  /** How the badge stands against THE RULE (operator 2026-11-21):
   *  ok = the decider holds it · failover = another session holds it ·
   *  vacant = nobody holds it · breach = the router (a daemon) holds it. */
  masterState: 'ok' | 'failover' | 'vacant' | 'breach';
  /** Who carries the mail: the mail-router lease holder (myai-mail), or null. */
  comms: string | null;
  /** The one display line every reporter shows (shr_master_display):
   *  "master: doorway (decider, phone doorway) · comms: myai-mail (carries the mail, holds mail-router lease)". */
  masterLine: string;
  /** The mail-router lease (comms), when present. */
  routerLease: LeaseView | null;
  lease: LeaseView | null;
  router: RouterView;
  lanes: LaneView[];
  budget: BudgetView | null;
  chat: ChatView | null;
}

export interface LanesPanel {
  generatedAt: string;
  hosts: HostCard[];
}

/** What GET /api/swarm/lanes returns. */
export type LanesPanelResponse =
  | { available: true; panel: LanesPanel; fetchedAt: string; partial: string[] }
  | { available: false; reason: string; fetchedAt: string };

// ── constants ────────────────────────────────────────────────────────────────

export const TELEMETRY_KINDS = ['mail', 'doorway-budget', 'doorway-chat'] as const;
export type TelemetryKind = (typeof TELEMETRY_KINDS)[number];
/** RUNTIME brief: the router's healthcheck wants an inbox poll under 2 minutes old. */
export const ROUTER_POLL_STALE_SEC = 120;
/** A budget / chat report not refreshed for this long is shown "as of …". */
export const TELEMETRY_STALE_SEC = 30 * 60;
/** ADDENDUM 4: warn when doorway's live context exceeds ~80k. */
export const CONTEXT_WARN_TOKENS = 80_000;
/** FINAL DECISION 3: WARN_AT=0.7 of the monthly cap. */
export const BUDGET_WARN_AT = 0.7;
/** Operator naming 2026-11-20: the router lane is `mail` (container `myai-mail`);
 *  its lease holder is `<host>/mail/<container-id>`. `mail-router` (the brief's
 *  first name) is read as an alias so an older writer still lands on one row. */
export const ROUTER_LANE = 'mail';
export const ROUTER_CONTAINER = 'myai-mail';
const LANE_ALIASES: Record<string, string> = { 'mail-router': ROUTER_LANE };
export const laneName = (n: string): string => LANE_ALIASES[n] ?? n;
/** The decider when swarm_roles.txt names none (scripts/lib/swarm_host_roles.sh). */
export const DEFAULT_DECIDER = 'doorway';
/** A lease holder's comms label: the router lane reads as its container. */
export const commsLabel = (lane: string): string => (lane === ROUTER_LANE ? ROUTER_CONTAINER : lane);
/** The router is a daemon lane: it may never hold swarm-coordinator (shr_is_daemon_lane). */
export const isDaemonLane = (lane: string): boolean => laneName(lane) === ROUTER_LANE;
/** The badge's state against THE RULE, from the valid holder lane (null = nobody). */
export function masterStateOf(holderLane: string | null, decider: string): HostCard['masterState'] {
  if (!holderLane) return 'vacant';
  if (isDaemonLane(holderLane)) return 'breach';
  return holderLane === decider ? 'ok' : 'failover';
}
/** Same wording as shr_master_display (scripts/lib/swarm_host_roles.sh). */
export function masterLine(holderLane: string | null, decider: string = DEFAULT_DECIDER): string {
  const state = masterStateOf(holderLane, decider);
  const head =
    state === 'vacant'
      ? `master: nobody holds the swarm-coordinator lease (should be ${decider})`
      : state === 'breach'
        ? `master: NONE — ${commsLabel(laneName(holderLane!))} holds swarm-coordinator, which breaks the rule (should be ${decider})`
        : state === 'ok'
          ? `master: ${holderLane} (decider, phone doorway)`
          : `master: ${holderLane} (failover — ${decider} is offline)`;
  return `${head} · comms: ${ROUTER_CONTAINER} (carries the mail, holds mail-router lease)`;
}

// ── small helpers ────────────────────────────────────────────────────────────

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

export function secondsSince(iso: string | null | undefined, now: Date): number | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.round((now.getTime() - t) / 1000));
}

/** "45s" / "12m" / "3h 05m" / "2d 4h" — "—" for unknown. */
export function ageText(sec: number | null): string {
  if (sec == null) return '—';
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m`;
  if (sec < 86_400) return `${Math.floor(sec / 3600)}h ${String(Math.floor((sec % 3600) / 60)).padStart(2, '0')}m`;
  return `${Math.floor(sec / 86_400)}d ${Math.floor((sec % 86_400) / 3600)}h`;
}

/** "$123.40" — "—" for unknown. */
export function usd(v: number | null): string {
  return v == null ? '—' : `$${v.toFixed(2)}`;
}

/** 52341 → "52k" ; 1200 → "1.2k" ; null → "—". */
export function tokensText(v: number | null): string {
  if (v == null) return '—';
  if (v >= 10_000) return `${Math.round(v / 1000)}k`;
  if (v >= 1000) return `${(v / 1000).toFixed(1)}k`;
  return String(v);
}

// ── config parsing (pure; the route reads the files) ─────────────────────────

/** config/swarm_roles.txt → { host-lower | '*': { master, decider, heavy, comms } }. */
export function parseSwarmRoles(text: string | null): Record<string, SwarmRoles> {
  const out: Record<string, SwarmRoles> = {};
  if (!text) return out;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/#.*/, '').trim();
    if (!line) continue;
    const [host, ...fields] = line.split(/\s+/);
    const r: SwarmRoles = {};
    for (const f of fields) {
      const m = f.match(/^(master|decider|heavy|comms)=(\S+)$/);
      if (m) r[m[1] as keyof SwarmRoles] = laneName(m[2]);
    }
    if (host && Object.keys(r).length) out[host.toLowerCase()] = r;
  }
  return out;
}

/** config/swarm_hosts.txt: `<host> <label> <note…>`, # comments. */
export function parseSwarmHosts(text: string | null): HostConfig[] {
  if (!text) return [];
  const out: HostConfig[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.replace(/#.*/, '').trim();
    if (!line) continue;
    const [host, label, ...rest] = line.split(/\s+/);
    if (!host || out.some((h) => h.host.toLowerCase() === host.toLowerCase())) continue;
    out.push({ host, ...(label ? { label } : {}), ...(rest.length ? { note: rest.join(' ') } : {}) });
  }
  return out;
}

/** config/boot_lanes.txt: `<host|*>:<lane> [<lane> …]` → { host-lower | '*': lanes }. */
export function parseBootLanes(text: string | null): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (!text) return out;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/#.*/, '').trim();
    const i = line.indexOf(':');
    if (i <= 0) continue;
    const host = line.slice(0, i).trim().toLowerCase();
    const lanes = line.slice(i + 1).split(/[\s,]+/).filter(Boolean);
    if (host && lanes.length) out[host] = lanes;
  }
  return out;
}

/** One host's telemetry lease of a kind (keys compare case-insensitively). */
export function telemetryFor(leases: LeaseInput[], kind: TelemetryKind, host: string): LeaseInput | null {
  const want = `telemetry:${kind}:${host}`.toLowerCase();
  return leases.find((l) => l.key.toLowerCase() === want) ?? null;
}

/** The host a telemetry lease reports for (`telemetry:<kind>:<host>`), lower-cased. */
function telemetryHost(l: LeaseInput): string {
  const m = l.key.toLowerCase().match(/^telemetry:(?:mail|doorway-budget|doorway-chat):(.+)$/);
  return m ? m[1] : '';
}

// ── shaping ──────────────────────────────────────────────────────────────────

function holderLane(holder: string): string {
  return laneName(holder.split('/')[1] ?? '');
}

function leaseHost(l: LeaseInput, prefix: string): string {
  const m = str(l.meta?.host);
  if (m) return m.toLowerCase();
  if (prefix === 'lane:') return (l.key.slice(prefix.length).split(':')[0] ?? '').toLowerCase();
  return (l.key.slice(prefix.length) || l.holder.split('/')[0] || '').toLowerCase();
}

function toLease(l: LeaseInput, now: Date): LeaseView {
  return {
    key: l.key,
    holder: l.holder,
    lane: laneName(str(l.meta?.lane) ?? holderLane(l.holder)),
    epoch: l.epoch,
    heldSec: secondsSince(l.acquiredAt, now),
    heartbeatAgeSec: secondsSince(l.heartbeatAt, now),
    stale: l.stale,
  };
}

/** Router counts from telemetry:mail:<host> (a lease, or bare meta in tests). A
 *  stale lease means the router stopped heartbeating: never shown as up. */
export function shapeRouter(raw: unknown, now: Date, leaseStale = false): RouterView {
  const r = obj(raw);
  if (!r) {
    return {
      reporting: false, up: false, pollStale: false, routed: null, escalated: null,
      queuedForDecider: null, lastMailAt: null, lastPollAt: null, deadLanes: [],
    };
  }
  const lastPollAt = str(r.lastPollAt);
  const pollAge = secondsSince(lastPollAt, now);
  const pollStale = leaseStale || pollAge == null || pollAge > ROUTER_POLL_STALE_SEC;
  const dead = Array.isArray(r.deadLanes) ? r.deadLanes.filter((d): d is string => typeof d === 'string' && !!d.trim()) : [];
  return {
    reporting: true,
    up: r.up === true && !pollStale,
    pollStale: r.up === true && pollStale,
    routed: num(r.routed),
    escalated: num(r.escalated),
    queuedForDecider: num(r.queuedForDecider),
    lastMailAt: str(r.lastMailAt),
    lastPollAt,
    deadLanes: [...new Set(dead.map((d) => d.trim()))],
  };
}

/** Doorway $ for one Mac. The cap is SHARED by both Macs (FINAL DECISION 3), so
 *  the meter is fleet spend vs cap: the writer's fleetMtdUsd, else `fleetSum`
 *  (this panel's sum across hosts). mtdUsd stays this Mac's own share. */
/** Per-class rows: caps from classCaps (writer order), spend from `fleetByClass`
 *  (every host summed) else this host's own byClass. Reserve-style classes with
 *  no spend still show, so the operator sees every cap. */
export function shapeBudgetClasses(raw: unknown, fleetByClass?: Record<string, number> | null): BudgetClassView[] {
  const b = obj(raw);
  if (!b) return [];
  const caps = obj(b.classCaps) ?? {};
  const own = obj(b.byClass) ?? {};
  const spent = fleetByClass ?? Object.fromEntries(
    Object.entries(own).map(([k, v]) => [k, num(v)]).filter((e): e is [string, number] => e[1] != null),
  );
  const names = [...Object.keys(caps), ...Object.keys(spent).filter((k) => !(k in caps))];
  return names.map((name) => {
    const capUsd = num(caps[name]);
    const spentUsd = spent[name] ?? 0;
    const ratio = capUsd != null && capUsd > 0 ? spentUsd / capUsd : null;
    const tone: BudgetClassView['tone'] = ratio != null && ratio >= 1 ? 'err' : ratio != null && ratio >= BUDGET_WARN_AT ? 'warn' : 'ok';
    return { name, spentUsd, capUsd, ratio, tone };
  });
}

/** Sum byClass across every host's doorway-budget meta (null when none send it). */
export function sumByClass(metas: unknown[]): Record<string, number> | null {
  const out: Record<string, number> = {};
  let any = false;
  for (const m of metas) {
    const bc = obj(obj(m)?.byClass);
    if (!bc) continue;
    for (const [k, v] of Object.entries(bc)) {
      const n = num(v);
      if (n == null) continue;
      out[k] = Math.round(((out[k] ?? 0) + n) * 100) / 100;
      any = true;
    }
  }
  return any ? out : null;
}

export function shapeBudget(raw: unknown, now: Date, opts: { leaseStale?: boolean; heartbeatAt?: string | null; fleetSum?: number | null; fleetByClass?: Record<string, number> | null } = {}): BudgetView | null {
  const b = obj(raw);
  if (!b) return null;
  const mtd = num(b.mtdUsd);
  const fleet = num(b.fleetMtdUsd) ?? opts.fleetSum ?? mtd;
  const cap = num(b.capUsd);
  let ratio: number | null = null;
  if (fleet != null && cap != null && cap > 0) ratio = fleet / cap;
  else {
    const p = num(b.pct);
    // Writers may send 0..1 or 0..100; anything above 1.5 is a percentage.
    if (p != null) ratio = p > 1.5 ? p / 100 : p;
  }
  const paused = b.paused === true;
  const tone: BudgetView['tone'] = paused || (ratio != null && ratio >= 1) ? 'err' : ratio != null && ratio >= BUDGET_WARN_AT ? 'warn' : 'ok';
  const updatedAt = str(b.updatedAt) ?? opts.heartbeatAt ?? null;
  const age = secondsSince(updatedAt, now);
  return {
    mtdUsd: mtd, fleetMtdUsd: fleet, todayUsd: num(b.todayUsd), capUsd: cap, ratio, paused, tone, updatedAt,
    stale: !!opts.leaseStale || age == null || age > TELEMETRY_STALE_SEC,
    classes: shapeBudgetClasses(b, opts.fleetByClass),
  };
}

export function shapeChat(raw: unknown, now: Date, opts: { leaseStale?: boolean; heartbeatAt?: string | null } = {}): ChatView | null {
  const c = obj(raw);
  if (!c) return null;
  const tokens = num(c.contextTokens);
  const updatedAt = str(c.updatedAt) ?? opts.heartbeatAt ?? null;
  const age = secondsSince(updatedAt, now);
  return {
    pointerSha: str(c.pointerSha),
    summary: str(c.summary),
    contextTokens: tokens,
    contextHigh: tokens != null && tokens > CONTEXT_WARN_TOKENS,
    updatedAt,
    stale: !!opts.leaseStale || age == null || age > TELEMETRY_STALE_SEC,
  };
}

/** Idle seconds from presence meta: idleSec (as of the heartbeat) or lastActivityAt. */
function idleFromMeta(meta: Record<string, unknown> | undefined, heartbeatAt: string | null | undefined, now: Date): number | null {
  if (!meta) return null;
  const at = str(meta.lastActivityAt);
  if (at) return secondsSince(at, now);
  const idle = num(meta.idleSec);
  if (idle == null) return null;
  return idle + (secondsSince(heartbeatAt, now) ?? 0);
}

export function buildLanesPanel(input: LanesPanelInput): LanesPanel {
  const { live, coordinatorLeases, presenceLeases, telemetryLeases, hosts: config, bootLanes, now } = input;
  const routerLeases = input.routerLeases ?? [];
  const roles = input.roles ?? {};

  // ── hosts: configured order first, then every host the data mentions ──
  const display = new Map<string, HostConfig>();
  for (const h of config) display.set(h.host.toLowerCase(), h);
  const seen = new Set<string>(display.keys());
  for (const l of coordinatorLeases) seen.add(leaseHost(l, 'swarm-coordinator:'));
  for (const l of routerLeases) seen.add(leaseHost(l, 'mail-router:'));
  for (const l of presenceLeases) seen.add(leaseHost(l, 'lane:'));
  for (const l of live?.lanes ?? []) if (l.lastSeenAt) seen.add(l.host.toLowerCase());
  for (const l of telemetryLeases) seen.add(telemetryHost(l));
  seen.delete('');
  const configured = config.map((h) => h.host.toLowerCase());
  const order = [...configured, ...[...seen].filter((h) => !configured.includes(h)).sort()];

  // The $ cap is shared: when writers don't send fleetMtdUsd, the meter uses the
  // sum of every host's reported mtd (null when nobody reports one).
  const mtds = order
    .map((h) => num(obj(telemetryFor(telemetryLeases, 'doorway-budget', h)?.meta)?.mtdUsd))
    .filter((v): v is number => v != null);
  const fleetSum = mtds.length ? mtds.reduce((a, b) => a + b, 0) : null;
  const fleetByClass = sumByClass(order.map((h) => telemetryFor(telemetryLeases, 'doorway-budget', h)?.meta));

  const hosts: HostCard[] = order.map((key) => {
    const cfg = display.get(key);
    const coordLease = coordinatorLeases.find((l) => leaseHost(l, 'swarm-coordinator:') === key) ?? null;
    const lease = coordLease ? toLease(coordLease, now) : null;
    const rLease = routerLeases.find((l) => leaseHost(l, 'mail-router:') === key) ?? null;
    const routerLease = rLease ? toLease(rLease, now) : null;
    const mailT = telemetryFor(telemetryLeases, 'mail', key);
    const router = shapeRouter(mailT?.meta, now, !!mailT?.stale);

    // ── lanes on this host ──
    const liveRows = (live?.lanes ?? []).filter((l) => l.host.toLowerCase() === key);
    const presence = presenceLeases.filter((l) => leaseHost(l, 'lane:') === key);
    const expected = new Set(bootLanes[key] ?? bootLanes['*'] ?? []);
    const routerDead = new Set(router.deadLanes.map(laneName));
    const names: string[] = [];
    const add = (n: string) => {
      if (n && !names.includes(n)) names.push(n);
    };
    const hostRoles: SwarmRoles = roles[key] ?? roles['*'] ?? {};
    const decider = hostRoles.decider ?? DEFAULT_DECIDER;
    const commsLane = hostRoles.comms ?? ROUTER_LANE;
    const roleOf = (lane: string): LaneView['role'] =>
      lane === decider && hostRoles.decider ? 'decider' : lane === commsLane ? 'comms' : lane === hostRoles.heavy ? 'heavy' : undefined;
    const holderLane = lease && !lease.stale ? lease.lane : null;
    const masterState = masterStateOf(holderLane, decider);
    const masterLane = masterState === 'ok' || masterState === 'failover' ? holderLane! : decider;
    const comms = routerLease && !routerLease.stale ? commsLabel(routerLease.lane) : router.reporting && router.up ? ROUTER_CONTAINER : null;
    // Coordinator first, then the decider (doorway) — always listed: it is the
    // operator's lane on every Mac — then everything else in swarm_live order.
    if (lease) add(lease.lane);
    if (hostRoles.decider) add(hostRoles.decider);
    // swarm_live order, but only lanes that ever reported on THIS host —
    // swarm_live crosses every lane with every host.
    for (const r of liveRows) if (r.lastSeenAt || r.state !== 'unknown') add(r.lane);
    const presLane = (p: LeaseInput) => laneName(str(p.meta?.lane) ?? p.key.split(':')[2] ?? '');
    for (const p of presence) add(presLane(p));
    for (const e of expected) add(e);
    for (const d of routerDead) add(laneName(d));
    if (router.reporting) add(ROUTER_LANE);

    const lanes: LaneView[] = names.map((lane) => {
      const row: LaneRow | undefined = liveRows.find((r) => r.lane === lane);
      const pres = presence.find((p) => presLane(p) === lane);
      const isCoordinator = !!lease && lease.lane === lane;
      const kind: LaneView['kind'] = lane === ROUTER_LANE ? 'container' : 'session';
      const role = roleOf(lane);
      const meta = pres?.meta ?? (isCoordinator ? coordLease?.meta : undefined);
      const freshTick = (!!pres && !pres.stale) || (isCoordinator && !!lease && !lease.stale);
      let status: LaneStatus = row?.state === 'busy' ? 'busy' : row?.state === 'idle' || freshTick ? 'idle' : 'unknown';
      let deadReason: LaneView['deadReason'];
      if (kind === 'container') {
        // The mail service is a container, not a session: its row is its own
        // telemetry (up/down), never idle/dead.
        status = router.reporting ? (router.up ? 'up' : 'down') : 'unknown';
      } else if (role === 'decider') {
        // Never dead: no watcher by design, and it may simply be closed.
        if (status === 'unknown') status = 'off';
      } else if (routerDead.has(lane)) {
        status = 'dead';
        deadReason = 'router';
      } else if (status === 'unknown' && pres?.stale) {
        status = 'dead';
        deadReason = 'stale-tick';
      } else if (status === 'unknown' && expected.has(lane)) {
        status = 'dead';
        deadReason = 'no-session';
      }
      return {
        lane,
        kind,
        ...(role ? { role } : {}),
        status,
        ...(deadReason ? { deadReason } : {}),
        idleSec: status === 'idle' ? idleFromMeta(meta, pres?.heartbeatAt ?? coordLease?.heartbeatAt, now) : status === 'busy' ? 0 : null,
        lastSeenAt: row?.lastSeenAt ?? pres?.heartbeatAt ?? null,
        profile: kind === 'container' ? null : str(meta?.profile),
        model: kind === 'container' ? null : str(meta?.model),
        tab: kind === 'container' ? null : str(meta?.tab),
        isCoordinator,
      };
    });

    return {
      host: cfg?.host ?? key,
      key,
      label: cfg?.label ?? null,
      masterLane,
      masterState,
      comms,
      masterLine: masterLine(holderLane, decider),
      lease,
      routerLease,
      router,
      lanes,
      budget: (() => {
        const t = telemetryFor(telemetryLeases, 'doorway-budget', key);
        return shapeBudget(t?.meta, now, { leaseStale: !!t?.stale, heartbeatAt: t?.heartbeatAt, fleetSum, fleetByClass });
      })(),
      chat: (() => {
        const t = telemetryFor(telemetryLeases, 'doorway-chat', key);
        return shapeChat(t?.meta, now, { leaseStale: !!t?.stale, heartbeatAt: t?.heartbeatAt });
      })(),
    };
  });

  return { generatedAt: now.toISOString(), hosts };
}
