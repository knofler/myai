#!/usr/bin/env bash
# session_checkin.sh — the MANDATORY boot check every agent session runs
# (operator directive 2026-11-02). Proves three things, one 🟩/🟧/🟥 line each:
#
#   GATEWAY  health answers and the DB is connected and not in read-only
#            failover (local writable failover, RUNBOOK 3b, is 🟧)
#   MAIL     a real round trip: mail_send kind=checkin to <host>/coordinator,
#            then mail_ack it — stored AND writable, or 🟥
#   BRAIN    brain_status answers; unpushed brain commits are 🟧
#
# WHY: on 2026-10-30 and again 2026-11-02 Atlas was unreachable for days (the
# office firewall blocks TCP 27017). Every lane kept working "normally" while
# mail, tasks and claims silently failed — nothing at session start said so.
#
# Any 🟥 prints a loud banner naming the RUNBOOK mode. Warn-only: always exit 0.
# Each gateway call is capped at CHECKIN_CALL_TIMEOUT seconds (default 1), four
# calls, so a dead gateway costs ≤ ~5 s.
#
# The checkin mail IS the record: the doorway's roll-call reads <host>/coordinator
# for kind=checkin (acked straight away, so no watcher ever wakes on one).
#
# Usage:
#   session_checkin.sh [run] [--agent claude|agy|gemini|codex|…]
#   session_checkin.sh list [--since MIN]    roll-call: latest checkin per session
#   session_checkin.sh rollcall [--wait SEC] ask every live session to check in now,
#                                            then print the roll-call
#
# Test seam: MYAI_LEASE_STUB (scripts/lib/keyed_lease.sh) replaces the gateway.
# bash 3.2-safe.
set -u
# shellcheck source=/dev/null
command -v myai_state_home >/dev/null 2>&1 \
  || { [ -f "$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)/lib/myai_home.sh" ] && . "$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)/lib/myai_home.sh"; } \
  || myai_state_home() { local h="${MYAI_HOME:-}"; { [ -n "$h" ] && [ -f "$h/scripts/lib/brain.sh" ] && [ -d "$h/runtime" ]; } && h=""; printf '%s\n' "${h:-$HOME/.myai}"; }

HERE="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
# shellcheck source=scripts/lib/gateway.sh
[ -f "$HERE/lib/gateway.sh" ] && . "$HERE/lib/gateway.sh" >/dev/null 2>&1
# shellcheck source=scripts/lib/keyed_lease.sh
. "$HERE/lib/keyed_lease.sh"
# shellcheck source=scripts/lib/session_registry.sh
. "$HERE/lib/session_registry.sh"
# shellcheck source=scripts/lib/repo_id.sh
[ -f "$HERE/lib/repo_id.sh" ] && . "$HERE/lib/repo_id.sh" 2>/dev/null

HOST="$(kl_host)"
STATE_DIR="$(myai_state_home)/state/checkin"
BRAIN_AHEAD_WARN="${CHECKIN_BRAIN_AHEAD_WARN:-5}"

if [ -n "${NO_COLOR:-}" ]; then B='' R='' RED=''
else B=$'\033[1m'; R=$'\033[0m'; RED=$'\033[1;37;41m'; fi

# _call <tool> <args-json> → kl_call with the per-call cap. One retry at a
# longer cap before failing: at SessionStart ~30 hooks run at once, and a cold
# first call (health_status, which also pings the DB) could miss the 1 s cap
# while the gateway was up — a false "GATEWAY unreachable" printed beside a
# passing mail round trip (2026-11-21).
_call() {
  KL_TIMEOUT="${CHECKIN_CALL_TIMEOUT:-1}" kl_call "$1" "$2" && return 0
  KL_TIMEOUT="${CHECKIN_RETRY_TIMEOUT:-3}" kl_call "$1" "$2"
}

# _repo → the canonical repo id (a lane worktree reports its repo, not its dir).
_repo() {
  local root
  root="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
  if command -v canonical_repo_id >/dev/null 2>&1; then
    canonical_repo_id "$root" | tr '[:upper:]' '[:lower:]'
  else
    basename "$root" | tr '[:upper:]' '[:lower:]'
  fi
}

# _own_address → host/<lane> for a lane session in the swarm repo, else host/<repo>.
_own_address() {
  local p repo
  p="$(session_profile)"; repo="$(_repo)"
  if [ "$p" != default ] && [ "$repo" = "$(session_master_repo)" ]; then
    printf '%s/%s' "$HOST" "$p"
  else
    printf '%s/%s' "$HOST" "$repo"
  fi
}

# _spid → the agent session's pid (claude/agy ancestor), not this shell's
# parent — an agent's Bash tool runs us a few shells deep. Falls back to $PPID.
_spid() { local p; p="$(_sr_session_pid)"; printf '%s' "${p:-$PPID}"; }

# _json_args k=v … → JSON object with string values (safe for any text).
_json_args() {
  /usr/bin/python3 -c '
import json, sys
print(json.dumps(dict(a.split("=", 1) for a in sys.argv[1:])))' "$@"
}

