#!/usr/bin/env bash
# myai_home.sh — THE one resolver for the per-user myAI STATE dir (~/.myai).
#
# MYAI_HOME is the per-user STATE dir. The portable compose used to give the
# FRAMEWORK checkout (the AI repo) the same name, and some shells still export
# it (~/.zshenv on the home Mac, 2026-10-18 and again 2026-11-10: state
# files landed at the AI repo root, and `myai config get brain.remote` read
# AI/config — a DIRECTORY — and answered "not set"). A MYAI_HOME that is a
# framework checkout (scripts/lib/brain.sh + runtime/) is ignored here; the
# framework dir has its own name, MYAI_FRAMEWORK_DIR.
#
#   myai_state_home              → the state dir (no trailing slash)
#   myai_home_is_framework <dir> → rc 0 when <dir> is a framework checkout
#
# Every script resolves the state dir through myai_state_home — never a bare
# `${MYAI_HOME:-$HOME/.myai}` (gate: scripts/tests/test_myai_home_framework_guard.sh).
# Dependency-free, sourceable, bash 3.2 + `set -euo pipefail` safe.

myai_home_is_framework() {
  [ -n "${1:-}" ] && [ -f "$1/scripts/lib/brain.sh" ] && [ -d "$1/runtime" ]
}

myai_state_home() {
  local h="${MYAI_HOME:-}"
  if myai_home_is_framework "$h"; then h=""; fi
  printf '%s\n' "${h:-$HOME/.myai}"
}
