#!/usr/bin/env bash
# 38-swarm-master-ensure.sh — SessionStart: the configured swarm master TAKES
# the coordinator lease itself (operator rule 2026-10-22: every device always
# has exactly one swarm master). Mechanical, not a banner: 37-arm-mail-watch
# only TOLD agents what to do and they skipped it, so on 2026-10-22 one Mac's
# master never held the lease and was deaf to the home Mac's mail.
#
#   • no master configured on this device → one RED line (fix: myai swarm
#     master set), printed only in sessions of the swarm repo.
#   • this session IS the configured master (lane = session_profile, repo =
#     the config's repo; scripts/lib/swarm_master_config.sh) and does not hold
#     swarm-coordinator:<host> yet → `swarm_master.sh take --force`, which
#     writes the lease + the active marker and mails the other lanes.
#     It then tells EVERY other live session on this Mac (all repos) who the
#     master is and where to report (sm_announce) — once per session pid and
#     epoch, so a compaction/resume SessionStart never re-mails (2026-10-26).
#   • any other session, while a valid lease exists → one line naming the
#     master and its address, so a session started after the announcement
#     still knows where to report; no lease → silent.
#   • THE RULE (operator 2026-11-21; decider = personal since 2026-11-23,
#     mail-af082e12): the decider (config/swarm_roles.txt) holds swarm-coordinator.
#     A decider session takes it — from the router (a daemon holder must never
#     have it), from a failover tech session, or from nobody — and starts the
#     token-free `swarm_master.sh hold-loop <pid>` (detached, zero model calls)
#     that keeps it while the decider idles. The doorway lane arms NO mail
#     watcher: myai-mail carries the mail on its own mail-router:<host> lease.
#     It never takes it from ANOTHER live decider session (no flapping). Tests: SWARM_HOLD_LOOP=0.
#
# Skipped in runner fires and per-task workspaces (ci-workspaces, git and lane
# worktrees — workers, never the master). Best-effort, always exit 0; the
# gateway calls are bounded (KL_TIMEOUT).
set +e

[ "${MYAI_RUNNER_FIRE:-0}" = 1 ] && exit 0
[ "${SWARM_MASTER_ENSURE:-1}" = 0 ] && exit 0

