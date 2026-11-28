#!/usr/bin/env bash
set +e
# Hook: Handoff Staleness — session-close LOUD red (AI_RULES §15)
# Event: Stop
#
# The last line of defence for checkpoint-as-you-go. If the session is ending
# with an unsaved handoff AND there is real work to lose (dirty tree or unpushed
# commits), shout in red so the close-out ritual is never skipped silently.
# Companion to hooks/post-tool/06 (mid-session throttled box). Warn-only.
# bash 3.2 safe.

command -v jq >/dev/null 2>&1 || exit 0

ROOT=$(git rev-parse --show-toplevel 2>/dev/null || pwd)
if [ -d "$ROOT/state" ]; then
  AIDIR="$ROOT"
elif [ -d "$ROOT/AI/state" ]; then
  AIDIR="$ROOT/AI"
else
  exit 0
fi
_HOOK_PKG="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/../.." 2>/dev/null && pwd)"
_FW_RES="${MYAI_LIB_DIR:-$_HOOK_PKG/scripts/lib}/framework_resolve.sh"
# shellcheck source=/dev/null
[ -f "$_FW_RES" ] && . "$_FW_RES"
CONFIG=""
if [ -f "$ROOT/config/session-limits.json" ]; then
  CONFIG="$ROOT/config/session-limits.json"
elif command -v fw_config >/dev/null 2>&1; then
  CONFIG="$(fw_config session-limits.json 2>/dev/null || true)"
fi
LIB=""
if command -v fw_lib >/dev/null 2>&1; then
  LIB="$(fw_lib autosave.sh 2>/dev/null || true)"
elif [ -f "$_HOOK_PKG/scripts/lib/autosave.sh" ]; then
  LIB="$_HOOK_PKG/scripts/lib/autosave.sh"
fi
HANDOFF="$AIDIR/state/AI_AGENT_HANDOFF.md"

[ -n "$CONFIG" ] && [ -f "$CONFIG" ] || exit 0
[ -f "$HANDOFF" ] || exit 0
[ -n "$LIB" ] && [ -f "$LIB" ] || exit 0
# shellcheck source=/dev/null
. "$LIB"

[ "$(jq -r '.autosave.enabled // false' "$CONFIG" 2>/dev/null)" = "true" ] || exit 0
STALE_MIN=$(jq -r '.autosave.stale_minutes // 30' "$CONFIG" 2>/dev/null)
echo "$STALE_MIN" | grep -qE '^[0-9]+$' || STALE_MIN=30
STALE_SEC=$(( STALE_MIN * 60 ))

# GNU FIRST (473a19a, fleet-wide rule): on Linux `stat -f "%m"` is
# --file-system and SUCCEEDS, printing the mount point — so a BSD-first
# `||` chain never reaches the GNU form and the age math silently breaks.
# Do not reorder these.
NOW=$(date +%s)
HMTIME=$(stat -c "%Y" "$HANDOFF" 2>/dev/null || stat -f "%m" "$HANDOFF" 2>/dev/null)
echo "$HMTIME" | grep -qE '^[0-9]+$' || exit 0

[ "$(autosave_stop_stale "$NOW" "$HMTIME" "$STALE_SEC")" = "STALE" ] || exit 0

# Only shout if there is something to lose: uncommitted changes or unpushed commits.
dirty=$(git -C "$ROOT" status --porcelain 2>/dev/null | wc -l | tr -d ' ')
unpushed=""
branch=$(git -C "$ROOT" rev-parse --abbrev-ref HEAD 2>/dev/null)
if [ -n "$branch" ] && git -C "$ROOT" rev-parse --verify "@{u}" >/dev/null 2>&1; then
  unpushed=$(git -C "$ROOT" rev-list --count '@{u}..HEAD' 2>/dev/null)
fi
: "${dirty:=0}"; : "${unpushed:=0}"
[ "$dirty" -eq 0 ] && [ "$unpushed" -eq 0 ] && exit 0

age_min=$(( (NOW - HMTIME) / 60 ))
echo ""
echo "!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!"
echo "  HANDOFF STALE AT SESSION CLOSE — ${age_min}m old (AI_RULES §15)"
echo "  Unsaved work: ${dirty} uncommitted file(s), ${unpushed} unpushed commit(s)."
echo ""
echo "  The handoff is your resume point. Closing now risks losing this"
echo "  session's context to a credit/machine death with NO handoff."
echo "  DO NOW: update state/AI_AGENT_HANDOFF.md (done / in-progress /"
echo "  next / blockers) and PUSH 'chore: update state' (build-free, §16),"
echo "  or run 'wrap up'."
echo "!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!"
exit 0
