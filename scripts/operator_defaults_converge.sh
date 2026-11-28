#!/usr/bin/env bash
# operator_defaults_converge.sh — copy the checkout's config/operator_defaults.conf
# (operator lane/org names; tracked, never shipped in the npm package) to the
# myai state home, so hooks run from the package or from another repo resolve
# the same names as the checkout (scripts/lib/operator_names.sh lookup order).
# Without it the doorway lane falls back to "doorway" and AI_NOTES_GUARDED_OWNERS
# to none — which would drop the AI-notes guard for those owners (AI_RULES §22).
#
# Usage: operator_defaults_converge.sh [--check|--dry-run]
#   rc 0 converged / nothing to do / dry-run · 20 pending (--check) · 1 failed
# Env: OPN_SRC (source file), OPN_DEST_DIR (default: $MYAI_HOME state dir or
# ~/.myai). The file is copied verbatim; it holds names, never secrets.
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
SRC="${OPN_SRC:-$HERE/../config/operator_defaults.conf}"
DEST_DIR="${OPN_DEST_DIR:-}"
if [ -z "$DEST_DIR" ]; then
  DEST_DIR="${MYAI_HOME:-}"
  # MYAI_HOME may point at a framework checkout (myai_home.sh rule) — not state.
  { [ -n "$DEST_DIR" ] && [ -f "$DEST_DIR/scripts/lib/brain.sh" ] && [ -d "$DEST_DIR/runtime" ]; } && DEST_DIR=""
  DEST_DIR="${DEST_DIR:-$HOME/.myai}"
fi
DEST="$DEST_DIR/operator_defaults.conf"
MODE="${1:-}"

if [ ! -f "$SRC" ]; then
  echo "operator defaults: no config/operator_defaults.conf in this checkout — nothing to converge"
  exit 0
fi
if [ -f "$DEST" ] && cmp -s "$SRC" "$DEST"; then
  echo "operator defaults: $DEST matches the checkout"
  exit 0
fi
case "$MODE" in
  --check)
    if [ -f "$DEST" ]; then echo "operator defaults: $DEST differs from the checkout — run without --check"
    else echo "operator defaults: $DEST missing — run without --check"; fi
    exit 20 ;;
  --dry-run)
    echo "operator defaults: would converge $DEST from the checkout"
    exit 0 ;;
  '') ;;
  *) echo "usage: operator_defaults_converge.sh [--check|--dry-run]" >&2; exit 1 ;;
esac
mkdir -p "$DEST_DIR" || { echo "operator defaults: cannot create $DEST_DIR"; exit 1; }
tmp="$DEST.tmp.$$"
if cp "$SRC" "$tmp" && mv -f "$tmp" "$DEST"; then
  echo "operator defaults: converged $DEST from the checkout"
  exit 0
fi
rm -f "$tmp"
echo "operator defaults: copy to $DEST failed"
exit 1
