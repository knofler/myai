#!/usr/bin/env bash
set +e
# Hook: Usage Guard — Initialize session metrics
# Event: SessionStart
# Creates state/.session-metrics with start time, zero counters, config values
# Tracks session capacity to trigger proactive wrap-up before hitting API limits

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT=$(git rev-parse --show-toplevel 2>/dev/null || pwd)

# Find state dir (master repo: state/, managed project: AI/state/)
STATE_DIR=""
if [[ -d "$ROOT/state" ]]; then
  STATE_DIR="$ROOT/state"
elif [[ -d "$ROOT/AI/state" ]]; then
  STATE_DIR="$ROOT/AI/state"
else
  exit 0
fi

# Per-machine-scoped path (task-d4c32377, 2026-08-31): this file is rewritten
# wholesale at every SessionStart. Two machines' Dropbox-synced session
# starts within the same propagation window used to race this exact write —
# see scripts/lib/local_state.sh for the full root-cause writeup.
local_state_path() { printf '%s' "$1"; }  # fallback if lib below is missing
_HOOK_PKG="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/../.." 2>/dev/null && pwd)"
_FW_RES="${MYAI_LIB_DIR:-$_HOOK_PKG/scripts/lib}/framework_resolve.sh"
# shellcheck source=/dev/null
[ -f "$_FW_RES" ] && . "$_FW_RES"
LOCAL_STATE_LIB=""
if command -v fw_lib >/dev/null 2>&1; then
  LOCAL_STATE_LIB="$(fw_lib local_state.sh 2>/dev/null || true)"
elif [ -f "$_HOOK_PKG/scripts/lib/local_state.sh" ]; then
  LOCAL_STATE_LIB="$_HOOK_PKG/scripts/lib/local_state.sh"
fi
# shellcheck source=/dev/null
[ -n "$LOCAL_STATE_LIB" ] && [ -f "$LOCAL_STATE_LIB" ] && . "$LOCAL_STATE_LIB"
METRICS_FILE="$(local_state_path "$STATE_DIR/.session-metrics")"

# Find config: per-repo override at $ROOT/config/session-limits.json, else installed myai package
CONFIG_FILE=""
if [[ -f "$ROOT/config/session-limits.json" ]]; then
  CONFIG_FILE="$ROOT/config/session-limits.json"
elif command -v fw_config >/dev/null 2>&1; then
  CONFIG_FILE="$(fw_config session-limits.json 2>/dev/null || true)"
fi

# Read configured limits (defaults if no config or no jq)
DURATION=240
MAX_ACTIONS=300
if [[ -n "$CONFIG_FILE" ]] && command -v jq &>/dev/null; then
  DURATION=$(jq -r '.session_duration_minutes // 240' "$CONFIG_FILE")
  MAX_ACTIONS=$(jq -r '.max_weighted_actions // 300' "$CONFIG_FILE")
fi

NOW_ISO=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
NOW_EPOCH=$(date +%s)
EXPIRES_EPOCH=$(( NOW_EPOCH + (DURATION * 60) ))

# macOS date -r vs Linux date -d
EXPIRES_ISO=$(date -u -r "$EXPIRES_EPOCH" +"%Y-%m-%dT%H:%M:%SZ" 2>/dev/null || date -u -d "@$EXPIRES_EPOCH" +"%Y-%m-%dT%H:%M:%SZ" 2>/dev/null || echo "unknown")

cat > "$METRICS_FILE" <<EOF
started=$NOW_ISO
started_epoch=$NOW_EPOCH
expires=$EXPIRES_ISO
expires_epoch=$EXPIRES_EPOCH
duration_minutes=$DURATION
max_weighted_actions=$MAX_ACTIONS
action_count=0
weighted_actions=0.0
warnings_sent=
EOF

echo "Usage Guard: active — ${DURATION}m session budget, ${MAX_ACTIONS} action budget"

exit 0
