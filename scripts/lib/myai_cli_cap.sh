#!/usr/bin/env bash
# myai_cli_cap.sh — does the installed `myai` CLI have the `hook` subcommand?
# (mail-2950239b, 2026-11-25). Same test the .claude/settings.json shims use:
# grep the resolved CLI file for the `myai-cap:hook` marker — no node start.
#
#   myai_cli_cap_status   → prints one of: ok <file> | lacks <file> | missing
#                           always exit 0 (safe under set -e)
#   myai_cli_cap_fix      → prints the one-line fix for "lacks"/"missing"
#
# Test seam: MYAI_CLI_CAP_BIN=<path> overrides `command -v myai`
# (set it to an empty-but-defined value via MYAI_CLI_CAP_BIN=none for "missing").

myai_cli_cap_status() {
    local m r
    if [ -n "${MYAI_CLI_CAP_BIN:-}" ]; then
        m="$MYAI_CLI_CAP_BIN"
        [ "$m" = none ] && m=
    else
        m="$(command -v myai 2>/dev/null || true)"
    fi
    if [ -z "$m" ] || [ ! -e "$m" ]; then
        echo missing
        return 0
    fi
    r="$(readlink -f "$m" 2>/dev/null || printf '%s' "$m")"
    if grep -q 'myai-cap:hook' "$r" 2>/dev/null; then
        echo "ok $r"
    else
        echo "lacks $r"
    fi
    return 0
}

myai_cli_cap_fix() {
    local repo="${1:-}"
    if [ -n "$repo" ] && [ -f "$repo/bin/myai.cjs" ]; then
        printf 'npm i -g ai-management@latest (once a release carries the hook command) — or now: ln -sf %s/bin/myai.cjs ~/.local/bin/myai\n' "$repo"
    else
        printf 'npm i -g ai-management@latest\n'
    fi
}
