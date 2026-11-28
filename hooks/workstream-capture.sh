#!/usr/bin/env bash
# workstream-capture.sh — UserPromptSubmit hook: the session side of Workstreams
# auto-capture (runtime/src/workstreams/capture.ts covers every gateway tool).
#
#   • the FIRST substantive prompt of a session starts its stream
#     (workstream_touch source=session-start, a short plain title from its
#     first clause, ref session:<id>) — boot/housekeeping prompts ("agent mode
#     -min", "check mail …", "resync", "hello"…), chat typed in by the
#     coordinator ("coordinator mail: …"), questions and short prompts are
#     skipped and don't count;
#   • "plan <idea>" / "jam <idea>" prompts → a plan / jam event;
#   • "wrap up" → a wrap-up event on the session's stream (attach-only: it
#     never creates a card).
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
# The repo's NAME, as every other capture reports it: the origin remote's
# basename (this checkout's folder is "AI", the repo is ai_management), else
# the folder.
repo="$(git -C "$top" remote get-url origin 2>/dev/null | sed -e 's#\.git$##' -e 's#.*[/:]##')"
[ -n "$repo" ] || repo="$(basename "$top")"
lane="${MYAI_LANE:-}"
# The swarm coordinator's lane on this Mac (~/.myai/swarm/master.<host>,
# "lane=<name>"): chat it types into a tab ("<lane>: …") is not new work.
master_lane="$(sed -n 's/^lane=//p' "${MYAI_USER_DIR:-$HOME/.myai}/swarm/master.$(hostname -s 2>/dev/null | tr '[:upper:]' '[:lower:]')" 2>/dev/null | head -1)"
if [ -z "$lane" ] && [ -n "${CLAUDE_CONFIG_DIR:-}" ]; then lane="${CLAUDE_CONFIG_DIR##*-}"; fi

args="$(printf '%s' "$input" | WS_STATE="$state" WS_REPO="$repo" WS_LANE="$lane" WS_MASTER="$master_lane" python3 -c '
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
# A short plain title, never the raw prompt: the first clause, filler words
# dropped, capped at 60 characters on a word boundary. (With
# WORKSTREAM_WRITER=model the gateway rewrites a NEW card title from raw.)
FILLER = r"^(?:(?:ok(?:ay)?|hey|hi|so|right|now|please|pls|can you|could you|would you|can we|could we|let\x27?s|lets|i want(?: you)? to|i need(?: you)? to|i\x27?d like(?: you)? to|we need to|you need to|go ahead and|kindly|just)[\s,]+)+"
def plain_title(s):
    s = re.sub(r"\s+", " ", s).strip()
    clause = re.split(r"(?<=[A-Za-z0-9)\]])[.!?;:,](?:\s|$)|\s[-\u2013\u2014]\s", s, maxsplit=1)[0].strip()
    clause = re.sub(FILLER, "", clause, flags=re.I).strip() or s
    if len(clause) > 60:
        clause = clause[:60].rsplit(" ", 1)[0].rstrip(" ,;:-")
    return clause[:1].upper() + clause[1:]
m = re.match(r"^(plan|jam)\s+(.+)$", first, re.I)
if m:
    open(stamp, "a").close()
    emit(source=m.group(1).lower(), title=plain_title(m.group(2)), raw=clip(m.group(2), 300))
# "wrap up" advances the session card; it never creates one.
if re.match(r"^wrap\s*up\b", low):
    if os.path.exists(stamp):
        emit(source="wrap-up", title="wrap up", attachOnly=True)
    sys.exit(0)
# Not a piece of work:
#  - harness-injected messages (<task-notification>, <system-reminder>…);
#  - chat typed in by the coordinator or another lane (tell / nudge:
#    "coordinator mail: …", "<coordinator lane>: …", "check mail <id>");
#  - boot / housekeeping / mail plumbing and slash commands;
#  - short prompts (under 6 words) and questions ("…?" that do not start with a
#    verb that asks for work) — answers, not work.
if first.startswith("<"):
    sys.exit(0)
boss = "coordinator|swarm master|master" + ("|" + re.escape(os.environ["WS_MASTER"].lower()) if os.environ.get("WS_MASTER") else "")
if re.match(r"^(" + boss + r")\b", low) or re.search(r"\b(" + boss + r") mail\b|\bmail-[0-9a-f]{8}-", low):
    sys.exit(0)
skip = r"^(agent (mode|min|resume)|start work|resync|boot|hello|status|check |peek |nudge |tell |takeover|swarm |claim |brain |schedule |yolo|ship it|merge it|make (prod|preview)|new mac|remote|telegram|/)"
if re.match(skip, low) or len(first.split()) < 6:
    sys.exit(0)
WORK_VERBS = r"^(?:please\s+|can you\s+|could you\s+)?(add|build|make|create|fix|write|ship|deploy|implement|refactor|remove|delete|rename|move|migrate|update|upgrade|set up|setup|plan|design|draft|investigate|debug|find out|figure out|look into|review|test|run|wire|hook up|connect|clean up|redo|rework|convert|port|install|configure|enable|disable|show|put|turn)\b"
if "?" in first and not re.match(WORK_VERBS, low):
    sys.exit(0)
if os.path.exists(stamp):
    sys.exit(0)
open(stamp, "a").close()
emit(source="session-start", title=plain_title(first), raw=clip(first, 300))
' 2>/dev/null)" || exit 0
[ -n "$args" ] || exit 0

if [ "${WORKSTREAM_CAPTURE_DRY:-0}" = 1 ]; then
  printf '%s\n' "$args"
  exit 0
fi

url="${WORKSTREAM_GATEWAY_URL:-http://localhost:${MCP_PORT:-3100}/mcp}"
if [ -z "${GATEWAY_LOCAL_TOKEN:-}" ]; then
  _fw_res="${MYAI_LIB_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." 2>/dev/null && pwd)/scripts/lib}/framework_resolve.sh"
  # shellcheck source=/dev/null
  [ -f "$_fw_res" ] && . "$_fw_res"
  _gw_lib=""
  if command -v fw_lib >/dev/null 2>&1; then _gw_lib="$(fw_lib gateway.sh 2>/dev/null || true)"; fi
  # shellcheck source=/dev/null
  [ -n "$_gw_lib" ] && [ -f "$_gw_lib" ] && . "$_gw_lib" >/dev/null 2>&1
fi
token="${GATEWAY_LOCAL_TOKEN:-myai-local-bridge-dev}"
body="{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/call\",\"params\":{\"name\":\"workstream_touch\",\"arguments\":$args}}"
# Backgrounded, so the prompt never waits; a dead gateway also fails fast.
( curl -s --connect-timeout 0.3 -m 4 -X POST "$url" -H 'content-type: application/json' -H "x-gateway-local-token: $token" -d "$body" >/dev/null 2>&1 & ) >/dev/null 2>&1
exit 0
