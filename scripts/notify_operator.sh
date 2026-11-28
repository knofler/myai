#!/usr/bin/env bash
# notify_operator.sh — tell the operator something that needs them: it reaches
# their phone (web push, even with a dashboard tab open), the app's bell and the
# history (gateway tool operator_notify; runtime/src/notifications/operator.ts).
# Quiet hours and their "Needs you" preference still apply.
#
# Usage:
#   notify_operator.sh <kind> <title> [message] [url]
#     kind:  waiting | release_done | release_failed | lane_stuck | merge_go
#     url:   in-app page to open, e.g. /swarm, /?stream=<id> (same-origin only)
#   e.g. notify_operator.sh release_done "myAI 1.4 is live" "Plans and notifications are on the hosted app." /plans
#
# Workstreams already send "waiting" and "blocked" on their own; call this for
# releases (done/failed), merges that need the operator, and watchdogs.
# Never fails the caller: a dead gateway prints a note and exits 0.
# NOTIFY_OPERATOR_DRY=1 prints the tool arguments instead of calling it.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

kind="${1:-}"; title="${2:-}"; message="${3:-}"; url="${4:-}"
case "$kind" in
  waiting|release_done|release_failed|lane_stuck|merge_go) ;;
  -h|--help|'') sed -n '2,17p' "$0"; [ -n "$kind" ] && exit 0; exit 2 ;;
  *) echo "notify_operator: unknown kind '$kind' (waiting|release_done|release_failed|lane_stuck|merge_go)" >&2; exit 2 ;;
esac
[ -n "$title" ] || { echo "notify_operator: a title is required" >&2; exit 2; }

args="$(python3 -c 'import json,sys; k,t,m,u=sys.argv[1:5]; print(json.dumps({x:y for x,y in {"kind":k,"title":t,"message":m,"url":u}.items() if y}))' "$kind" "$title" "$message" "$url")"
if [ "${NOTIFY_OPERATOR_DRY:-0}" = 1 ]; then
  printf '%s\n' "$args"
  exit 0
fi

if [ -z "${GATEWAY_LOCAL_TOKEN:-}" ] && [ -f "$HERE/lib/gateway.sh" ]; then
  # shellcheck source=/dev/null
  . "$HERE/lib/gateway.sh" >/dev/null 2>&1 || true
fi
url_gw="${WORKSTREAM_GATEWAY_URL:-http://localhost:${MCP_PORT:-3100}/mcp}"
body="{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/call\",\"params\":{\"name\":\"operator_notify\",\"arguments\":$args}}"
out="$(curl -s --connect-timeout 2 -m 8 -X POST "$url_gw" -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' -H "x-gateway-local-token: ${GATEWAY_LOCAL_TOKEN:-myai-local-bridge-dev}" -d "$body" 2>/dev/null)" || out=""
verdict="$(printf '%s' "$out" | python3 -c '
import json, sys
raw = sys.stdin.read()
for line in raw.splitlines():
    line = line[6:] if line.startswith("data: ") else line
    if not line.startswith("{"):
        continue
    try:
        res = json.loads(line).get("result") or {}
        text = (res.get("content") or [{}])[0].get("text", "")
        print("sent" if not res.get("isError") and json.loads(text).get("ok") else "not sent — " + text[:200])
    except Exception as e:
        print("not sent — " + str(e)[:200])
    break
else:
    print("gateway unreachable — not sent")
' 2>/dev/null)"
echo "notify_operator: ${verdict:-gateway unreachable — not sent}${verdict:+ ($kind)}"
exit 0
