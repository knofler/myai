#!/usr/bin/env bash
# swarm_roles_converge.sh — converge this Mac's ~/.myai/swarm/master.<host>
# from git (config/swarm_roles.txt). Run by morning_boot.sh (boot) and
# myai_upgrade.sh (`myai upgrade`), so both Macs get the roles from git and no
# per-Mac memory is relied on (operator 2026-11-20).
#
# Usage: swarm_roles_converge.sh [--check|--dry-run]
#   rc 0 converged (or nothing to do) · 20 pending (--check) · 1 refused/failed
# Env: SWARM_DIR, SWARM_ROLES_FILE, SHR_HOST (tests). bash 3.2-safe.
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
# shellcheck source=scripts/lib/swarm_master_config.sh
. "$HERE/lib/swarm_master_config.sh"
# shellcheck source=scripts/lib/swarm_host_roles.sh
. "$HERE/lib/swarm_host_roles.sh"
if [ -n "${SHR_HOST:-}" ]; then
  smc_host() { printf '%s' "$SHR_HOST" | tr '[:upper:]' '[:lower:]'; }
fi
shr_converge "${1:-}"