check_gateway() {
  local res conn fo
  res="$(_call health_status '{}')" || { echo "🟥 GATEWAY: unreachable on :${MCP_PORT:-3100} — RUNBOOK 2 (stale/stopped gateway) or 7 (MCP token)"; return; }
  conn="$(kl_json "$res" mongodb.connected)"
  fo="$(kl_json "$res" mongodb.failover.active)"
  if [ "$conn" != true ]; then
    echo "🟥 GATEWAY: up, but the DB is NOT connected — RUNBOOK 3 (Atlas unreachable: check nc -z portquiz.net 27017)"
  elif [ "$fo" = true ]; then
    echo "🟧 GATEWAY: up on LOCAL failover (Atlas unreachable) — reads may be stale; RUNBOOK 3/3b"
  else
    echo "🟩 GATEWAY: up, DB connected (primary)"
  fi
}

check_brain() {
  local res init ahead
  res="$(_call brain_status '{}')" || { echo "🟥 BRAIN: brain_status did not answer — RUNBOOK 2 (gateway) / brain health"; return; }
  init="$(kl_json "$res" initialized)"
  ahead="$(kl_json "$res" sync.ahead)"
  if [ "$init" != true ]; then
    echo "🟥 BRAIN: brain store not initialized on the gateway"
  elif [ "${ahead:-0}" -ge "$BRAIN_AHEAD_WARN" ] 2>/dev/null; then
    echo "🟧 BRAIN: answers ($(kl_json "$res" lastCommit | cut -c1-8)), but $ahead commit(s) not pushed — run scripts/boot_sync.sh --no-gateway"
  else
    echo "🟩 BRAIN: answers ($(kl_json "$res" lastCommit | cut -c1-8))"
  fi
}

# check_mail <agent> <gateway-line> <brain-line> → send + ack round trip.
check_mail() {
  local agent="$1" from to res id err ack
  from="$(_own_address)"; to="$HOST/coordinator"
  res="$(_call mail_send "$(_json_args "to=$to" "from=$from" "kind=checkin" \
    "subject=CHECKIN $agent $(session_profile) $(_repo) pid $(_spid)" \
    "body=$2
$3")")" || { echo "🟥 MAIL: gateway did not answer mail_send — RUNBOOK 2"; return; }
  id="$(kl_json "$res" message.messageId)"
  if [ -z "$id" ]; then
    err="$(kl_json "$res" error | cut -c1-90)"
    case "$err" in
      *READ-ONLY*) echo "🟥 MAIL: send refused, DB is READ-ONLY failover — RUNBOOK 3b (MYAI_DB_FAILOVER_WRITABLE)" ;;
      *) echo "🟥 MAIL: send failed (${err:-no messageId}) — RUNBOOK 3" ;;
    esac
    return
  fi
  ack="$(_call mail_ack "$(_json_args "id=$id" "ackedBy=$from")")" || ack=""
  if [ "$(kl_json "$ack" acked)" = true ]; then
    echo "🟩 MAIL: round trip ok ($from → $to, stored + acked)"
  else
    echo "🟥 MAIL: sent $id but the ack did not stick — mailbox not writable, RUNBOOK 3b"
  fi
}

cmd_run() {
  local agent="${CHECKIN_AGENT:-claude}" g m b f
  while [ $# -gt 0 ]; do
    case "$1" in --agent) agent="${2:-claude}"; shift 2 ;; *) shift ;; esac
  done
  g="$(check_gateway)"
  b="$(check_brain)"
  m="$(check_mail "$agent" "$g" "$b")"
  printf '%s\n%s\n%s\n' "$g" "$m" "$b"
  case "$g$m$b" in
    *🟥*)
      printf '%s\n' "${RED}  BOOT CHECK FAILED — this session cannot rely on the gateway, mail or brain.  ${R}"
      printf '%s\n' "  ${B}Fix:${R} the RUNBOOK mode named above (documentation/RUNBOOK.md). Tell the decider if you can't."
      ;;
  esac
  mkdir -p "$STATE_DIR" 2>/dev/null
  f="$STATE_DIR/$HOST-$(session_profile)-$(_repo)-$(_spid).last"
  { date '+%Y-%m-%dT%H:%M:%S%z'; printf '%s\n%s\n%s\n' "$g" "$m" "$b"; } > "$f" 2>/dev/null
  return 0
}

