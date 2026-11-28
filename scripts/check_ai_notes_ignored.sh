#!/usr/bin/env bash
# check_ai_notes_ignored.sh — AI_RULES §22 audit (operator HARD RULE 2026-11-11).
#
# For every PUBLIC or guarded-org repo in the fleet roster: FAIL if its
# .gitignore does not ignore the AI-notes paths, or if `git ls-files` tracks any
# of them. Prints a fix list; never fixes anything itself (the untrack PR is
# scripts/ai_notes_chore.sh, dry-run by default). Private repos and the
# framework checkout are SKIPPED; a repo whose visibility cannot be checked
# (offline, no cache) is treated as public.
#
#   check_ai_notes_ignored.sh                 # whole roster
#   check_ai_notes_ignored.sh <repo-dir>...   # just these
# Exit: 0 all pass · 1 any FAIL · 2 no roster.
# Env: MANAGED_REPOS_FILE (roster), plus the AI_NOTES_* knobs in scripts/lib/ai_notes.sh.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=scripts/lib/ai_notes.sh
. "$HERE/lib/ai_notes.sh"

_roster() {
  local f="${MANAGED_REPOS_FILE:-$HERE/../config/managed_repos.txt}"
  [ -f "$f" ] || { echo "check_ai_notes_ignored: no roster at $f" >&2; return 2; }
  grep -vE '^[[:space:]]*(#|$)' "$f" | sed -e 's/[[:space:]]*#.*$//' -e 's/[[:space:]]*$//' -e "s|^~/|$HOME/|"
}

if [ $# -gt 0 ]; then
  REPOS="$(printf '%s\n' "$@")"
else
  REPOS="$(_roster)" || exit 2
fi

fails=0 checked=0 fixes=""
while IFS= read -r r; do
  [ -n "$r" ] || continue
  if [ ! -d "$r/.git" ] && [ ! -f "$r/.git" ]; then
    echo "SKIP $(basename "$r"): not a git checkout ($r)"; continue
  fi
  checked=$((checked + 1))
  out="$(ai_notes_check_repo "$r")"; rc=$?
  printf '%s\n' "$out" | grep -v '^FIX '
  if [ "$rc" != 0 ]; then
    fails=$((fails + 1))
    fixes="$fixes$(printf '%s\n' "$out" | grep '^FIX ' | sed 's/^FIX  */  /')"$'\n'
  fi
done <<EOF
$REPOS
EOF

echo
if [ "$fails" = 0 ]; then
  echo "AI notes (§22): $checked repo(s) checked, all PASS"
  exit 0
fi
echo "AI notes (§22): $fails of $checked repo(s) FAIL. Fix list (dry-run first; --apply opens a chore PR to test):"
printf '%s' "$fixes"
exit 1
