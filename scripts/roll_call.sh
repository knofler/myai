#!/usr/bin/env bash
# roll_call.sh — mandatory boot roll call of ALL live agent sessions on this
# host (operator directive 2026-11-25).
#
#   1. Discovers every live interactive session on this Mac via
#      scripts/lib/session_lanes.sh (`lanes_candidates '*'`, same process scan
#      as check_session.sh: Claude profiles + cwd/repo, plus agy). Excludes
#      this caller's own session (`lanes_is_self`, never types into itself).
#   2. Addresses each session individually with `--pid` (handles the doorway pair
#      — two sessions in one repo) via scripts/nudge.sh: durable mail always,
#      typed live only when idle; BUSY sessions get mail only.
#   3. Waits up to ROLL_CALL_WAIT seconds (default 120, `--wait N`) for
#      kind=result replies on `<host>/<master>` (matching replyTo or subject
#      "roll call"), acking each matched reply.
#   4. Prints one block per agent and writes `state/boot/ROLL_CALL.<host>.md`.
#
# Script-first: zero model calls inside this script.
#
# Usage:
#   roll_call.sh [--root DIR] [--host H] [--wait SEC] [--out FILE]
#
# Exit codes:
#   0  all live sessions replied (or zero other sessions live)
#   1  one or more idle/non-busy sessions did not reply (dead?)
#   2  every non-replying session was BUSY (mailed, no reply yet)
#   3  gateway unreachable when polling replies
#
# Test seams: ROLL_CALL_CANDIDATES_FILE, ROLL_CALL_NUDGE_CMD, ROLL_CALL_HOST,
#   ROLL_CALL_MASTER_LANE, ROLL_CALL_WAIT, ROLL_CALL_POLL, ROLL_CALL_SELF_PID,
#   MYAI_LEASE_STUB, SWARM_ROLES_FILE, ROLL_CALL_LIB_ONLY=1.
# bash 3.2-safe; runs under `set -euo pipefail`.
set -euo pipefail

RC_HERE="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
RC_PY="${MYAI_PY:-/usr/bin/python3}"
[ -x "$RC_PY" ] || RC_PY="$(command -v python3 2>/dev/null || echo /usr/bin/python3)"

# shellcheck source=/dev/null
. "$RC_HERE/lib/session_registry.sh"
# shellcheck source=/dev/null
. "$RC_HERE/lib/session_lanes.sh"
# shellcheck source=/dev/null
if [ -f "$RC_HERE/lib/gateway.sh" ]; then . "$RC_HERE/lib/gateway.sh" >/dev/null 2>&1 || true; fi
# shellcheck source=/dev/null
. "$RC_HERE/lib/keyed_lease.sh"
# shellcheck source=/dev/null
if [ -f "$RC_HERE/lib/swarm_host_roles.sh" ]; then . "$RC_HERE/lib/swarm_host_roles.sh" 2>/dev/null || true; fi

_rc_lc() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }

_rc_cap() {
  local s="$1" first rest
  first="$(printf '%s' "$s" | cut -c1 | tr '[:lower:]' '[:upper:]')"
  rest="$(printf '%s' "$s" | cut -c2-)"
  printf '%s%s' "$first" "$rest"
}

_rc_host_raw() {
  if [ -n "${ROLL_CALL_HOST:-}" ]; then printf '%s' "$ROLL_CALL_HOST"; return 0; fi
  if [ -n "${BOOT_HOST_OVERRIDE:-}" ]; then printf '%s' "$BOOT_HOST_OVERRIDE"; return 0; fi
  hostname -s 2>/dev/null || echo unknown
}

_rc_master_lane() {
  local h="${1:-$(_rc_host_raw)}"
  if [ -n "${ROLL_CALL_MASTER_LANE:-}" ]; then _rc_lc "$ROLL_CALL_MASTER_LANE"; return 0; fi
  local m=""
  if command -v shr_master >/dev/null 2>&1; then
    m="$(SHR_HOST="$h" shr_master 2>/dev/null || true)"
  fi
  _rc_lc "${m:-personal}"
}

_rc_from_label() {
  local lane="$1"
  if [ "$lane" = agy ]; then
    printf 'agy [Swarm Master]'
  else
    printf 'Claude-%s [Swarm Master]' "$(_rc_cap "$lane")"
  fi
}

_rc_repo_display() {
  local repo="$1" master_repo
  master_repo="$(_lanes_master_repo)"
  if [ "$repo" = "$master_repo" ] || [ "$repo" = "ai" ]; then
    printf 'AI'
  else
    printf '%s' "$repo"
  fi
}