ROOT="$(git rev-parse --show-toplevel 2>/dev/null)"
[ -z "$ROOT" ] && ROOT="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/../.." 2>/dev/null && pwd)"
[ -z "$ROOT" ] && exit 0
WS_ROOT="${CI_WORKSPACES:-$HOME/ci-workspaces}"
case "$ROOT" in
  "$WS_ROOT"/*|*"/.worktrees/"*|"${LANE_WT_ROOT:-$HOME/.myai/worktrees}"/*) exit 0 ;;
esac

_FW_RES="${MYAI_LIB_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/../.." 2>/dev/null && pwd)/scripts/lib}/framework_resolve.sh"
# shellcheck source=/dev/null
[ -f "$_FW_RES" ] && . "$_FW_RES"
SM=""
if command -v fw_script >/dev/null 2>&1; then
  SM="$(fw_script swarm_master.sh 2>/dev/null || true)"
fi
[ -n "$SM" ] || exit 0

export KL_TIMEOUT="${KL_TIMEOUT:-4}"
# shellcheck source=/dev/null
SWARM_MASTER_LIB_ONLY=1 . "$SM" 2>/dev/null || exit 0

if [ -n "${NO_COLOR:-}" ]; then B='' R='' RED='' G=''
else B=$'\033[1m'; R=$'\033[0m'; RED=$'\033[1;31m'; G=$'\033[1;32m'; fi

if ! smc_exists; then
  if [ "$(_lanes_repo_of "$ROOT" 2>/dev/null)" = "$(session_master_repo)" ]; then
    printf '%s\n' "${RED}SWARM MASTER: none configured on $(smc_host)${R} — every device needs exactly one. Fix: ${B}myai swarm master set${R} (or bash $(dirname "$SM")/swarm_master_set.sh)"
  fi
  exit 0
fi

# _announce_once <epoch> — sm_announce unless this session already did for it.
_announce_once() {
  local stamp
  stamp="$SWARM_DIR/announced.$(sm_host).$(sm_pid).$1"
  [ -f "$stamp" ] && return 0
  sm_announce "$1"
  mkdir -p "$SWARM_DIR" 2>/dev/null; : > "$stamp" 2>/dev/null
  return 0
}

# Every display names the decider as master and the router as comms (shr_master_display).
_master_line() {
  local _h _l _to
  _h="${L_HOLDER%%/*}"; _l="$(printf '%s' "$L_HOLDER" | cut -d/ -f2)"
  _to="$_h/$_l (alias $_h/coordinator)"
  if shr_is_daemon_holder "$L_HOLDER"; then _to="$_h/coordinator"; fi
  printf '%s\n' "${G}SWARM MASTER${R} ($_h) — ${B}$(shr_master_display "$L_HOLDER")${R} — send reports, blockers and merge-go to $_to, never to another worker; heavy work goes to $_h/$(shr_heavy_lane)"
}

# _start_hold_loop — the decider's token-free badge keeper, detached, one per pid.
_start_hold_loop() {
  [ "${SWARM_HOLD_LOOP:-1}" = 0 ] && return 0
  nohup bash "$SM" hold-loop "$(sm_pid)" >/dev/null 2>&1 &
  return 0
}

IS_DEC=0
[ "$(sm_lane)" = "$(shr_decider_lane)" ] && IS_DEC=1

# The router (a daemon lane) never takes the badge.
if shr_lane_blocked "$(sm_lane)"; then exit 0; fi

if [ "$IS_DEC" = 0 ] && ! smc_is_master_session "$(sm_lane)" "$(_lanes_repo_of "$ROOT" 2>/dev/null)"; then
  if sm_read_lease && [ "$L_PRESENT" = yes ] && [ "$L_STALE" = false ] && [ -n "$L_HOLDER" ]; then
    _master_line
  fi
  exit 0
fi
[ -n "$(sm_pid)" ] || exit 0

if sm_read_lease && [ "$L_PRESENT" = yes ] && [ "$L_STALE" = false ] && [ "$L_HOLDER" = "$(sm_holder)" ]; then
  printf '%s\n' "${G}SWARM MASTER${R}: this session ($(sm_holder)) already holds $(sm_key)"
  _announce_once "${L_EPOCH:-1}"
  [ "$IS_DEC" = 1 ] && _start_hold_loop
  exit 0
fi

# A valid NON-SESSION holder (the router) breaks the rule — it is taken over
# below (its "pid" is a container id, so the live-session test never spares it).

# A second master-lane session (a phone doorway, a background spare, a new tab)
# must not steal the lease from a master session that is still alive on this
# Mac: that force-take bumped the epoch 1→2→3 inside 13 minutes on 2026-10-29
# and re-mailed every repo each time. Only a dead (or non-session) holder, or a
# stale lease, is taken over.
# The decider outranks a live failover holder: it only spares another decider session.
if [ "$L_PRESENT" = yes ] && [ "$L_STALE" = false ] && [ -n "$L_HOLDER" ] \
   && ! shr_is_daemon_holder "$L_HOLDER" \
   && { [ "$IS_DEC" = 0 ] || [ "$(kl_holder_lane "$L_HOLDER")" = "$(sm_lane)" ]; } \
   && [ "${L_HOLDER%%/*}" = "$(sm_host)" ] && sm_session_alive "${L_HOLDER##*/}"; then
  printf '%s\n' "${G}SWARM MASTER${R}: $L_HOLDER (a live session on this Mac) already holds $(sm_key) (epoch ${L_EPOCH:-?}) — not taking it over. 'swarm master take --force' is the manual handback."
  exit 0
fi

OUT="$(sm_take --force 2>&1)"; RC=$?
if [ "$RC" = 0 ]; then
  # sm_take already announced; stamp it so a later SessionStart doesn't repeat.
  mkdir -p "$SWARM_DIR" 2>/dev/null; : > "$SWARM_DIR/announced.$(sm_host).$(sm_pid).$(sm_state_get epoch)" 2>/dev/null
  printf '%s\n' "${G}SWARM MASTER${R}: you are this device's configured master — took $(sm_key) yourself"
  printf '%s\n' "$OUT" | sed 's/^/  /'
  if [ "$IS_DEC" = 1 ]; then
    _start_hold_loop
    if command -v opn_doorway >/dev/null 2>&1 && [ "$(sm_lane)" = "$(opn_doorway)" ]; then
      printf '  %s\n' "A token-free hold-loop keeps the badge while you idle; myai-mail carries the mail — arm no mail watcher."
    else
      printf '  %s\n' "A token-free hold-loop keeps the badge while you idle. You may arm the mail watcher (batched wakes): bash $(dirname "$SM")/mail_watch.sh (run_in_background)."
    fi
  else
    printf '  %s\n' "Arm the mail watcher now: bash $(dirname "$SM")/mail_watch.sh (run_in_background) — the PreToolUse hook repeats this until it runs."
  fi
else
  printf '%s\n' "${RED}SWARM MASTER: could not take $(sm_key)${R} (rc $RC):"
  printf '%s\n' "$OUT" | sed 's/^/  /'
fi
exit 0
