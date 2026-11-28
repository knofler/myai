#!/usr/bin/env bash
# swarm_status.sh — phone-sized swarm status, script-only (no model calls).
# mail-cfbe9105 / mail-ec2ec084 (2026-11-23): the operator reaches the master
# (personal) by Remote Control; the master runs these instead of reading logs.
#
#   swarm_status.sh status <lane>   lane BUSY/IDLE, task, branch, claims, last 5 actions
#   swarm_status.sh waiting         questions waiting on the operator
#                                   (workstreams + unacked [OPERATOR] mail)
#   swarm_status.sh prs             open PRs + merged today (host PR snapshot)
#
# Data comes from the gateway's MCP tools only: swarm_live (leases, mailbox,
# task store, the host-written state/swarm/prs.json) and workstream_list.
# The gateway never calls GitHub, so `prs` is as fresh as that snapshot and
# says so when it is stale or missing. Times are Sydney.
#
# ENV (tests): SWARM_STATUS_LIVE_FILE / SWARM_STATUS_STREAMS_FILE read JSON from
# a file instead of the gateway. MCP_PORT / SWARM_STATUS_URL pick the gateway.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
PY=/usr/bin/python3; [ -x "$PY" ] || PY=python3

usage() { sed -n '5,10p' "$0" | sed 's/^# \{0,1\}//'; }

CMD="${1:-}"
case "$CMD" in
  status) [ -n "${2:-}" ] || { echo "usage: swarm_status.sh status <lane>" >&2; exit 2; } ;;
  waiting|prs) ;;
  -h|--help|help) usage; exit 0 ;;
  *) usage >&2; exit 2 ;;
esac

BASE="${SWARM_STATUS_URL:-http://localhost:${MCP_PORT:-3100}}"
gw_token() {
  if [ -z "${GATEWAY_LOCAL_TOKEN:-}" ] && [ -f "$HERE/lib/gateway.sh" ]; then
    # shellcheck source=scripts/lib/gateway.sh
    . "$HERE/lib/gateway.sh"
  fi
  printf '%s' "${GATEWAY_LOCAL_TOKEN:-myai-local-bridge-dev}"
}

# mcp_call <tool> <json-args> — the tool's JSON result on stdout (rc 1 on failure).
mcp_call() {
  local body
  body="$(curl -sf -m 10 -X POST "$BASE/mcp" -H 'content-type: application/json' \
    -H "x-gateway-local-token: $(gw_token)" \
    -d "{\"jsonrpc\":\"2.0\",\"method\":\"tools/call\",\"id\":1,\"params\":{\"name\":\"$1\",\"arguments\":$2}}" 2>/dev/null)" || return 1
  printf '%s' "$body" | "$PY" -c 'import sys,json
d=json.load(sys.stdin); print(d["result"]["content"][0]["text"])' 2>/dev/null
}

live_json() {
  if [ -n "${SWARM_STATUS_LIVE_FILE:-}" ]; then cat "$SWARM_STATUS_LIVE_FILE"; return; fi
  mcp_call swarm_live '{}'
}

streams_json() {
  if [ -n "${SWARM_STATUS_STREAMS_FILE:-}" ]; then cat "$SWARM_STATUS_STREAMS_FILE"; return; fi
  mcp_call workstream_list '{"stage":"waiting","limit":50}'
}

LIVE="$(live_json)"
STREAMS=""
[ "$CMD" = waiting ] && STREAMS="$(streams_json)"
if [ -z "$LIVE" ] && [ "$CMD" != waiting ]; then
  echo "🟥 gateway unreachable or refused the token — no swarm status (check: myai doctor)"
  exit 1
fi

# shellcheck disable=SC2016  # a python program; $ is not shell here
LIVE="$LIVE" STREAMS="$STREAMS" "$PY" - "$CMD" "${2:-}" <<'PYEOF'
import json, os, re, sys
from datetime import datetime, timezone, timedelta

STATUS_EVENT_LIMIT, PRS_OPEN_LIMIT, WAITING_LIMIT = 5, 15, 10
cmd, arg = sys.argv[1], sys.argv[2].lower()
OPERATOR_RE = re.compile(r"\[OPERATOR\]\s*", re.I)

def load(name):
    try:
        return json.loads(os.environ.get(name) or "null")
    except Exception:
        return None

try:
    from zoneinfo import ZoneInfo
    TZ = ZoneInfo("Australia/Sydney")
except Exception:  # very old python: fixed AEDT
    TZ = timezone(timedelta(hours=11))

def syd(iso):
    if not iso:
        return ""
    try:
        d = datetime.fromisoformat(str(iso).replace("Z", "+00:00"))
    except Exception:
        return ""
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return d.astimezone(TZ).strftime("%H:%M")