_rc_agent_label() {
  local prof="$1"
  if [ "$prof" = agy ]; then
    printf 'agy'
  else
    printf 'Claude-%s' "$(_rc_cap "$prof")"
  fi
}

_rc_session_addr() {
  local host_lc="$1" prof="$2" repo="$3" master_repo
  master_repo="$(_lanes_master_repo)"
  case "$prof" in
    ''|default|qwen) printf '%s/%s' "$host_lc" "$repo" ;;
    *)
      if [ "$repo" = "$master_repo" ] || [ -z "$repo" ]; then
        printf '%s/%s' "$host_lc" "$prof"
      else
        printf '%s/%s' "$host_lc" "$repo"
      fi ;;
  esac
}

_rc_candidates() {
  if [ -n "${ROLL_CALL_CANDIDATES_FILE:-}" ] && [ -f "$ROLL_CALL_CANDIDATES_FILE" ]; then
    cat "$ROLL_CALL_CANDIDATES_FILE"
    return 0
  fi
  lanes_candidates '*' || true
}

_rc_sleep() {
  if [ -n "${ROLL_CALL_SLEEP_CMD:-}" ]; then
    "$ROLL_CALL_SLEEP_CMD" "$1"
  else
    sleep "$1"
  fi
}

_rc_now_epoch() {
  date +%s
}

_rc_now_iso() {
  date -u +%Y-%m-%dT%H:%M:%SZ
}

rc_main() {
  local root="" host_raw="" wait_sec="${ROLL_CALL_WAIT:-120}" poll_sec="${ROLL_CALL_POLL:-5}" out_file=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --root) root="${2:?--root needs a value}"; shift 2 ;;
      --host) host_raw="${2:?--host needs a value}"; shift 2 ;;
      --wait) wait_sec="${2:?--wait needs a value}"; shift 2 ;;
      --out)  out_file="${2:?--out needs a value}"; shift 2 ;;
      -h|--help) sed -n '2,28p' "$0"; return 0 ;;
      *) echo "roll_call: unknown argument: $1" >&2; return 2 ;;
    esac
  done
  [ -n "$root" ] || root="$(cd "$RC_HERE/.." && pwd)"
  [ -n "$host_raw" ] || host_raw="$(_rc_host_raw)"
  local host_lc master_lane master_addr from_label prompt nudge_cmd self_pid
  host_lc="$(_rc_lc "$host_raw")"
  master_lane="$(_rc_master_lane "$host_raw")"
  master_addr="$host_lc/$master_lane"
  from_label="$(_rc_from_label "$master_lane")"
  prompt="ROLL CALL from the swarm master. Reply by mail_send to=${master_addr} kind=result subject=\"roll call\" with at most 2 lines: (1) what you are working on or idle (2) any problem."
  nudge_cmd="${ROLL_CALL_NUDGE_CMD:-$RC_HERE/nudge.sh}"
  [ -n "$out_file" ] || out_file="$root/state/boot/ROLL_CALL.$host_raw.md"

  if [ -n "${ROLL_CALL_SELF_PID:-}" ]; then
    self_pid="$ROLL_CALL_SELF_PID"
  else
    self_pid="$(_lanes_self_pid || true)"
  fi

  local tmp targets_tsv replies_json inbox_json start_iso start_ts deadline now_ts
  tmp="$(mktemp -d -t rollcall.XXXXXX)"
  # shellcheck disable=SC2064
  trap "rm -rf '$tmp'" RETURN
  targets_tsv="$tmp/targets.tsv"
  replies_json="$tmp/replies.json"
  : > "$targets_tsv"

  start_iso="$(_rc_now_iso)"
  local rows row pid target nout nrc mid busy_flag addr repo_disp agent_lbl
  rows="$(_rc_candidates)"
  if [ -n "$rows" ]; then
    while IFS= read -r row; do
      [ -n "$row" ] || continue
      LANE_PID="" LANE_NAME="" LANE_PROFILE="" LANE_REPO=""
      lanes_load "$row" || continue
      pid="$LANE_PID"
      case "$pid" in ''|*[!0-9]*) continue ;; esac
      # Never type into or roll-call the session running this script.
      if [ -n "$self_pid" ] && [ "$pid" = "$self_pid" ]; then
        continue
      fi
      local master_repo
      master_repo="$(_lanes_master_repo)"
      if [ -n "$LANE_PROFILE" ] && [ "$LANE_PROFILE" != default ] && [ "$LANE_PROFILE" != qwen ] \
         && { [ "$LANE_REPO" = "$master_repo" ] || [ -z "$LANE_REPO" ]; }; then
        target="$LANE_PROFILE"
      else
        target="${LANE_REPO:-$LANE_NAME}"
      fi
      addr="$(_rc_session_addr "$host_lc" "${LANE_PROFILE:-$LANE_NAME}" "$LANE_REPO")"
      repo_disp="$(_rc_repo_display "$LANE_REPO")"
      agent_lbl="$(_rc_agent_label "${LANE_PROFILE:-$LANE_NAME}")"

      nrc=0
      nout="$(LANES_SELF_PID="${self_pid:-}" "$nudge_cmd" "$target" --pid "$pid" "$prompt" 2>&1)" || nrc=$?
      mid="$(printf '%s' "$nout" | grep -oE 'mail-[0-9a-f-]+' | head -1 || true)"
      busy_flag=0
      case "$nout" in
        *"is BUSY"*|*"not live-reachable"*) busy_flag=1 ;;
      esac
      printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' \
        "$pid" "$addr" "$repo_disp" "$agent_lbl" "$mid" "$busy_flag" "$nrc" >> "$targets_tsv"
    done <<EOF
