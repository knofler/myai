#!/usr/bin/env bash
# operator_names.sh — operator-specific lane/org names, kept OUT of shipped code.
#
# The framework ships neutral defaults. An operator names their own lanes and
# guarded GitHub owners in the same NOT-shipped file the setup scripts use,
# config/operator_defaults.conf (or ~/.myai/operator_defaults.conf, which
# `myai upgrade` converges from the checkout so packaged hooks see it too):
#
#   MYAI_DOORWAY_LANE=<lane>        API-billed doorway lane (default: doorway)
#   SWARM_DECIDER_LANE=<lane>       decider when config/swarm_roles.txt has no
#                                   row for this host (default: the doorway lane)
#   AI_NOTES_GUARDED_OWNERS=<a b>   GitHub owners whose repos get the AI-notes
#                                   guard like a public repo (default: none)
#   AI_NOTES_FRAMEWORK_SLUG=<o/r>   this framework's own repo (never guarded)
#   DOORWAY_BUDGET_SH=<path>        optional spend script for the doorway lane
#                                   (relative → against the framework root)
#
# Lookup, first hit wins: the environment → $MYAI_OPERATOR_DEFAULTS (=none → no
# file) → <framework root>/config/operator_defaults.conf →
# <myai state home>/operator_defaults.conf. The file is parsed, never
# sourced. Never exits, never prints on error; bash 3.2-safe; set -eu safe.

[ -n "${_OPN_LOADED:-}" ] && return 0 2>/dev/null
_OPN_LOADED=1

_OPN_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/../.." 2>/dev/null && pwd || true)"

# _opn_files → candidate files, in order
_opn_files() {
  case "${MYAI_OPERATOR_DEFAULTS:-}" in
    none) return 0 ;;
    '') ;;
    *) printf '%s\n' "$MYAI_OPERATOR_DEFAULTS"; return 0 ;;
  esac
  [ -n "$_OPN_ROOT" ] && printf '%s\n' "$_OPN_ROOT/config/operator_defaults.conf"
  local h="${MYAI_HOME:-}"
  # MYAI_HOME may point at a framework checkout (myai_home.sh rule) — not state.
  { [ -n "$h" ] && [ -f "$h/scripts/lib/brain.sh" ] && [ -d "$h/runtime" ]; } && h=""
  printf '%s\n' "${h:-$HOME/.myai}/operator_defaults.conf"
}

# _opn_file_get <file> <KEY> → value (last assignment in the file wins)
_opn_file_get() {
  [ -n "$1" ] && [ -f "$1" ] || return 1
  local line val="" found=1
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in ''|'#'*) continue ;; esac
    [ "${line%%=*}" = "$2" ] || continue
    val="${line#*=}"; val="${val%\"}"; val="${val#\"}"; found=0
  done < "$1"
  [ "$found" = 0 ] || return 1
  printf '%s' "$val"
}

# opn_get <KEY> [default]
opn_get() {
  local key="$1" def="${2:-}" v="" f
  if [ -n "${!key:-}" ]; then printf '%s\n' "${!key}"; return 0; fi
  while IFS= read -r f; do
    if v="$(_opn_file_get "$f" "$key")" && [ -n "$v" ]; then
      printf '%s\n' "$v"; return 0
    fi
  done <<EOF
$(_opn_files)
EOF
  printf '%s\n' "$def"
}

# opn_doorway → the API-billed doorway lane name (default "doorway")
opn_doorway() { opn_get MYAI_DOORWAY_LANE doorway; }

# opn_decider_fallback → decider lane when no roles row exists
opn_decider_fallback() { opn_get SWARM_DECIDER_LANE "$(opn_doorway)"; }

# opn_is_guarded_owner <owner> → 0 when listed in AI_NOTES_GUARDED_OWNERS
opn_is_guarded_owner() {
  local o g
  o="$(printf '%s' "${1:-}" | tr '[:upper:]' '[:lower:]')"
  [ -n "$o" ] || return 1
  for g in $(opn_get AI_NOTES_GUARDED_OWNERS "" | tr ',' ' '); do
    [ "$(printf '%s' "$g" | tr '[:upper:]' '[:lower:]')" = "$o" ] && return 0
  done
  return 1
}

# opn_framework_slug → owner/repo of this framework (lower-case), or empty
opn_framework_slug() { opn_get AI_NOTES_FRAMEWORK_SLUG "" | tr '[:upper:]' '[:lower:]'; }

# opn_budget_sh → absolute path of the doorway budget script, or empty
opn_budget_sh() {
  local p; p="$(opn_get DOORWAY_BUDGET_SH "")"
  [ -n "$p" ] || return 0
  # shellcheck disable=SC2088  # a literal "~/" prefix from the file, expanded by hand
  case "$p" in /*) ;; "~/"*) p="$HOME/${p#\~/}" ;; *) p="${_OPN_ROOT}/$p" ;; esac
  printf '%s\n' "$p"
}
