#!/usr/bin/env bash
# scripts/lib/framework_resolve.sh — Resolve framework assets strictly from the
# installed `ai-management` (`myai`) package (ADR-041).
#
# Resolution order (zero per-repo AI/ fallback, zero master checkout fallback):
#   1. $MYAI_TEST_PKG_ROOT (hermetic test override)
#   2. $MYAI_PKG_ROOT      (exported by `myai hook`)
#   3. Package root relative to this file (BASH_SOURCE[0]/../..)
#
# Bash 3.2 safe, `set -u` safe. Source-only library.

fw_pkg_root() {
  local root="" self_dir=""
  if [ -n "${MYAI_TEST_PKG_ROOT:-}" ]; then
    root="$MYAI_TEST_PKG_ROOT"
  elif [ -n "${MYAI_PKG_ROOT:-}" ]; then
    root="$MYAI_PKG_ROOT"
  else
    self_dir="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd)"
    if [ -n "$self_dir" ]; then
      root="$(cd "$self_dir/../.." 2>/dev/null && pwd)"
    fi
  fi
  [ -n "$root" ] && [ -d "$root" ] || return 1
  printf '%s\n' "$root"
}

fw_lib() {
  local name="${1:-}" root="" p=""
  [ -n "$name" ] || return 1
  root="$(fw_pkg_root)" || return 1
  p="$root/scripts/lib/$name"
  [ -f "$p" ] || return 1
  printf '%s\n' "$p"
}

fw_script() {
  local name="${1:-}" root="" p=""
  [ -n "$name" ] || return 1
  root="$(fw_pkg_root)" || return 1
  p="$root/scripts/$name"
  [ -f "$p" ] || return 1
  printf '%s\n' "$p"
}

fw_config() {
  local name="${1:-}" root="" p=""
  [ -n "$name" ] || return 1
  root="$(fw_pkg_root)" || return 1
  p="$root/config/$name"
  [ -f "$p" ] || return 1
  printf '%s\n' "$p"
}
