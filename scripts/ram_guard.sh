#!/bin/bash
# ram_guard.sh — keep this Mac at >= RAM_GUARD_MIN_FREE % free RAM.
# Operator rule 2026-11-10; floor lowered to 30 % free (use up to 70 %) 2026-11-15.
# Installed to ~/.myai/bin and run every 60s by launchd (app.myai.ram-guard) via
# scripts/setup_ram_guard.sh. When free RAM is below the floor it sheds
# NON-ESSENTIAL load, cheapest-to-lose first, re-checking after each step:
#   1. self-hosted CI runner containers (myai-gh-runner-*)
#   2. (removed 2026-11-10: the dashboard is part of the myAI app stack — never shed)
#   3. ad-hoc containers with no compose project (test / lint runs: node, shellcheck, …)
#   4. stray test processes on the host (vitest, shellcheck, run_all.sh, local-ci.sh)
#      — EXCEPT while the scheduled boot (scripts/morning_boot.sh) runs: its code
#      check runs local-ci + run_all one at a time on purpose, and killing them
#      turned every boot RED (2026-11-13..15).
# Never touches: apps, Claude sessions, exo-*, the myAI app stack (gateway,
# dashboard, mongo), any *-mongo.
# Log: ~/.myai/logs/ram-guard.log. Disable: scripts/setup_ram_guard.sh uninstall
#
# Env (tests): RAM_GUARD_MIN_FREE, RAM_GUARD_LOG, RAM_GUARD_FREE_CMD (prints the
# free %), RAM_GUARD_DOCKER, RAM_GUARD_PKILL, RAM_GUARD_PGREP, RAM_GUARD_NOTIFY=0.
set -u
MIN="${RAM_GUARD_MIN_FREE:-30}"
case "$MIN" in ''|*[!0-9]*) MIN=30 ;; esac
LOG="${RAM_GUARD_LOG:-$HOME/.myai/logs/ram-guard.log}"
mkdir -p "$(dirname "$LOG")"
PATH="/usr/local/bin:/opt/homebrew/bin:/Applications/Docker.app/Contents/Resources/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
DOCKER="${RAM_GUARD_DOCKER:-docker}"
PKILL="${RAM_GUARD_PKILL:-pkill}"
PGREP="${RAM_GUARD_PGREP:-pgrep}"

free_pct() {
  if [ -n "${RAM_GUARD_FREE_CMD:-}" ]; then $RAM_GUARD_FREE_CMD; return; fi
  memory_pressure 2>/dev/null | awk -F': ' '/free percentage/{gsub(/%/,"",$2); print $2+0}'
}
log() { echo "$(date '+%F %T') $*" >> "$LOG"; }
ok() { local f; f="$(free_pct)"; [ -n "$f" ] && [ "$f" -ge "$MIN" ]; }

ok && exit 0
before="$(free_pct)"; shed=""
timeout_docker() { perl -e 'alarm 20; exec @ARGV' "$DOCKER" "$@" 2>/dev/null; }
dk() { command -v "$DOCKER" >/dev/null 2>&1 && timeout_docker "$@"; }

# 1: CI runners
for c in $(dk ps --format '{{.Names}}' | grep -E '^myai-gh-runner'); do
  ok && break
  dk stop -t 5 "$c" >/dev/null && shed="$shed $c"
done
# 3: ad-hoc containers (no compose project label)
if ! ok; then
  for id in $(dk ps -q); do
    ok && break
    proj="$(dk inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$id")"
    [ -n "$proj" ] && continue
    name="$(dk inspect -f '{{.Name}}' "$id" | tr -d /)"
    dk stop -t 3 "$id" >/dev/null && shed="$shed $name"
  done
fi
# 4: stray test processes on the host — never the scheduled boot's own code check
if ! ok && "$PGREP" -f 'scripts/morning_boot.sh' >/dev/null 2>&1; then
  shed="$shed (tests kept: morning_boot running)"
elif ! ok; then
  for pat in 'vitest' 'shellcheck' 'scripts/tests/run_all.sh' 'local-ci.sh'; do
    "$PKILL" -f "$pat" 2>/dev/null && shed="$shed pkill:$pat"
  done
fi

after="$(free_pct)"
log "free ${before}% < ${MIN}% → shed:${shed:- nothing sheddable} → now ${after}%"
if [ -n "$shed" ] && [ "${RAM_GUARD_NOTIFY:-1}" != 0 ]; then
  osascript -e "display notification \"Free RAM ${before}% → ${after}%. Stopped:${shed}\" with title \"RAM guard\"" 2>/dev/null
fi
exit 0
