#!/usr/bin/env bash
# handover.sh — CLI for the verified wrap handover (scripts/lib/handover.py).
#
#   handover.sh build --host H --other O [--lane L] [--role R] [--notes FILE]   JSON on stdout
#   handover.sh write --handover FILE        mail_send → handoff_write → brain_commit → memory_store,
#                                            then memory_reindex + memory_search; gateway down → queue
#   handover.sh replay                       replay state/handover_queue/*.json (boot / resync)
#   handover.sh reverify [--host H --other O] [--no-ack]   (default: this Mac + swarm_hosts peer)   boot block "## HANDOVER (re-verified …)"
#   handover.sh gateway-check                GATEWAY_ACCESS=OK|WARN|RED …
#
# --root defaults to this repo. The gateway token comes from lib/gateway.sh.
# Exit codes are the subcommand's (see lib/handover.py).
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
ROOT="${HANDOVER_ROOT:-$(cd "$HERE/.." && pwd)}"
PY=/usr/bin/python3; [ -x "$PY" ] || PY=python3
if [ -z "${GATEWAY_LOCAL_TOKEN:-}" ] && [ -f "$HERE/lib/gateway.sh" ]; then
  # shellcheck source=scripts/lib/gateway.sh
  MYAI_ENV_FILE="${MYAI_ENV_FILE:-$ROOT/.env}" . "$HERE/lib/gateway.sh"
fi
export GATEWAY_LOCAL_TOKEN="${GATEWAY_LOCAL_TOKEN:-}"
cmd="${1:-}"
[ -n "$cmd" ] || { grep '^#' "$0" | sed 's/^# \{0,1\}//'; exit 2; }
shift
case "$cmd" in
  build|write|replay) exec "$PY" "$HERE/lib/handover.py" "$cmd" --root "$ROOT" "$@" ;;
  reverify)
    # Default --host/--other from config/swarm_hosts.txt so a bare `handover.sh reverify` works.
    case " $* " in
      *" --host "*) ;;
      *) # shellcheck source=scripts/lib/swarm_hosts.sh
         . "$HERE/lib/swarm_hosts.sh"
         _h="${BOOT_HOST_OVERRIDE:-$(hostname -s 2>/dev/null || hostname)}"
         _o="$(swarm_hosts_other "$_h")"
         [ -n "$_o" ] || { echo "handover.sh: no other Mac listed for $_h in config/swarm_hosts.txt" >&2; exit 2; }
         set -- --host "$_h" --other "$_o" "$@" ;;
    esac
    exec "$PY" "$HERE/lib/handover.py" reverify "$@" ;;
  gateway-check) exec "$PY" "$HERE/lib/handover.py" "$cmd" "$@" ;;
  -h|--help) grep '^#' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
  *) echo "handover.sh: unknown subcommand: $cmd" >&2; exit 2 ;;
esac
