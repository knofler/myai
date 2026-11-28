#!/bin/bash
set +e
# Hook: Dropbox artifact-ignore enforcer
# Event: SessionStart
# Policy: AI_RULES §12 — node_modules + build artifacts + .git must NEVER sync to Dropbox.
#
# Auto-applies Dropbox's per-folder ignore flag to any node_modules/build/.git dirs
# that have (re)appeared in THIS repo (e.g. after an npm install or git clone), on every
# machine. Scoped to the current repo so it stays well under the hook timeout;
# the full Dropbox-wide sweep is the manual `scripts/dropbox_ignore_artifacts.sh --all`.
# macOS + Dropbox only; silent no-op elsewhere. Idempotent.

# host-only (Dropbox runs on the host, not in containers)
if [ -f /.dockerenv ] || [ -n "$MYAI_IN_CONTAINER" ]; then
  exit 0
fi

_FW_RES="${MYAI_LIB_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/../.." 2>/dev/null && pwd)/scripts/lib}/framework_resolve.sh"
# shellcheck source=/dev/null
[ -f "$_FW_RES" ] && . "$_FW_RES"
SCRIPT=""
if command -v fw_script >/dev/null 2>&1; then
  SCRIPT="$(fw_script dropbox_ignore_artifacts.sh 2>/dev/null || true)"
fi

if [ -n "$SCRIPT" ] && [ -x "$SCRIPT" ]; then
  "$SCRIPT" --quiet
else
  exit 0
fi
