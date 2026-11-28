#!/usr/bin/env bash
# setup_ram_guard.sh — install / remove / inspect the host RAM guard.
#
#   setup_ram_guard.sh install     copy scripts/ram_guard.sh → ~/.myai/bin, write the
#                                  launchd agent app.myai.ram-guard (every 60s), load it
#   setup_ram_guard.sh uninstall   unload + remove the agent (the script copy stays)
#   setup_ram_guard.sh status      installed? current? loaded? floor? last log line
#   --dry-run                      print what install/uninstall would do, change nothing
#
# Idempotent: install with an identical script + plist already loaded is a no-op.
# The floor (% free RAM to keep) defaults to 30 — operator 2026-11-15 ("use up to
# 70%"); override per host with RAM_GUARD_MIN_FREE=<n> at install time (written
# into the plist's EnvironmentVariables). macOS only.
#
# Env (tests): RG_BIN_DIR, RG_AGENTS_DIR, RG_LAUNCHCTL, RG_LOG.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
LABEL="app.myai.ram-guard"
SRC="$HERE/ram_guard.sh"
BIN_DIR="${RG_BIN_DIR:-$HOME/.myai/bin}"
AGENTS_DIR="${RG_AGENTS_DIR:-$HOME/Library/LaunchAgents}"
LAUNCHCTL="${RG_LAUNCHCTL:-launchctl}"
LOG="${RG_LOG:-$HOME/.myai/logs/ram-guard.log}"
DST="$BIN_DIR/ram_guard.sh"
PLIST="$AGENTS_DIR/$LABEL.plist"
MIN="${RAM_GUARD_MIN_FREE:-30}"
case "$MIN" in ''|*[!0-9]*) echo "setup_ram_guard: RAM_GUARD_MIN_FREE must be a number (got '$MIN')" >&2; exit 2 ;; esac

ACTION="${1:-status}"; DRY=0
for a in "$@"; do [ "$a" = --dry-run ] && DRY=1; done
case "$ACTION" in install|uninstall|status) ;; *) echo "usage: setup_ram_guard.sh install|uninstall|status [--dry-run]" >&2; exit 2 ;; esac

render_plist() {
  cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>/bin/bash</string><string>$DST</string></array>
  <key>EnvironmentVariables</key>
  <dict><key>RAM_GUARD_MIN_FREE</key><string>$MIN</string></dict>
  <key>StartInterval</key><integer>60</integer>
  <key>RunAtLoad</key><true/>
  <key>Nice</key><integer>10</integer>
  <key>StandardErrorPath</key><string>$(dirname "$LOG")/ram-guard.err</string>
</dict>
</plist>
EOF
}

loaded() { "$LAUNCHCTL" list "$LABEL" >/dev/null 2>&1; }
script_current() { [ -f "$DST" ] && cmp -s "$SRC" "$DST"; }
plist_current() { [ -f "$PLIST" ] && render_plist | cmp -s - "$PLIST"; }

case "$ACTION" in
  status)
    printf 'script   %s\n' "$( [ -f "$DST" ] && { script_current && echo "current ($DST)" || echo "STALE ($DST differs from scripts/ram_guard.sh)"; } || echo "missing ($DST)")"
    printf 'agent    %s\n' "$( [ -f "$PLIST" ] && { plist_current && echo "current ($PLIST)" || echo "STALE ($PLIST)"; } || echo "missing ($PLIST)")"
    printf 'loaded   %s\n' "$(loaded && echo yes || echo no)"
    fl="$( [ -f "$PLIST" ] && sed -n 's:.*<key>RAM_GUARD_MIN_FREE</key><string>\([0-9]*\)</string>.*:\1:p' "$PLIST" | head -1)" || fl=""
    printf 'floor    %s\n' "${fl:+$fl% free}${fl:-not set in the agent (the installed script default applies)}"
    printf 'last     %s\n' "$(tail -1 "$LOG" 2>/dev/null || echo "(no log yet)")"
    ;;
  install)
    if script_current && plist_current && loaded; then
      echo "ram guard: already installed + loaded (floor ${MIN}% free) — nothing to do"; exit 0
    fi
    if [ "$DRY" = 1 ]; then
      script_current || echo "would copy $SRC → $DST"
      plist_current  || echo "would write $PLIST (floor ${MIN}% free, every 60s)"
      echo "would (re)load $LABEL"; exit 0
    fi
    mkdir -p "$BIN_DIR" "$AGENTS_DIR" "$(dirname "$LOG")"
    if ! script_current; then
      [ -f "$DST" ] && cp -p "$DST" "$DST.bak-$(date +%Y%m%d%H%M%S)"
      cp "$SRC" "$DST"; chmod 755 "$DST"
    fi
    render_plist > "$PLIST"
    "$LAUNCHCTL" unload "$PLIST" 2>/dev/null || true
    "$LAUNCHCTL" load "$PLIST"
    echo "ram guard: installed $DST + $LABEL (floor ${MIN}% free, every 60s)"
    ;;
  uninstall)
    if [ ! -f "$PLIST" ] && ! loaded; then echo "ram guard: not installed — nothing to do"; exit 0; fi
    if [ "$DRY" = 1 ]; then echo "would unload + remove $PLIST"; exit 0; fi
    "$LAUNCHCTL" unload "$PLIST" 2>/dev/null || true
    rm -f "$PLIST"
    echo "ram guard: removed $LABEL ($DST kept)"
    ;;
esac
