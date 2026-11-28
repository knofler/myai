#!/usr/bin/env bash
# 39-session-checkin.sh — SessionStart: the MANDATORY boot check (operator
# directive 2026-11-02). Runs scripts/session_checkin.sh, which proves GATEWAY
# (healthy + DB writable), MAIL (a real send+ack round trip to
# <host>/coordinator, kind=checkin) and BRAIN (brain_status answers), prints
# one 🟩/🟧/🟥 line each, and a loud banner naming the RUNBOOK mode on any 🟥.
# The checkin mail is the roll-call record doorway reads
# (session_checkin.sh list / rollcall).
#
# Registered in this repo's .claude/settings.json AND per profile by
# setup_org_dirs.sh (a wrapper that execs THIS file in the framework checkout,
# so it fires in every repo). Warn-only; ≤ ~5 s even with the gateway down
# (each call capped at 1 s). Skipped in runner fires (they report at claim)
# and with SESSION_CHECKIN=0.
set +e

[ "${MYAI_RUNNER_FIRE:-0}" = 1 ] && exit 0
[ "${SESSION_CHECKIN:-1}" = 0 ] && exit 0

HERE="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
_FW_RES="${MYAI_LIB_DIR:-$HERE/../../scripts/lib}/framework_resolve.sh"
# shellcheck source=/dev/null
[ -f "$_FW_RES" ] && . "$_FW_RES"
CHK=""
if command -v fw_script >/dev/null 2>&1; then
  CHK="$(fw_script session_checkin.sh 2>/dev/null || true)"
elif [ -f "$HERE/../../scripts/session_checkin.sh" ]; then
  CHK="$HERE/../../scripts/session_checkin.sh"
fi
[ -n "$CHK" ] || exit 0

bash "$CHK" run --agent "${CHECKIN_AGENT:-claude}" 2>/dev/null
exit 0
