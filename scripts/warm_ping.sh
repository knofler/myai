#!/bin/sh
# warm_ping.sh — token-free keep-warm pinger (mail-41121d22 Job 2, 2026-11-26).
#
# SignDoc (signdoc.bluegreyboxes.com) cold-starts slowly; a plain GET every
# 5 minutes keeps it warm. No model call, no accounts, no deploy — just curl.
# Runs as the `warm` service in myAI's compose (default profile, 16m), but is
# plain POSIX sh so launchd or a shell can run it too.
#
#   warm_ping.sh            # loop forever
#   warm_ping.sh --once     # one pass over the list, exit 0 (1 if any URL failed)
#   warm_ping.sh health     # exit 0 if the last pass is younger than 3 intervals
#
# URLs: one per line in $WARM_URLS_FILE (default config/warm_urls.txt);
# '#' comments and blank lines are skipped. Only GET; the body is discarded.
# Env: WARM_URLS_FILE, WARM_PING_INTERVAL (s, default 300), WARM_PING_TIMEOUT
# (s, default 30), WARM_STAMP (last-pass stamp file, default /tmp/warm_ping.last).
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
URLS="${WARM_URLS_FILE:-$HERE/../config/warm_urls.txt}"
INTERVAL="${WARM_PING_INTERVAL:-300}"
TIMEOUT="${WARM_PING_TIMEOUT:-30}"
STAMP="${WARM_STAMP:-/tmp/warm_ping.last}"

ts() { date -u +%Y-%m-%dT%H:%M:%SZ; }

urls() {
  [ -f "$URLS" ] || { echo "$(ts) warm: no url list at $URLS" >&2; return 1; }
  sed -e 's/#.*$//' -e 's/[[:space:]]*$//' -e 's/^[[:space:]]*//' "$URLS" | grep -v '^$'
}

pass() {
  list="$(urls)" || return 1
  rc=0
  for u in $list; do
    out="$(curl -sS -o /dev/null -L --max-time "$TIMEOUT" \
             -A 'myai-warm-ping/1' -w '%{http_code} %{time_total}' "$u" 2>&1)"
    code="${out%% *}"
    case "$code" in
      2??|3??) echo "$(ts) warm: $u $out" ;;
      *)       echo "$(ts) warm: FAIL $u $out"; rc=1 ;;
    esac
  done
  date +%s > "$STAMP" 2>/dev/null || true
  return $rc
}

case "${1:-}" in
  --once) pass; exit $? ;;
  health)
    [ -f "$STAMP" ] || exit 1
    age=$(( $(date +%s) - $(cat "$STAMP") ))
    [ "$age" -lt $(( INTERVAL * 3 )) ]; exit $? ;;
  "") ;;
  *) echo "usage: warm_ping.sh [--once|health]" >&2; exit 2 ;;
esac

echo "$(ts) warm: every ${INTERVAL}s over $URLS"
while :; do
  pass || true
  sleep "$INTERVAL"
done
