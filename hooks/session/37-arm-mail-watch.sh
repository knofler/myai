#!/usr/bin/env bash
# 37-arm-mail-watch.sh — SessionStart banner that ARMS the idle mail watcher.
#
# The mail-live hook (hooks/mail-live.sh) delivers mail into a BUSY session (it
# polls on every prompt/tool call). But a session sitting IDLE at the prompt runs
# no hooks, so one lane could not wake an idle peer on the same Mac. scripts/
# mail_watch.sh closes that gap — a blocking background poll whose exit re-invokes
# the (even idle) session. This banner is the standing instruction to arm it: an
# agent must launch the watcher as a background task at session start and RE-ARM
# it every time it exits (its exit means mail arrived and was handled).
#
# The three layers, in one place:
#   • watcher  (this / scripts/mail_watch.sh) — IDLE session, blocking bg poll
#   • mail-live hook (hooks/mail-live.sh)      — BUSY session, per-activity poll
#   • tmux ping (`tell` / session_ping.sh)     — operator/agent-initiated poke
#
# THE DOORWAY DOESN'T EITHER (2026-11-20): the chat profile never arms a watcher (see
# the check below).
#
# RUNNER FIRES DON'T NEED IT: a headless runner fire works ONE queued task and
# reads its mail at claim time, then exits — there is no idle window to cover. So
# this banner is suppressed in per-task runner workspaces (ci-workspaces / git
# worktrees), exactly like hooks/session/34-collaborator-activity.sh.
#
# Silent, best-effort, always exit 0 (a banner must never break session start).
set +e

ROOT="$(git rev-parse --show-toplevel 2>/dev/null)"
[ -z "$ROOT" ] && ROOT="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/../.." 2>/dev/null && pwd)"
[ -z "$ROOT" ] && exit 0

# Suppress in per-task runner workspaces — those are short-lived headless
# sessions that read mail at claim, not idle sessions needing a watcher.
WS_ROOT="${CI_WORKSPACES:-$HOME/ci-workspaces}"
case "$ROOT" in
  "$WS_ROOT"/*) exit 0 ;;
  *"/.worktrees/"*) exit 0 ;;
esac

# THE DOORWAY NEVER ARMS A WATCHER (operator 2026-11-20): the doorway lane is
# the operator's remote chat. The mail router holds the lease and does the
# mechanical mail work; mail relayed to the doorway arrives via the mail-live
# hook on the operator's
# next prompt, which costs nothing while idle. A watcher would wake the most
# expensive context on every mail. Profile detection is inlined (same rule as
# session_profile in scripts/lib/session_registry.sh) because setup_org_dirs.sh
# copies this file on its own into ~/.myai/hooks, without scripts/lib.
_mw_prof="${MYAI_SESSION_PROFILE:-}"
if [ -z "$_mw_prof" ]; then
  case "${CLAUDE_CONFIG_DIR:-}" in */.claude-*) _mw_prof="${CLAUDE_CONFIG_DIR##*/.claude-}" ;; esac
fi
_mw_prof="$(printf '%s' "$_mw_prof" | tr '[:upper:]' '[:lower:]')"
# Doorway lane: MYAI_CHAT_PROFILE, else MYAI_DOORWAY_LANE, else the operator
# defaults file (same lookup as scripts/lib/operator_names.sh, inlined for the
# standalone copy), else "doorway".
_mw_chat="${MYAI_CHAT_PROFILE:-${MYAI_DOORWAY_LANE:-}}"
if [ -z "$_mw_chat" ]; then
  _mw_fw="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/../.." 2>/dev/null && pwd)"
  for _mw_f in "${MYAI_OPERATOR_DEFAULTS:-}" "$ROOT/config/operator_defaults.conf" "${_mw_fw:+$_mw_fw/config/operator_defaults.conf}" "$HOME/.myai/operator_defaults.conf"; do
    [ -n "$_mw_f" ] && [ "$_mw_f" != none ] && [ -f "$_mw_f" ] || continue
    _mw_chat="$(sed -n 's/^MYAI_DOORWAY_LANE="\{0,1\}\([^"]*\)"\{0,1\}$/\1/p' "$_mw_f" 2>/dev/null | tail -n 1)"
    [ -n "$_mw_chat" ] && break
  done
fi
_mw_chat="$(printf '%s' "${_mw_chat:-doorway}" | tr '[:upper:]' '[:lower:]')"
[ -n "$_mw_prof" ] && [ "$_mw_prof" = "$_mw_chat" ] && exit 0

# Resolve the watcher path strictly from the installed myai package (ADR-041).
_FW_RES="${MYAI_LIB_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/../.." 2>/dev/null && pwd)/scripts/lib}/framework_resolve.sh"
# shellcheck source=/dev/null
[ -f "$_FW_RES" ] && . "$_FW_RES"
WATCH=""
if command -v fw_script >/dev/null 2>&1; then
  WATCH="$(fw_script mail_watch.sh 2>/dev/null || true)"
fi
[ -n "$WATCH" ] && [ -f "$WATCH" ] || exit 0

# Default address set this session will watch (same derivation the watcher uses).
ADDRS=""
_srlib=""
if command -v fw_lib >/dev/null 2>&1; then _srlib="$(fw_lib session_registry.sh 2>/dev/null || true)"; fi
# shellcheck source=/dev/null
[ -n "$_srlib" ] && [ -f "$_srlib" ] && . "$_srlib" 2>/dev/null
command -v session_default_addrs >/dev/null 2>&1 && ADDRS="$(session_default_addrs "$ROOT" 2>/dev/null)"

if [ -n "${NO_COLOR:-}" ]; then B='' R='' Y=''
else B=$'\033[1m'; R=$'\033[0m'; Y=$'\033[1;33m'; fi

printf '%s\n' "${Y}╔══════════════════════════════════════════════════════════════╗${R}"
printf '%s\n' "${Y}║${R} ${B}📬 ARM MAIL WATCH (MANDATORY)${R}"
printf '%s\n' "${Y}╚══════════════════════════════════════════════════════════════╝${R}"
printf '   Run the idle mail watcher as a BACKGROUND task NOW:\n'
printf '     %sbash %s%s\n' "$B" "$WATCH" "$R"
if [ -n "$ADDRS" ] && [ "$ADDRS" != "[]" ]; then
  printf '   Watching: %s\n' "$ADDRS"
fi
printf '   • Launch it with run_in_background (timeout 2h).\n'
printf '   • When it EXITS it has printed new mail — handle it, then RE-ARM\n'
printf '     (run the watcher again in the background) on EVERY exit.\n'
printf "   • It only READS and prints — never auto-reply to a kind=result mail.\n"

exit 0
