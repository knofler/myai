#!/usr/bin/env bash
# check_roster_onboarded.sh — every repo in config/managed_repos.txt must carry
# the AI framework: an AI/ folder AND a root CLAUDE.md.
#
# Why (2026-11-26, mail-41121d22): init_llm_blueprint.sh never ran init_ai.sh,
# so llm and cairn shipped with no AI/ and no CLAUDE.md, and nothing flagged it.
# health_check.sh's per-repo walk stops at the first missing AI/ and buries the
# line among hundreds; this is one FAIL line per repo, run up front.
#
#   check_roster_onboarded.sh                # the roster
#   check_roster_onboarded.sh <repo-dir>...  # just these
#
# A greenfield `myai init` repo (CLAUDE.md headed "# myAI kernel", no AI/) is
# onboarded (ADR-016 §0.2). A roster path missing on this Mac is SKIP (Macs
# differ). The fix is init_ai.sh, which on a public repo keeps AI/ git-ignored
# and commits nothing (AI_RULES §22).
#
# Exit: 0 all onboarded · 1 any FAIL · 2 no roster.
# Env: MANAGED_REPOS_FILE (roster).
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"

_roster() {
  local f="${MANAGED_REPOS_FILE:-$HERE/../config/managed_repos.txt}"
  [ -f "$f" ] || { echo "check_roster_onboarded: no roster at $f" >&2; return 2; }
  grep -vE '^[[:space:]]*(#|$)' "$f" | sed -e 's/[[:space:]]*#.*$//' -e 's/[[:space:]]*$//' -e "s|^~/|$HOME/|"
}

_is_kernel() {
  [ -f "$1/CLAUDE.md" ] && head -n 3 "$1/CLAUDE.md" 2>/dev/null | grep -qE '^#[[:space:]]+myAI kernel'
}

if [ $# -gt 0 ]; then
  REPOS="$(printf '%s\n' "$@")"
else
  REPOS="$(_roster)" || exit 2
fi

fails=0
while IFS= read -r r; do
  [ -n "$r" ] || continue
  name="$(basename "$r")"
  if [ ! -d "$r" ]; then echo "SKIP $name: not on this Mac ($r)"; continue; fi
  if [ ! -d "$r/AI" ] && _is_kernel "$r"; then echo "PASS $name: myAI kernel repo"; continue; fi
  miss=""
  [ -d "$r/AI" ] || miss="AI/"
  [ -f "$r/CLAUDE.md" ] || miss="${miss:+$miss + }CLAUDE.md"
  if [ -n "$miss" ]; then
    echo "FAIL $name: missing $miss — fix: scripts/init_ai.sh $r"
    fails=$((fails + 1))
  else
    echo "PASS $name: AI/ + CLAUDE.md"
  fi
done <<< "$REPOS"

[ "$fails" -eq 0 ] || exit 1
exit 0
