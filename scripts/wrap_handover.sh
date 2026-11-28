#!/usr/bin/env bash
# wrap_handover.sh v2 — `wrap up` STEP 0: hand EVERY open item to the OTHER Mac's
# master, VERIFIED against live state (brief HANDOVER_VERIFIED_2026-11-26).
#
# v1 mailed whatever text the agent typed. Handovers went stale: PRs merged hours
# earlier were still handed over as open. v2 builds the handover from live state
# and verifies every ref (scripts/lib/handover.py):
#   - auto-collects open test->main PRs (OPERATOR GO) and lane/* PRs on the managed
#     repos, unacked request / merge-go mail to this Mac's lanes, running + blocked tasks
#   - your free-text items are added; every owner/repo#N, mail-…, task-… is checked:
#     merged/closed PR -> CLOSED (with the merge SHA), acked mail -> dropped
#   - supersedes this Mac's previous handover (its still-open refs are carried)
#   - body: OPERATOR GO / OPEN / CLOSED SINCE LAST HANDOVER, verified_at, supersedes
# Durable write, in order: mail_send -> handoff_write -> brain_commit (topic
# handover, slug handover-<host>-<date>) -> memory_store (tag handover), then
# memory_reindex + memory_search must return it (miss = WARN). Gateway down ->
# state/handover_queue/<ts>.json, replayed at boot / resync (handover.sh replay).
#
# Usage:
#   wrap_handover.sh [--from LANE] [--dry-run] "<extra open items>"
#   printf '%s\n' "- item 1" "- item 2" | wrap_handover.sh [--from LANE]
# "none" is a valid body (no extra items) — the collected state is still handed over.
# Exit: 0 sent (prints the messageId) · 1 not sent / queued (says why) · 2 usage.
# Env: MAIL_LIVE_URL / MCP_PORT, GATEWAY_LOCAL_TOKEN (lib/gateway.sh), HANDOVER_REPOS,
#      MYAI_LEASE_STUB, BOOT_HOST_OVERRIDE + SWARM_HOSTS_FILE (tests).
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
ROOT="${HANDOVER_ROOT:-$(cd "$HERE/.." && pwd)}"
PY=/usr/bin/python3; [ -x "$PY" ] || PY=python3
FROM_LANE="" DRY=0 BODY=""
while [ $# -gt 0 ]; do
  case "$1" in
    --from) FROM_LANE="$2"; shift ;;
    --dry-run) DRY=1 ;;
    -h|--help) grep '^#' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    # Only "--word" is a flag: the body is usually a markdown list ("- item").
    --*) echo "wrap_handover: unknown argument: $1" >&2; exit 2 ;;
    *) BODY="$1" ;;
  esac
  shift
done
[ -n "$BODY" ] || { [ -t 0 ] || BODY="$(cat)"; }
[ -n "$BODY" ] || { echo "wrap_handover: no open items given (pass \"none\" when nothing is open)" >&2; exit 2; }

# shellcheck source=scripts/lib/swarm_hosts.sh
. "$HERE/lib/swarm_hosts.sh"
HOST="${BOOT_HOST_OVERRIDE:-$(hostname -s 2>/dev/null || echo unknown)}"
OTHER="$(swarm_hosts_other "$HOST")"
[ -n "$OTHER" ] || { echo "wrap_handover: no other Mac listed for $HOST in config/swarm_hosts.txt — nothing to hand to" >&2; exit 1; }
TO="$(swarm_hosts_addr "$OTHER")"
if [ -z "$FROM_LANE" ]; then
  # shellcheck source=scripts/lib/session_registry.sh
  [ -f "$HERE/lib/session_registry.sh" ] && . "$HERE/lib/session_registry.sh" 2>/dev/null && FROM_LANE="$(session_profile 2>/dev/null)"
fi
FROM="$(printf '%s/%s' "$HOST" "${FROM_LANE:-default}" | tr '[:upper:]' '[:lower:]')"
ROLE="$(swarm_hosts_role "$HOST")"

if [ -z "${GATEWAY_LOCAL_TOKEN:-}" ] && [ -f "$HERE/lib/gateway.sh" ]; then
  # shellcheck source=scripts/lib/gateway.sh
  MYAI_ENV_FILE="${MYAI_ENV_FILE:-$ROOT/.env}" . "$HERE/lib/gateway.sh"
fi
export GATEWAY_LOCAL_TOKEN="${GATEWAY_LOCAL_TOKEN:-}"

TMPD="$(mktemp -d "${TMPDIR:-/tmp}/wrap_handover.XXXXXX")"
trap 'rm -rf "$TMPD"' EXIT
printf '%s\n' "$BODY" >"$TMPD/notes"
if ! "$PY" "$HERE/lib/handover.py" build --root "$ROOT" --host "$HOST" --other "$OTHER" \
     --lane "${FROM_LANE:-default}" --role "$ROLE" --notes "$TMPD/notes" >"$TMPD/h.json" 2>"$TMPD/err"; then
  echo "wrap_handover: could not build the handover: $(tail -1 "$TMPD/err")" >&2
  exit 1
fi
# The address + sender come from this script (swarm_hosts), not the builder's guess.
"$PY" - "$TMPD/h.json" "$TO" "$FROM" <<'PY'
import json, sys
p, to, frm = sys.argv[1:4]
h = json.load(open(p)); h["to"] = to; h["from"] = frm
json.dump(h, open(p, "w"))
PY
SUBJECT="$("$PY" -c 'import json,sys; print(json.load(open(sys.argv[1]))["subject"])' "$TMPD/h.json")"
HBODY="$("$PY" -c 'import json,sys; sys.stdout.write(json.load(open(sys.argv[1]))["body"])' "$TMPD/h.json")"

if [ "$DRY" = 1 ]; then
  printf 'wrap_handover: would mail %s (from %s)\n  subject: %s\n%s\n' "$TO" "$FROM" "$SUBJECT" "$HBODY"
  exit 0
fi

OUT="$("$PY" "$HERE/lib/handover.py" write --root "$ROOT" --handover "$TMPD/h.json")"
RC=$?
printf '%s\n' "$OUT" | grep -v '^HANDOVER_WRITE=' >&2
ID="$(printf '%s\n' "$OUT" | sed -n 's/^HANDOVER_WRITE=[A-Z]* \(mail-[^ ]*\).*/\1/p' | head -1)"
if [ -n "$ID" ]; then
  echo "wrap_handover: handed to $TO ($ID)"
  [ "$RC" = 1 ] && echo "wrap_handover: 🟧 WARN — sent, but the RAG check did not find the atom yet (see above)" >&2
  [ "$RC" = 3 ] && echo "wrap_handover: 🟧 WARN — mail sent; later steps queued in state/handover_queue/ (replayed at boot/resync)" >&2
  exit 0
fi
if [ "$RC" = 3 ]; then
  echo "wrap_handover: 🟧 WARN NOT sent to $TO — gateway unreachable; queued in state/handover_queue/, replayed at boot/resync (scripts/handover.sh replay)" >&2
else
  echo "wrap_handover: NOT sent to $TO — gateway unreachable or refused (check: myai doctor). Send it by hand: mail_send to=$TO kind=request" >&2
fi
exit 1