def lane_tag(state):
    return {"busy": "🟨 BUSY", "idle": "🟩 IDLE"}.get(state, "⬜ UNKNOWN")

live = load("LIVE") or {}
out = []

if cmd == "status":
    lanes = [l for l in live.get("lanes", []) if str(l.get("lane", "")).lower() == arg]
    if not lanes:
        known = []
        for l in live.get("lanes", []):
            if l.get("lane") not in known:
                known.append(l.get("lane"))
        print(f'No lane "{arg}" is heartbeating.' + (f" Known: {', '.join(known)}." if known else ""))
        sys.exit(0)
    coord = live.get("coordinator") or {}
    for l in lanes:
        seen = f" · seen {syd(l.get('lastSeenAt'))}" if l.get("lastSeenAt") else ""
        out.append(f"{l.get('host')}/{l.get('lane')}: {lane_tag(l.get('state'))}{seen}")
        t = l.get("currentTask")
        if t:
            out.append(f"task: {t.get('title')}" + (f" ({t['repo']})" if t.get("repo") else ""))
        if l.get("branch"):
            out.append(f"branch: {l['branch']}")
        n = l.get("claimCount") or 0
        if n > 0:
            paths = [c.get("path") for c in live.get("claims", [])
                     if c.get("lane") == l.get("lane") and c.get("host") == l.get("host") and not c.get("stale")]
            tail = (f" — {', '.join(paths[:3])}" + (", …" if len(paths) > 3 else "")) if paths else ""
            out.append(f"claims: {n}{tail}")
        if coord.get("lane") == l.get("lane") and coord.get("host") == l.get("host"):
            out.append("holds the swarm-master badge")
    ev = sorted((e for e in live.get("events", []) if str(e.get("lane", "")).lower() == arg),
                key=lambda e: str(e.get("t", "")), reverse=True)[:STATUS_EVENT_LIMIT]
    if ev:
        out += ["", "last actions:"]
        out += [f"{syd(e.get('t'))} {e.get('kind')} — {e.get('label')}" for e in ev]

elif cmd == "prs":
    src = live.get("prsSource") or {"kind": "unavailable"}
    if src.get("kind") == "unavailable":
        print("PRs: no snapshot yet (the host writes state/swarm/prs.json on each swarm tick).")
        sys.exit(0)
    prs = live.get("prs", [])
    opened = [p for p in prs if not p.get("mergedAt") and str(p.get("state", "")).upper() == "OPEN"]
    merged = [p for p in prs if p.get("mergedAt")]
    as_of = syd(src.get("asOf"))
    out.append("PRs" + (f" (as of {as_of}{', 🟧 stale' if src.get('stale') else ''})" if as_of else ""))
    out += ["", f"Open: {len(opened)}"]
    for p in opened[:PRS_OPEN_LIMIT]:
        tag = {"pass": "🟩", "fail": "🟥"}.get(p.get("checks"), "🟨")
        out.append(f"{tag} {p.get('repo')}#{p.get('number')} → {p.get('base')}: {p.get('title')}")
    if len(opened) > PRS_OPEN_LIMIT:
        out.append(f"… and {len(opened) - PRS_OPEN_LIMIT} more")
    out += ["", f"Merged today: {len(merged)}"]
    out += [f"🟩 {p.get('repo')}#{p.get('number')} → {p.get('base')} {syd(p.get('mergedAt'))}: {p.get('title')}" for p in merged]

elif cmd == "waiting":
    s = load("STREAMS") or {}
    streams = s.get("streams", []) if isinstance(s, dict) else []
    items = []
    for st in streams:
        for w in st.get("waitingOnOperator") or []:
            items.append(f"🟦 {st.get('title')}" + (f" ({st['repo']})" if st.get("repo") else "") + f": {w.get('question')}")
    for m in (live.get("mail") or {}).get("recent", []):
        subj = str(m.get("subject", ""))
        if not m.get("acked") and OPERATOR_RE.search(subj):
            clean = OPERATOR_RE.sub("", subj)
            items.append(f"🟦 mail from {m.get('from')}: {clean} ({str(m.get('id', ''))[:13]})")
    if not items:
        notes = []
        if not os.environ.get("STREAMS"):
            notes.append("workstreams unreadable")
        if not os.environ.get("LIVE"):
            notes.append("mail unreadable")
        print("🟩 Nothing is waiting on you." + (f" (🟧 {', '.join(notes)})" if notes else ""))
        sys.exit(0)
    out.append(f"Waiting on you: {len(items)}")
    out += items[:WAITING_LIMIT]
    if len(items) > WAITING_LIMIT:
        out.append(f"… and {len(items) - WAITING_LIMIT} more (dashboard → Work)")

print("\n".join(out))
PYEOF
