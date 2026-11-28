#!/usr/bin/env bash
# eod_report.sh — the swarm master's compact end-of-day report (operator order 2026-11-27,
# mail-e9e89d4d). Token-free: gh + git + one gateway read, no model calls. Terminal only.
#
#   (1) one ANSI bar per lane/agent — tech, personal, agy (always), plus every app-repo
#       session with work today: allocated vs finished today, PRs + tasks, then a prod tag.
#   (2) one table, one row per app in the fleet roster: Auth0 / AI brain / SEO tags,
#       read from git on origin/main (no fetch, no checkout).
#
# Usage: scripts/eod_report.sh [--host <host>|all] [--date YYYY-MM-DD] [--no-table] [--no-lanes]
#   --host   whose lane PRs to count (default: this Mac, `hostname -s`). Lane branches
#            are lane/<host>-<lane>/… or lane/<lane>/… (the latter = this Mac). `all` = any.
#   --date   the local day to report (default: today).
#
# Counting (all by LOCAL date):
#   PR   allocated = created or merged that day · finished = merged that day.
#        Lane PRs (head lane/…) go to their lane; any other PR goes to its repo's session.
#   task allocated = created, completed, or active (working/review/blocked) and updated that day
#        finished  = done and completed that day. Tasks go to their repo's session.
# Prod tag per lane:
#   🟥 a task blocked/dead_letter that day · 🟨 an open PR or working/review task ·
#   🟦 finished, but a merged PR is not on origin/main yet (waiting on the main go) ·
#   🟩 everything finished is in prod · ⬜ nothing allocated.
# Table tags (origin/main, else origin/master):
#   Auth0  🟩 config/auth0_apps.txt row + an auth route/package · 🟨 one of the two · ⬜ none
#   Brain  🟩 add-brain template (lib/brain/complete.ts) + brainComplete( called · 🟨 template only
#   SEO    🟩 metadata + sitemap + robots · 🟨 one or two of them · ⬜ none
#
# Test seams (hermetic): EOD_PRS_FILE (JSONL of PR rows, skips gh), EOD_TASKS_FILE (JSON
# list, skips the gateway), MANAGED_REPOS_FILE (roster), EOD_AUTH0_FILE, NO_COLOR=1.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"

HOST_ARG="" DATE_ARG="" TABLE=1 LANES=1
while [ $# -gt 0 ]; do
  case "$1" in
    --host) HOST_ARG="${2:-}"; shift 2 ;;
    --host=*) HOST_ARG="${1#*=}"; shift ;;
    --date) DATE_ARG="${2:-}"; shift 2 ;;
    --date=*) DATE_ARG="${1#*=}"; shift ;;
    --no-table) TABLE=0; shift ;;
    --no-lanes) LANES=0; shift ;;
    -h|--help) sed -n '2,30p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "eod_report: unknown option: $1" >&2; exit 2 ;;
  esac
done
[ -n "$HOST_ARG" ] || HOST_ARG="$(hostname -s 2>/dev/null || echo localhost)"
[ -n "$DATE_ARG" ] || DATE_ARG="$(date +%Y-%m-%d)"
case "$DATE_ARG" in
  [0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]) ;;
  *) echo "eod_report: --date must be YYYY-MM-DD" >&2; exit 2 ;;
esac

# Gateway token only when the gateway is actually read (tasks), never printed.
if [ -z "${EOD_TASKS_FILE:-}" ] && [ "$LANES" = 1 ]; then
  # shellcheck source=scripts/lib/gateway.sh
  . "$HERE/lib/gateway.sh" 2>/dev/null || true
fi
# Fleet roster: the shared resolver (DB first, managed_repos.txt fallback).
# shellcheck source=scripts/lib/repo_paths.sh
. "$HERE/lib/repo_paths.sh"
ROSTER="$(repo_paths 2>/dev/null)"

PY=/usr/bin/python3; [ -x "$PY" ] || PY=python3
EOD_HOST="$HOST_ARG" EOD_DATE="$DATE_ARG" EOD_TABLE="$TABLE" EOD_LANES="$LANES" \
EOD_LOCAL_HOST="$(hostname -s 2>/dev/null || echo localhost)" \
EOD_ROSTER="$ROSTER" EOD_AUTH0_FILE="${EOD_AUTH0_FILE:-$ROOT/config/auth0_apps.txt}" \
EOD_AI_ROOT="$ROOT" GW_TOKEN="${GATEWAY_LOCAL_TOKEN:-}" \
  exec "$PY" "$HERE/lib/eod_report.py"
