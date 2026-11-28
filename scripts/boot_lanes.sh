#!/usr/bin/env bash
# boot_lanes.sh — the swarm master starts every AI-repo lane on its own Mac and
# PROVES each one is live (operator rule 2026-11-06; morning_boot.sh phase 9d).
#
# Every session lives in a VISIBLE iTerm tab, never tmux (operator 2026-10-03).
# For each lane in config/boot_lanes.txt (minus the master's own lane, opened by
# phase 9, and agy, opened by phase 9b):
#   • already live in this repo        → LIVE    (never touched, never typed into)
#   • no ~/.claude-<lane> on this Mac  → FAIL    (with the fix)
#   • otherwise a new iTerm tab runs `cd <repo> && claude-<lane>` (the labelled
#     wrapper from ~/.zshrc), then the process table is polled until the lane
#     shows up                         → STARTED, or FAIL after BOOT_LANE_WAIT s
# "Live" is decided ONLY by check_session.sh finding the lane's process in this
# repo — never by the tab opener's exit code (rule 4 of morning_boot.sh).
#
# Usage: boot_lanes.sh [--root DIR] [--dry-run]
# Output: one line per lane — "LIVE|STARTED|FAIL <lane> — <detail>".
# Exit:   0 every lane live · 1 at least one FAIL · 2 usage.
#
# Env: BOOT_LANES="tech personal" (overrides the config) · BOOT_LANES_FILE (tests)
#      BOOT_LANE_WAIT=60 · BOOT_LANE_POLL=5 · BOOT_LANES_OPEN=<cmd> (tests: run
#      instead of osascript, gets "<lane> <command>") · BOOT_HOST_OVERRIDE (tests)
# bash 3.2-safe.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
DRY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --root) ROOT="$2"; shift ;;
    --dry-run) DRY=1 ;;
    -h|--help) grep '^#' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "boot_lanes: unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

HOST="${BOOT_HOST_OVERRIDE:-$(hostname -s 2>/dev/null || echo unknown)}"
LANES_FILE="${BOOT_LANES_FILE:-$ROOT/config/boot_lanes.txt}"

# boot_lanes_for <file> <host> → the configured lanes (host line beats `*`).
boot_lanes_for() {
  [ -f "$1" ] || return 0
  sed -e 's/#.*$//' "$1" | awk -F: -v h="$(printf '%s' "$2" | tr '[:upper:]' '[:lower:]')" '
    NF >= 2 { k = tolower($1); gsub(/[[:space:]]/, "", k)
              if (k == h) host = $2; else if (k == "*") star = $2 }
    END { print (host != "" ? host : star) }'
}

# The doorway lane (the master's, or under Option B the decider) — never
# started here (phase 9 owns it).
MASTER=""
if [ -f "$HERE/lib/swarm_roles.sh" ]; then
  # shellcheck source=scripts/lib/swarm_roles.sh
  . "$HERE/lib/swarm_roles.sh" 2>/dev/null && MASTER="$(role_doorway_lane 2>/dev/null || true)"
fi

REPO="$(basename "$ROOT")"
if [ -f "$HERE/lib/session_lanes.sh" ]; then
  # shellcheck source=scripts/lib/session_lanes.sh
  . "$HERE/lib/session_lanes.sh" 2>/dev/null && REPO="$(_lanes_repo_of "$ROOT" 2>/dev/null || echo "$REPO")"
fi

LANES="${BOOT_LANES:-$(boot_lanes_for "$LANES_FILE" "$HOST")}"
WAIT="${BOOT_LANE_WAIT:-60}"; POLL="${BOOT_LANE_POLL:-5}"

# lane_live <lane> → prints check_session's location line when the lane is live
# in this repo (prefix stripped), else nothing.
lane_live() {
  local out
  out="$(bash "$HERE/check_session.sh" "$1" --repo "$REPO" </dev/null 2>/dev/null | head -1)"
  case "$out" in "CHECK $1 "*|"CHECK $1") printf '%s' "$out" | sed "s/^CHECK $1 · //" ;; esac
}

# open_tab <lane> <command> → a new iTerm tab typing <command>, opened BESIDE the
# operator's own "<host> - …" tabs (same window, same profile) through the
# shared lib/iterm_tab.sh opener — the one remote_fleet.sh's doorway uses too.
# Stubbed with BOOT_LANES_OPEN in tests.
open_tab() {
  if [ -n "${BOOT_LANES_OPEN:-}" ]; then
    # shellcheck disable=SC2086  # an override command line, split on purpose
    $BOOT_LANES_OPEN "$1" "$2"
    return $?
  fi
  [ -f "$HERE/lib/iterm_tab.sh" ] || return 1
  # shellcheck source=scripts/lib/iterm_tab.sh
  . "$HERE/lib/iterm_tab.sh"
  ITERM_TAB_LIKE="${REMOTE_FLEET_DEVICE:-$HOST} - " iterm_open_tab "" "$2" 5 >/dev/null
}

FAILS=0; SEEN=0
for lane in $LANES; do
  case "$lane" in agy|"$MASTER"|'') continue ;; esac
  SEEN=$((SEEN + 1))
  where="$(lane_live "$lane")"
  if [ -n "$where" ]; then echo "LIVE $lane — $where"; continue; fi
  if [ ! -d "$HOME/.claude-$lane" ]; then
    echo "FAIL $lane — no ~/.claude-$lane on $HOST (set it up with scripts/setup_org_dirs.sh, or drop $lane from config/boot_lanes.txt)"
    FAILS=$((FAILS + 1)); continue
  fi
  cmd="cd '$ROOT' && claude-$lane"
  if [ "$DRY" = 1 ]; then echo "STARTED $lane — dry-run: would open an iTerm tab: $cmd"; continue; fi
  if ! open_tab "$lane" "$cmd"; then
    echo "FAIL $lane — could not open an iTerm tab (is iTerm2 installed and allowed to be scripted?) — run by hand in a new tab: $cmd"
    FAILS=$((FAILS + 1)); continue
  fi
  w=0
  while [ "$w" -lt "$WAIT" ]; do
    where="$(lane_live "$lane")"; [ -n "$where" ] && break
    sleep "$POLL"; w=$((w + POLL))
  done
  [ -n "$where" ] || where="$(lane_live "$lane")"
  if [ -n "$where" ]; then
    echo "STARTED $lane — $where"
  else
    echo "FAIL $lane — opened an iTerm tab but no $lane session appeared in $REPO within ${WAIT}s — look at the tab, or run in a new tab: $cmd"
    FAILS=$((FAILS + 1))
  fi
done
[ "$SEEN" -gt 0 ] || echo "LIVE none — no lanes configured for $HOST beyond the master and agy"
[ "$FAILS" -eq 0 ]
