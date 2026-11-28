#!/usr/bin/env bash
# workstream-capture.sh — UserPromptSubmit hook: the session side of Workstreams
# auto-capture (runtime/src/workstreams/capture.ts covers every gateway tool).
#
#   • the FIRST substantive prompt of a session starts its stream
#     (workstream_touch source=session-start, title = the prompt's first line,
#     ref session:<id>) — boot/housekeeping prompts ("agent mode -min",
#     "check mail …", "resync", "hello"…) are skipped and don't count;
#   • "plan <idea>" / "jam <idea>" prompts → a plan / jam event;
#   • "wrap up" → a wrap-up event on the session's stream.
# Everything after the first prompt rides the same session ref, so it lands on
# the same card — no duplicates.
#
# NEVER slows or blocks a prompt: the call runs in the background with a short
# timeout, and the hook always exits 0 with no output. WORKSTREAM_CAPTURE=0
# disables it. Testable: WORKSTREAM_CAPTURE_DRY=1 prints the JSON arguments
# instead of calling the gateway.
set -u

[ "${WORKSTREAM_CAPTURE:-1}" = 1 ] || exit 0
command -v python3 >/dev/null 2>&1 || exit 0

input="$(cat 2>/dev/null || true)"
[ -n "$input" ] || exit 0

state="${MYAI_USER_DIR:-$HOME/.myai}/state/workstream-sessions"
mkdir -p "$state" 2>/dev/null || true
top="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
repo="$(basename "$top")"
lane="${MYAI_LANE:-}"
if [ -z "$lane" ] && [ -n "${CLAUDE_CONFIG_DIR:-}" ]; then lane="${CLAUDE_CONFIG_DIR##*-}"; fi

args="$(printf '%s' "$input" | WS_STATE="$state" WS_REPO="$repo" WS_LANE="$lane" python3 -c '
import json, os, re, sys
try:
    d = json.load(sys.stdin)
except Exception:
    sys.exit(0)
sid = str(d.get("session_id") or "").strip()
prompt = str(d.get("prompt") or "").strip()
if not sid or not prompt:
    sys.exit(0)
safe = re.sub(r"[^A-Za-z0-9_.-]", "_", sid)[:80]
stamp = os.path.join(os.environ["WS_STATE"], safe)
first = prompt.splitlines()[0].strip()
low = first.lower()
base = {"repo": os.environ.get("WS_REPO") or None, "lane": os.environ.get("WS_LANE") or None, "refs": ["session:" + sid]}
def emit(**kw):
    out = {k: v for k, v in {**base, **kw}.items() if v}
    print(json.dumps(out))
    sys.exit(0)
def clip(s, n=90):
    s = re.sub(r"\s+", " ", s).strip()
    return s if len(s) <= n else s[: n - 1].rstrip() + "…"
m = re.match(r"^(plan|jam)\s+(.+)$", first, re.I)
if m:
    open(stamp, "a").close()
    emit(source=m.group(1).lower(), title=clip(m.group(2)))
if re.match(r"^wrap\s*up\b", low):
    if os.path.exists(stamp):
        emit(source="wrap-up", title="wrap up")
    sys.exit(0)
# Boot / housekeeping / mail plumbing — not a piece of work.
skip = r"^(agent (mode|min|resume)|start work|resync|boot|hello|status|check |peek |nudge |tell |takeover|swarm |claim |brain |schedule |yolo|ship it|merge it|make (prod|preview)|new mac|remote|telegram|/)"
if re.match(skip, low) or len(first) < 12:
    sys.exit(0)
if os.path.exists(stamp):
    sys.exit(0)
open(stamp, "a").close()
emit(source="session-start", title=clip(first))
' 2>/dev/null)" || exit 0
[ -n "$args" ] || exit 0

if [ "${WORKSTREAM_CAPTURE_DRY:-0}" = 1 ]; then
  printf '%s\n' "$args"
  exit 0
fi

url="${WORKSTREAM_GATEWAY_URL:-http://localhost:${MCP_PORT:-3100}/mcp}"
if [ -z "${GATEWAY_LOCAL_TOKEN:-}" ]; then
  for lib in "$top/scripts/lib/gateway.sh" "$top/AI/scripts/lib/gateway.sh"; do
    # shellcheck source=/dev/null
    [ -f "$lib" ] && . "$lib" >/dev/null 2>&1 && break
  done
fi
token="${GATEWAY_LOCAL_TOKEN:-myai-local-bridge-dev}"
body="{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/call\",\"params\":{\"name\":\"workstream_touch\",\"arguments\":$args}}"
( curl -s -m 4 -X POST "$url" -H 'content-type: application/json' -H "x-gateway-local-token: $token" -d "$body" >/dev/null 2>&1 & ) >/dev/null 2>&1
exit 0
