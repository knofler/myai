#!/usr/bin/env bash
# 17-master-mail-watch.sh — PreToolUse, WARN-ONLY: the configured swarm master
# must run its own mail watcher (operator rule 2026-10-22). Until a
# scripts/mail_watch.sh process descends from THIS session, every tool call
# gets a MANDATORY "arm the watcher now (run_in_background)" message injected
# as additional context. Never blocks: always exit 0.
#
# Cheap on the hot path: no config / not the master lane → exit before any
# process scan; a found watcher is cached for SWARM_WATCH_RECHECK seconds
# (default 60) per session pid. The arming call itself (a Bash command running
# mail_watch.sh) is not nagged. Runner fires and SWARM_MASTER_ENSURE=0 skip it.
#
# Never nags the DECIDER lane (config/swarm_roles.txt — the master,
# kept by its token-free hold-loop; myai-mail carries the mail), and nags nobody while a NON-SESSION holder
# (the mail container) validly holds the coordinator lease: then the
# router reads the coordinator inbox and no session needs a watcher for it.
set +e

[ "${MYAI_RUNNER_FIRE:-0}" = 1 ] && exit 0
[ "${SWARM_MASTER_ENSURE:-1}" = 0 ] && exit 0

INPUT="$(cat 2>/dev/null)"
HOST="$(hostname -s 2>/dev/null | tr '[:upper:]' '[:lower:]')"
SDIR="${SWARM_DIR:-$HOME/.myai/swarm}"
CONF="$SDIR/master.$HOST"
[ -s "$CONF" ] || exit 0

HERE="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/../.." 2>/dev/null && pwd)"
_FW_RES="${MYAI_LIB_DIR:-$HERE/scripts/lib}/framework_resolve.sh"
# shellcheck source=/dev/null
[ -f "$_FW_RES" ] && . "$_FW_RES"
LIB=""
if command -v fw_pkg_root >/dev/null 2>&1; then
  _FW_ROOT="$(fw_pkg_root 2>/dev/null || true)"
  [ -n "$_FW_ROOT" ] && [ -f "$_FW_ROOT/scripts/lib/swarm_master_config.sh" ] && LIB="$_FW_ROOT/scripts/lib"
elif [ -f "$HERE/scripts/lib/swarm_master_config.sh" ]; then
  LIB="$HERE/scripts/lib"
fi
[ -n "$LIB" ] || exit 0
# shellcheck source=/dev/null
. "$LIB/session_registry.sh" 2>/dev/null
# shellcheck source=/dev/null
. "$LIB/session_lanes.sh" 2>/dev/null
# shellcheck source=/dev/null
. "$LIB/swarm_master_config.sh" 2>/dev/null
# shellcheck source=/dev/null
. "$LIB/swarm_host_roles.sh" 2>/dev/null

# The doorway lane (MYAI_DOORWAY_LANE, scripts/lib/operator_names.sh) is a
# remote doorway and never runs a watcher (when it is the decider its hold-loop
# keeps the badge). Any OTHER master is a working lane and IS nagged. The
# router lane is never nagged.
# shellcheck source=/dev/null
. "$LIB/operator_names.sh" 2>/dev/null
command -v opn_doorway >/dev/null 2>&1 && [ "$(session_profile)" = "$(opn_doorway)" ] && exit 0
if command -v shr_lane_blocked >/dev/null 2>&1; then
  shr_lane_blocked "$(session_profile)" && exit 0
fi
[ "$(session_profile)" = "$(smc_master_lane)" ] || exit 0
smc_is_master_session || exit 0
PID="$(_lanes_self_pid)"
[ -n "$PID" ] || exit 0

CACHE="$SDIR/watcher-ok.$HOST.$PID"
NOW="$(date +%s)"
LAST="$(cat "$CACHE" 2>/dev/null)"
case "$LAST" in ''|*[!0-9]*) LAST=0 ;; esac
[ $((NOW - LAST)) -lt "${SWARM_WATCH_RECHECK:-60}" ] && exit 0

# The call that arms the watcher is not nagged.
case "$INPUT" in *mail_watch.sh*) exit 0 ;; esac

if lanes_has_watcher "$PID"; then
  printf '%s\n' "$NOW" > "$CACHE" 2>/dev/null
  exit 0
fi

# Last, and only on the nag path (one bounded gateway read): a valid lease held
# by the mail daemon means nobody needs a watcher for coordinator mail.
# Cached like a found watcher.
if [ -f "$LIB/keyed_lease.sh" ]; then
  # shellcheck source=/dev/null
  . "$LIB/keyed_lease.sh" 2>/dev/null
  _info="$(KL_TIMEOUT="${KL_TIMEOUT:-2}" kl_get "swarm-coordinator:$HOST" 2>/dev/null)"
  case "$_info" in
    present*)
      _holder="$(printf '%s' "$_info" | cut -f2)"; _stale="$(printf '%s' "$_info" | cut -f4)"
      if [ "$_stale" = false ] && shr_is_daemon_holder "$_holder"; then
        printf '%s\n' "$NOW" > "$CACHE" 2>/dev/null
        exit 0
      fi ;;
  esac
fi

WATCH="$(cd "$LIB/.." && pwd)/mail_watch.sh"
MSG="MANDATORY — you are this device's swarm master ($(smc_master_agent), lane $(smc_master_lane)) and NO mail watcher runs under this session, so you are deaf while idle. Arm it now: run \`bash $WATCH\` with run_in_background (timeout 2h), and re-arm it every time it exits. This message repeats on every tool call until the watcher is live (warn-only, never blocks)."
echo "⚠ $MSG" >&2
MSG="$MSG" /usr/bin/python3 -c 'import json, os; m = "⚠ " + os.environ["MSG"]; print(json.dumps({"systemMessage": m, "hookSpecificOutput": {"hookEventName": "PreToolUse", "additionalContext": m}}, ensure_ascii=False))' 2>/dev/null
exit 0
