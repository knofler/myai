#!/usr/bin/env bash
# 42-master-boot-sync.sh — SessionStart banner for the swarm master lane:
# enforces the mandatory boot run order (operator directive 2026-11-25):
#   1. sync with the other Mac's master first (scripts/master_home_sync.sh)
#   2. roll call every live agent on this host (scripts/roll_call.sh)
#   3. report to the operator
#
# Modeled on hooks/session/37-arm-mail-watch.sh.
# Silent, best-effort, always exit 0:
#   • suppressed in runner workspaces (ci-workspaces / .worktrees / MYAI_RUNNER_FIRE=1)
#   • suppressed in every lane except this host's configured master (config/swarm_roles.txt)
#   • suppressed when this host has no paired Mac in config/swarm_hosts.txt
set +e

[ "${MYAI_RUNNER_FIRE:-0}" = 1 ] && exit 0

ROOT="$(git rev-parse --show-toplevel 2>/dev/null)"
[ -z "$ROOT" ] && ROOT="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/../.." 2>/dev/null && pwd)"
[ -z "$ROOT" ] && exit 0

WS_ROOT="${CI_WORKSPACES:-$HOME/ci-workspaces}"
case "$ROOT" in
  "$WS_ROOT"/*) exit 0 ;;
  *"/.worktrees/"*) exit 0 ;;
esac

# Detect current lane profile (same inline rule as 37-arm-mail-watch.sh).
_mb_prof="${MYAI_SESSION_PROFILE:-}"
if [ -z "$_mb_prof" ]; then
  case "${CLAUDE_CONFIG_DIR:-}" in */.claude-*) _mb_prof="${CLAUDE_CONFIG_DIR##*/.claude-}" ;; esac
fi
_mb_prof="$(printf '%s' "$_mb_prof" | tr '[:upper:]' '[:lower:]')"
[ -n "$_mb_prof" ] || exit 0

# Resolve helper libs (installed myai package first via framework_resolve, else local repo).
_SCRIPT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/../.." 2>/dev/null && pwd)"
_FW_RES="${MYAI_LIB_DIR:-$_SCRIPT_ROOT/scripts/lib}/framework_resolve.sh"
# shellcheck source=/dev/null
[ -f "$_FW_RES" ] && . "$_FW_RES"

_lib_path() {
  local p=""
  if command -v fw_lib >/dev/null 2>&1; then
    p="$(fw_lib "$1" 2>/dev/null || true)"
  fi
  [ -n "$p" ] && [ -f "$p" ] && { printf '%s' "$p"; return 0; }
  [ -f "$_SCRIPT_ROOT/scripts/lib/$1" ] && printf '%s' "$_SCRIPT_ROOT/scripts/lib/$1"
}

_script_path() {
  local p=""
  if command -v fw_script >/dev/null 2>&1; then
    p="$(fw_script "$1" 2>/dev/null || true)"
  fi
  [ -n "$p" ] && [ -f "$p" ] && { printf '%s' "$p"; return 0; }
  [ -f "$_SCRIPT_ROOT/scripts/$1" ] && printf '%s' "$_SCRIPT_ROOT/scripts/$1"
}

_shr_lib="$(_lib_path swarm_host_roles.sh)"
# shellcheck source=/dev/null
[ -n "$_shr_lib" ] && [ -f "$_shr_lib" ] && . "$_shr_lib" 2>/dev/null
_sh_lib="$(_lib_path swarm_hosts.sh)"
# shellcheck source=/dev/null
[ -n "$_sh_lib" ] && [ -f "$_sh_lib" ] && . "$_sh_lib" 2>/dev/null

_mb_host="${MASTER_SYNC_HOST:-${BOOT_HOST_OVERRIDE:-$(hostname -s 2>/dev/null || true)}}"
_mb_master=""
if command -v shr_master >/dev/null 2>&1; then
  _mb_master="$(SHR_HOST="$_mb_host" shr_master 2>/dev/null | tr '[:upper:]' '[:lower:]')"
fi
[ -n "$_mb_master" ] || _mb_master="personal"

# Master lane only; silent no-op in every other lane.
[ "$_mb_prof" = "$_mb_master" ] || exit 0

_mb_other=""
if command -v swarm_hosts_other >/dev/null 2>&1; then
  _mb_other="$(swarm_hosts_other "$_mb_host" 2>/dev/null || true)"
fi
[ -n "$_mb_other" ] || exit 0

SYNC_SH="$(_script_path master_home_sync.sh)"
ROLL_SH="$(_script_path roll_call.sh)"
[ -n "$SYNC_SH" ] || SYNC_SH="scripts/master_home_sync.sh"
[ -n "$ROLL_SH" ] || ROLL_SH="scripts/roll_call.sh"

if [ -n "${NO_COLOR:-}" ]; then B='' R='' Y=''
else B=$'\033[1m'; R=$'\033[0m'; Y=$'\033[1;33m'; fi

printf '%s\n' "${Y}╔══════════════════════════════════════════════════════════════╗${R}"
printf '%s\n' "${Y}║${R} ${B}🔁 BOOT SYNC WITH ${_mb_other} (MANDATORY)${R}"
printf '%s\n' "${Y}╚══════════════════════════════════════════════════════════════╝${R}"
printf '   Master boot order — sync first, then roll call, then report:\n'
printf '     1. %sbash %s%s\n' "$B" "$SYNC_SH" "$R"
printf '     2. %sbash %s%s\n' "$B" "$ROLL_SH" "$R"
printf '     3. Report overnight + home sync + peer check + roll call to the operator.\n'

exit 0
