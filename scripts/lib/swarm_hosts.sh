#!/usr/bin/env bash
# swarm_hosts.sh — the two Macs of one swarm and their daily shape (operator
# rule 2026-11-06), from config/swarm_hosts.txt:
#
#   swarm_hosts_other [host]   → the other Mac's hostname (empty when none)
#   swarm_hosts_role  [host]   → office | home | … (empty when unlisted)
#   swarm_hosts_shape [host]   → the free-text daily shape
#   swarm_hosts_addr  <host>   → mailbox address of that Mac's swarm master
#                                (<host-lc>/coordinator — answered by whichever
#                                session holds that Mac's coordinator lease)
#
# [host] defaults to `hostname -s`. SWARM_HOSTS_FILE overrides the config path
# (tests). bash 3.2-safe; no network; safe under `set -euo pipefail`.

_SH_HERE="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"

swarm_hosts_file() {
  printf '%s' "${SWARM_HOSTS_FILE:-$_SH_HERE/../../config/swarm_hosts.txt}"
}

_sh_lc() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }
_sh_me() { _sh_lc "${1:-$(hostname -s 2>/dev/null || true)}"; }

# _sh_rows → "host role shape…" lines, comments/blank lines dropped.
_sh_rows() {
  local f; f="$(swarm_hosts_file)"
  [ -f "$f" ] || return 0
  sed -e 's/#.*$//' "$f" | awk 'NF >= 2'
}

# Empty unless THIS host is listed: a Mac outside the pair has no "other Mac"
# (it must never hand its work to whichever host happens to be listed first).
swarm_hosts_other() {
  local me; me="$(_sh_me "${1:-}")"
  _sh_rows | awk -v me="$me" 'tolower($1) == me { listed = 1; next } !other { other = $1 }
    END { if (listed && other != "") print other }'
}

swarm_hosts_role() {
  local me; me="$(_sh_me "${1:-}")"
  _sh_rows | awk -v me="$me" 'tolower($1) == me { print $2; exit }'
}

swarm_hosts_shape() {
  local me; me="$(_sh_me "${1:-}")"
  _sh_rows | awk -v me="$me" 'tolower($1) == me { $1 = ""; $2 = ""; sub(/^[[:space:]]+/, ""); print; exit }'
}

swarm_hosts_addr() {
  [ -n "${1:-}" ] || return 0
  printf '%s/coordinator' "$(_sh_lc "$1")"
}
