#!/usr/bin/env bash
# boot_git_check.sh — boot phase: does every fleet repo on THIS Mac have a .git?
#
# WHY (incident 2026-11-20, agentFlow): .git never syncs over Dropbox
# (dropbox_ignore_artifacts.sh), so the office Mac — the only claim=on
# runner host — had no agentFlow/.git. It claimed and blocked 10 P0 tasks for
# weeks, and its morning BOOT_REPORT said nothing. A claim=on host must learn
# about a missing checkout at 08:00, before its runner blocks real work.
#
# Logic is reused, not re-derived: scripts/restore_git_metadata.sh --fleet (its
# dry-run default — this script NEVER passes --apply) walks the fleet roster;
# this parses its report the same way hooks/session/26-git-fleet-preflight.sh
# does, and grades each finding by this host's claim policy
# (config/runner_lanes.txt):
#   claim=on  → FAIL   (this Mac's runner will block that repo's tasks)
#   claim=off → WARN   (nothing runs here, but the checkout is still broken)
#
# Output, one line per finding, for morning_boot.sh to turn into rows:
#   FAIL <repo> <detail> — fix: <command>
#   WARN <repo> <detail> — fix: <command>
#   OK   fleet .git <summary>            (exactly one line when nothing is wrong)
# Exit: 0 clean · 1 any FAIL · 2 WARN only.
#
# Test seams: BOOT_GIT_FLEET_OUTPUT_FILE (a canned restore_git_metadata report),
# BOOT_GIT_CLAIM (on|off, skips runner_lanes.txt), BOOT_GIT_HOST.
set -u

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
RESTORE="$ROOT/scripts/restore_git_metadata.sh"
HOST="${BOOT_GIT_HOST:-$(hostname -s 2>/dev/null || echo unknown)}"

CLAIM="${BOOT_GIT_CLAIM:-}"
if [ -z "$CLAIM" ]; then
    CLAIM=on
    if [ -f "$HERE/lib/runner_lanes.sh" ]; then
        # shellcheck source=scripts/lib/runner_lanes.sh
        . "$HERE/lib/runner_lanes.sh"
        # Explicit file: the lib's own default resolved scripts/config before PR #751.
        RUNNER_LANES_FILE="${RUNNER_LANES_FILE:-$ROOT/config/runner_lanes.txt}" \
            runner_lanes_load "$HOST" >/dev/null 2>&1 || true
        CLAIM="${LANE_CLAIM:-on}"
    fi
fi
case "$CLAIM" in off) SEV=WARN ;; *) SEV=FAIL ;; esac

if [ -n "${BOOT_GIT_FLEET_OUTPUT_FILE:-}" ]; then
    REPORT="$(cat "$BOOT_GIT_FLEET_OUTPUT_FILE" 2>/dev/null)"
elif [ -f "$RESTORE" ]; then
    REPORT="$(bash "$RESTORE" --fleet </dev/null 2>/dev/null)"   # dry-run: never --apply
else
    echo "WARN fleet-git restore_git_metadata.sh missing — cannot check fleet .git — fix: git -C $ROOT status"
    exit 2
fi

N_FIND=0 N_OK=0 NAME="" DIR=""
emit() {   # emit <repo> <detail> <fix>
    printf '%s %s %s — fix: %s\n' "$SEV" "$1" "$2" "$3"
    N_FIND=$((N_FIND+1))
}

while IFS= read -r line; do
    case "$line" in
        "── "*)
            rest="${line#── }"
            NAME="$(printf '%s' "$rest" | sed -E 's/^(.*)  \(.*\)$/\1/')"
            DIR="$(printf '%s' "$rest" | sed -E 's/^.*  \((.*)\)$/\1/')"
            ;;
        *".git already present"*)
            [ -n "$NAME" ] && N_OK=$((N_OK+1)); NAME="" DIR="" ;;
        *"container of "*)
            NAME="" DIR="" ;;   # a folder of repos, not a repo — never a finding
        *"DRY-RUN — would:"*)
            [ -n "$NAME" ] && emit "$NAME" "no .git on $HOST (claim=$CLAIM)" \
                "$RESTORE --apply \"$DIR\""
            NAME="" DIR="" ;;
        *"cannot resolve remote"*)
            [ -n "$NAME" ] && emit "$NAME" "no .git on $HOST, remote unresolved (claim=$CLAIM)" \
                "add \"$NAME  <owner>/<repo>\" to config/repo_remotes.txt, then $RESTORE --apply \"$DIR\""
            NAME="" DIR="" ;;
        *"AMBIGUOUS"*)
            [ -n "$NAME" ] && emit "$NAME" "no .git on $HOST, ambiguous remote (claim=$CLAIM)" \
                "add an explicit \"$NAME  <owner>/<repo>\" line to config/repo_remotes.txt, then $RESTORE --apply \"$DIR\""
            NAME="" DIR="" ;;
    esac
done <<EOF
$REPORT
EOF

if [ "$N_FIND" -eq 0 ]; then
    echo "OK   fleet .git $N_OK repo(s) attached on $HOST (claim=$CLAIM)"
    exit 0
fi
[ "$SEV" = FAIL ] && exit 1
exit 2