$rows
EOF
  fi

  local total
  total="$(wc -l < "$targets_tsv" | tr -d '[:space:]')"
  printf '{}' > "$replies_json"

  local gw_err=0
  if [ "$total" -gt 0 ]; then
    start_ts="$(_rc_now_epoch)"
    deadline=$((start_ts + wait_sec))
    while :; do
      inbox_json=""
      if inbox_json="$(KL_TIMEOUT="${ROLL_CALL_CALL_TIMEOUT:-5}" kl_call mail_inbox \
          "$(printf '{"to":["%s","%s/coordinator"],"includeAcked":false,"limit":200}' "$master_addr" "$host_lc")" 2>/dev/null)"; then
        gw_err=0
        local ack_ids
        ack_ids="$(RC_INBOX="$inbox_json" "$RC_PY" - "$targets_tsv" "$replies_json" "$start_iso" <<'PY'
import json, os, sys

targets_path, replies_path, start_iso = sys.argv[1:4]
try:
    inbox = json.loads(os.environ.get("RC_INBOX") or "{}")
except Exception:
    inbox = {}
msgs = inbox.get("messages") or []
try:
    matched = json.load(open(replies_path))
except Exception:
    matched = {}

targets = []
for line in open(targets_path):
    parts = line.rstrip("\n").split("\t")
    if len(parts) < 7:
        continue
    targets.append({
        "pid": parts[0], "addr": parts[1].lower(), "repo": parts[2],
        "label": parts[3], "mid": parts[4], "busy": parts[5] == "1",
    })

to_ack = []
used_mids = {v.get("messageId") for v in matched.values() if isinstance(v, dict)}

# Pass 1: exact replyTo match against the nudge mail id.
for m in msgs:
    mid = m.get("messageId") or ""
    if not mid or mid in used_mids:
        continue
    rto = m.get("replyTo") or ""
    if not rto:
        continue
    for t in targets:
        if t["pid"] in matched:
            continue
        if t["mid"] and rto == t["mid"]:
            matched[t["pid"]] = {
                "messageId": mid,
                "from": m.get("from") or "",
                "body": (m.get("body") or m.get("subject") or "").strip(),
            }
            used_mids.add(mid)
            to_ack.append(mid)
            break

# Pass 2: subject contains "roll call" (case-insensitive), from matches target addr, createdAt >= start_iso.
for m in msgs:
    mid = m.get("messageId") or ""
    if not mid or mid in used_mids:
        continue
    subj = (m.get("subject") or "").lower()
    if "roll call" not in subj:
        continue
    created = m.get("createdAt") or ""
    if created and created < start_iso:
        continue
    mfrom = (m.get("from") or "").lower()
    for t in targets:
        if t["pid"] in matched:
            continue
        if mfrom == t["addr"]:
            matched[t["pid"]] = {
                "messageId": mid,
                "from": m.get("from") or "",
                "body": (m.get("body") or m.get("subject") or "").strip(),
            }
            used_mids.add(mid)
            to_ack.append(mid)
            break

with open(replies_path, "w") as f:
    json.dump(matched, f)
for mid in to_ack:
    print(mid)