# cmd_list [--since MIN] → the roll-call: newest checkin per session.
cmd_list() {
  local since=120 res
  [ "${1:-}" = --since ] && since="${2:-120}"
  res="$(KL_TIMEOUT=5 kl_call mail_inbox "$(printf '{"to":"%s/coordinator","includeAcked":true,"limit":200}' "$HOST")")" \
    || { echo "rollcall: gateway unreachable"; return 1; }
  printf '%s' "$res" | SINCE="$since" /usr/bin/python3 -c '
import json, os, sys, datetime as dt
msgs = json.loads(sys.stdin.read() or "{}").get("messages", [])
cut = dt.datetime.now(dt.timezone.utc) - dt.timedelta(minutes=int(os.environ["SINCE"]))
seen = {}
for m in msgs:
    if m.get("kind") != "checkin":
        continue
    t = dt.datetime.fromisoformat(m["createdAt"].replace("Z", "+00:00"))
    if t < cut:
        continue
    key = m.get("subject", "")
    if key not in seen or t > seen[key][0]:
        seen[key] = (t, m)
if not seen:
    print("rollcall: no checkins in the last %s min" % os.environ["SINCE"])
for key, (t, m) in sorted(seen.items(), key=lambda kv: kv[1][0], reverse=True):
    age = int((dt.datetime.now(dt.timezone.utc) - t).total_seconds() // 60)
    print("%-60s %3d min ago" % (key[8:68], age))
    for line in (m.get("body") or "").splitlines():
        print("    " + line[:110])
'
}

# _rollcall_rows → "pid<TAB>tty<TAB>lane<TAB>cwd" per live agent session: the
# same process scan check_session.sh uses (session_lanes.sh lanes_candidates).
# The registry is NOT the source — it holds only sessions that registered a
# tmux pane, and its empty tmux column collapsed under IFS=tab (2026-11-02:
# "asked 0 live sessions" with 10 live). Test seam: CHECKIN_LANES_FILE.
_rollcall_rows() {
  if [ -n "${CHECKIN_LANES_FILE:-}" ]; then cat "$CHECKIN_LANES_FILE"; return; fi
  # shellcheck source=scripts/lib/session_lanes.sh
  ( . "$HERE/lib/session_lanes.sh" 2>/dev/null && lanes_candidates '*' ) \
    | awk -F'\t' 'BEGIN{OFS="\t"} {print $1, $2, $5, $4}'
}

# _repo_of <dir> → canonical repo id of a session's working dir.
_repo_of() {
  local root
  root="$(git -C "$1" rev-parse --show-toplevel 2>/dev/null || printf '%s' "$1")"
  if command -v canonical_repo_id >/dev/null 2>&1; then canonical_repo_id "$root"; else basename "$root"; fi \
    | tr '[:upper:]' '[:lower:]'
}

# cmd_rollcall [--wait SEC] → mail kind=rollcall to every live session on this
# Mac (one mail per address it watches), live-poke each one at its exact pid
# (idle sessions get "check mail <id>" typed; busy Claude sessions see it via
# their mail-live hook; agy gets the deferred ping), then show the roll-call.
cmd_rollcall() {
  local wait=60 row pid tty lane cwd repo addr res id n=0 sent=" " ping
  [ "${1:-}" = --wait ] && wait="${2:-60}"
  ping="${CHECKIN_PING_CMD:-$HERE/session_ping.sh}"
  while IFS= read -r row; do
    [ -n "$row" ] || continue
    pid="$(printf '%s' "$row" | cut -f1)"; tty="$(printf '%s' "$row" | cut -f2)"
    lane="$(printf '%s' "$row" | cut -f3)"; cwd="$(printf '%s' "$row" | cut -f4)"
    case "$pid" in ''|*[!0-9]*) continue ;; esac
    repo="$(_repo_of "$cwd")"
    if [ "$lane" != default ] && [ "$repo" = "$(session_master_repo)" ]; then addr="$HOST/$lane"; else addr="$HOST/$repo"; fi
    n=$((n + 1))
    echo "  ↳ $lane in $repo (pid $pid, ${tty#/dev/}) → $addr"
    case "$sent" in *" $addr "*) continue ;; esac
    res="$(_call mail_send "$(_json_args "to=$addr" "from=$HOST/coordinator" "kind=rollcall" \
      "subject=ROLL CALL — run: bash $HERE/session_checkin.sh run --agent $lane" \
      "body=Mandatory roll call. Run the command in the subject (it prints 3 status lines and records your checkin), then carry on.")")" || continue
    sent="$sent$addr "
    id="$(kl_json "$res" message.messageId)"
    [ -n "$id" ] || continue
    if [ "$lane" = agy ]; then
      ( "$ping" --deferred "$lane" "$id" >/dev/null 2>&1 & )
    else
      SP_TARGET_PID="$pid" SP_TARGET_REPO="$repo" "$ping" "$lane" "$id" >/dev/null 2>&1 || true
    fi
  done <<ROWS
$(_rollcall_rows)
ROWS
  echo "rollcall: asked $n live session(s); waiting ${wait}s for checkins…"
  sleep "$wait"
  cmd_list --since 10
}

case "${1:-run}" in
  run) shift 2>/dev/null; cmd_run "$@" ;;
  --agent) cmd_run "$@" ;;
  list) shift; cmd_list "$@" ;;
  rollcall) shift; cmd_rollcall "$@" ;;
  -h|--help) sed -n '2,30p' "$0" ;;
  *) echo "usage: session_checkin.sh [run|list|rollcall] [--agent A] [--since MIN] [--wait SEC]" >&2; exit 2 ;;
esac
exit 0