PY
)"
        if [ -n "$ack_ids" ]; then
          local aid
          while IFS= read -r aid; do
            [ -n "$aid" ] || continue
            KL_TIMEOUT="${ROLL_CALL_CALL_TIMEOUT:-5}" kl_call mail_ack \
              "$(printf '{"id":"%s","ackedBy":"%s"}' "$aid" "$master_addr")" >/dev/null 2>&1 || true
          done <<EOF
$ack_ids
EOF
        fi
        local got
        got="$("$RC_PY" - "$replies_json" <<'PY'
import json, sys
print(len(json.load(open(sys.argv[1]))))
PY
)"
        [ "$got" -ge "$total" ] && break
      else
        gw_err=1
      fi
      now_ts="$(_rc_now_epoch)"
      [ "$now_ts" -ge "$deadline" ] && break
      local rem
      rem=$((deadline - now_ts))
      if [ "$rem" -lt "$poll_sec" ]; then
        _rc_sleep "$rem"
      else
        _rc_sleep "$poll_sec"
      fi
    done
  fi

  # Render blocks + write state/boot/ROLL_CALL.<host>.md
  mkdir -p "$(dirname "$out_file")" 2>/dev/null || true
  local render_rc=0
  "$RC_PY" - "$targets_tsv" "$replies_json" "$from_label" "$host_raw" "$start_iso" "$out_file" "$gw_err" <<'PY' || render_rc=$?
import json, sys

targets_path, replies_path, from_label, host, ts, out_file, gw_err_s = sys.argv[1:8]
gw_err = gw_err_s == "1"
targets = []
for line in open(targets_path):
    parts = line.rstrip("\n").split("\t")
    if len(parts) < 7:
        continue
    targets.append({
        "pid": parts[0], "addr": parts[1], "repo": parts[2],
        "label": parts[3], "mid": parts[4], "busy": parts[5] == "1",
        "nrc": parts[6],
    })
try:
    replies = json.load(open(replies_path))
except Exception:
    replies = {}

# Detect duplicate (repo, label) pairs (e.g. the doorway pair) so each block is distinct.
counts = {}
for t in targets:
    k = (t["repo"], t["label"])
    counts[k] = counts.get(k, 0) + 1

replied = busy_miss = dead_miss = 0
blocks = []
for t in targets:
    k = (t["repo"], t["label"])
    to_str = f'{t["repo"]} [{t["label"]}]'
    if counts[k] > 1:
        to_str += f' (pid {t["pid"]})'
    rep = replies.get(t["pid"])
    if rep:
        replied += 1
        lines = [ln.strip() for ln in (rep.get("body") or "").splitlines() if ln.strip()][:2]
        if not lines:
            resp = "(empty reply)"
        elif len(lines) == 1:
            resp = lines[0]
        else:
            resp = lines[0] + "\n  " + lines[1]
    elif t["busy"]:
        busy_miss += 1
        resp = "🟨 no reply yet (busy, mailed)"
    else:
        dead_miss += 1
        resp = "🟥 no reply (dead?)"
    blocks.append(
        f"From: {from_label}\n"
        f"To: {to_str}\n"
        f"Message: Roll call\n"
        f"Response: {resp}"
    )

total = len(targets)
summary = f"{replied}/{total} replied, {busy_miss} busy, {dead_miss} no reply"
if total == 0:
    summary = "0 other live sessions on " + host
elif gw_err and replied == 0:
    summary += " (gateway unreachable)"

stdout_text = "\n\n".join(blocks)
if stdout_text:
    print(stdout_text)
else:
    print(f"Roll call ({host}): {summary}")

md_lines = [
    f"# ROLL CALL — {host}",
    "",
    f"- **Host:** {host}",
    f"- **Time (UTC):** {ts}",
    f"- **Master:** {from_label}",
    f"- **Summary:** {summary}",
    "",
]
if blocks:
    for b in blocks:
        md_lines.append("```text")
        md_lines.append(b)
        md_lines.append("```")
        md_lines.append("")
else:
    md_lines.append(f"_No other live agent sessions found on {host}._")
    md_lines.append("")

with open(out_file, "w", encoding="utf-8") as f:
    f.write("\n".join(md_lines))

if gw_err and replied == 0 and total > 0:
    sys.exit(3)
if dead_miss > 0:
    sys.exit(1)
if busy_miss > 0:
    sys.exit(2)
sys.exit(0)
PY
  return "$render_rc"
}

[ -n "${ROLL_CALL_LIB_ONLY:-}" ] || rc_main "$@"
