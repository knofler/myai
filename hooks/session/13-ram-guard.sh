#!/bin/bash
# shellcheck source=/dev/null
# Fail-soft: a hook copied into a repo without scripts/lib still runs (default ~/.myai).
command -v myai_state_home >/dev/null 2>&1 \
  || { [ -f "$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)/../../scripts/lib/myai_home.sh" ] && . "$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)/../../scripts/lib/myai_home.sh"; } \
  || myai_state_home() { local h="${MYAI_HOME:-}"; { [ -n "$h" ] && [ -f "$h/scripts/lib/brain.sh" ] && [ -d "$h/runtime" ]; } && h=""; printf '%s\n' "${h:-$HOME/.myai}"; }
set +e
# Hook: app-stack RAM Ceiling Guard (2 GB default, per-host via config/stack_limits.txt)
# Event: SessionStart (runs on every `agent mode` kickoff)
#
# Sums Docker container RAM across this project's stack. Warns if total exceeds
# this host's ceiling (default 2048 MB; a bigger Mac can lift it in
# config/stack_limits.txt). Non-blocking — issues a recommendation, never aborts.
#
# Exempt a heavy-model repo by creating `.ram-exempt` at repo root.

LIMIT_MB=2048

# Docker daemon must be up — borrow the check from 03-docker-health
if ! docker info &>/dev/null; then
  exit 0
fi

ROOT=$(git rev-parse --show-toplevel 2>/dev/null || pwd)
COMPOSE_FILE="$ROOT/docker-compose.yml"

# No compose file means nothing to measure
if [ ! -f "$COMPOSE_FILE" ]; then
  exit 0
fi

# Exemption marker — projects that legitimately exceed 2 GB (e.g. local LLM)
if [ -f "$ROOT/.ram-exempt" ]; then
  echo "RAM Guard: exempt (.ram-exempt present)"
  exit 0
fi

# Per-host ceiling (config/stack_limits.txt, keyed by `hostname -s`; default
# 2048 MB). The resolver lives in scripts/lib/stack_limits.sh — the SAME map
# that sizes the gateway's mem cap — so a host that gives the gateway more
# headroom lifts this ceiling in lockstep.
#
# A managed repo carries the framework under AI/ (and a kernel repo runs this
# hook from the installed package), so the lib and the map are looked up, first
# hit wins: the repo's own scripts/lib + config (the master repo) → AI/scripts/lib
# + AI/config → the per-user map ${MYAI_HOME:-~/.myai}/stack_limits.txt (map only)
# → this hook's own install → `myai root` (the npm package). Files are never
# copied into a repo to make this work; the fleet gets the lib via the release,
# and the per-user map carries this Mac's row without putting hostnames in the
# package (seeded from the master repo's map by scripts/setup_org_dirs.sh).
# Nothing found → 2048, with a one-time notice per repo instead of silence.
# STACK_LIMITS_FILE / STACK_LIMITS_HOST / MYAI_ROOT: tests and overrides.
_HOOK_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/../.." 2>/dev/null && pwd)"
_PKG_ROOT="${MYAI_ROOT:-}"
if [ -z "$_PKG_ROOT" ] && command -v myai >/dev/null 2>&1; then
  _PKG_ROOT="$(myai root 2>/dev/null)"
fi
_USER_MAP="$(myai_state_home)/stack_limits.txt"
_LIB="" _MAP="${STACK_LIMITS_FILE:-}"
for _base in "$ROOT" "$ROOT/AI" "@user" "$_HOOK_ROOT" "$_PKG_ROOT"; do
  [ -n "$_base" ] || continue
  if [ "$_base" = "@user" ]; then
    [ -z "$_MAP" ] && [ -f "$_USER_MAP" ] && _MAP="$_USER_MAP"
    continue
  fi
  [ -z "$_LIB" ] && [ -f "$_base/scripts/lib/stack_limits.sh" ] && _LIB="$_base/scripts/lib/stack_limits.sh"
  [ -z "$_MAP" ] && [ -f "$_base/config/stack_limits.txt" ] && _MAP="$_base/config/stack_limits.txt"
done
if [ -n "$_LIB" ]; then
  # shellcheck source=/dev/null  # path resolved at runtime (repo, AI/, package)
  . "$_LIB"
  LIMIT_MB="$(resolve_stack_ceiling_mb "${_MAP:-/dev/null}" "${STACK_LIMITS_HOST:-}")"
fi
if [ -z "$_LIB" ] || [ -z "$_MAP" ]; then
  _MISSING="scripts/lib/stack_limits.sh"
  [ -n "$_LIB" ] && _MISSING="config/stack_limits.txt"
  _STAMP_DIR="$(myai_state_home)/state/ram-guard"
  _STAMP="$_STAMP_DIR/no-stack-limits.$(printf '%s' "$ROOT" | cksum | awk '{print $1}')"
  if [ ! -f "$_STAMP" ]; then
    echo "RAM Guard: ${_MISSING} not found (repo, AI/, ~/.myai, or the myai package) — using the ${LIMIT_MB} MB default ceiling. Shown once per repo."
    mkdir -p "$_STAMP_DIR" 2>/dev/null && : > "$_STAMP" 2>/dev/null
  fi
fi

# Find this project's containers from compose.
#
# `ps` reports running services from EVERY profile, not just the default set, so
# the ci-profile runner would land in this sum once it is up. That is CI infra,
# not the app stack, and it must not eat the app's 2 GB ceiling (a runner mid-job
# can reach its 4 GB mem_limit on its own). Subtract the profiled services by
# name — `--services` without a `--profile` flag lists only the default set, so
# the difference is exactly the profiled ones.
ALL_RUNNING=$(docker compose -f "$COMPOSE_FILE" ps --format '{{.Name}}' 2>/dev/null)
DEFAULT_SERVICES=$(docker compose -f "$COMPOSE_FILE" config --services 2>/dev/null) || DEFAULT_SERVICES=""
ALL_SERVICES=$(docker compose -f "$COMPOSE_FILE" --profile '*' config --services 2>/dev/null) || ALL_SERVICES=""

PROJECT_CONTAINERS=""
while IFS= read -r CNAME; do
  [ -z "$CNAME" ] && continue
  # Map container -> its compose service, then drop ONLY genuinely profiled ones.
  #
  # Identify the profiled set POSITIVELY: a service present in the all-profiles
  # listing but absent from the default listing. Testing "not in DEFAULT_SERVICES"
  # alone cannot tell a profiled service from one that was renamed or deleted out
  # of the compose file, and silently dropped the latter's RAM from the sum.
  #
  # Every uncertain case COUNTS the container: either listing empty (config failed,
  # or all services are profiled), an unresolvable service label, or a service in
  # neither listing. Over-reporting RAM is recoverable; silently disabling the
  # ceiling guard is not. -F because service names are literals, not patterns.
  SVC=$(docker inspect "$CNAME" -f '{{index .Config.Labels "com.docker.compose.service"}}' 2>/dev/null)
  if [ -n "$DEFAULT_SERVICES" ] && [ -n "$ALL_SERVICES" ] && [ -n "$SVC" ] \
     && printf '%s\n' "$ALL_SERVICES"     | grep -Fqx "$SVC" \
     && ! printf '%s\n' "$DEFAULT_SERVICES" | grep -Fqx "$SVC"; then
    continue
  fi
  PROJECT_CONTAINERS="${PROJECT_CONTAINERS}${CNAME}"$'\n'
done <<< "$ALL_RUNNING"

# normalize_mb <docker-stats-MemUsage-first-field> — e.g. "256.4MiB" -> "256"
normalize_mb() {
  awk -v s="$1" 'BEGIN{
    n=s+0;
    if (s ~ /GiB/ || s ~ /GB/) n=n*1024;
    else if (s ~ /KiB/ || s ~ /kB/ || s ~ /KB/) n=n/1024;
    printf "%.0f", n;
  }'
}

if [ -z "${PROJECT_CONTAINERS//[$'\n\t ']/}" ]; then
  PROJECT_CONTAINERS=""
fi

# Sum MemUsage across this project's compose containers
TOTAL_MB=0
DETAIL=""
while IFS= read -r CNAME; do
  [ -z "$CNAME" ] && continue
  # docker stats output like: "256.4MiB / 7.652GiB"
  STAT=$(docker stats --no-stream --format '{{.MemUsage}}' "$CNAME" 2>/dev/null | awk '{print $1}')
  [ -z "$STAT" ] && continue
  CONTAINER_MB=$(normalize_mb "$STAT")
  [ -z "$CONTAINER_MB" ] && continue
  TOTAL_MB=$((TOTAL_MB + CONTAINER_MB))
  DETAIL="${DETAIL}  - ${CNAME}: ${CONTAINER_MB} MB"$'\n'
done <<< "$PROJECT_CONTAINERS"

# Ad-hoc containers bind-mounting this repo (task-6cd9d9c4) — e.g. the
# throwaway `docker run --rm ... node:22` containers scripts/local-ci.sh
# shells out to. These carry no compose service label at all, so the
# accounting above never sees them: a coverage-gate container was observed at
# 626 MiB / 450% CPU while this hook reported "403 MB / 2048 MB (under
# ceiling)" — the ceiling was silently bypassed. Detected positively (no
# compose-service label AND a bind mount Source under this repo root), never
# by name, so it can't be dodged by an unnamed/auto-named container. A
# compose-managed container (default OR profiled, e.g. the ci-profile
# gh-runner) always carries the service label and is skipped here — profiled
# services stay deliberately excluded from the app-stack ceiling either way.
while IFS= read -r CID; do
  [ -z "$CID" ] && continue
  SVC=$(docker inspect "$CID" -f '{{index .Config.Labels "com.docker.compose.service"}}' 2>/dev/null)
  [ -n "$SVC" ] && continue
  MOUNTS=$(docker inspect "$CID" -f '{{range .Mounts}}{{.Source}}{{"\n"}}{{end}}' 2>/dev/null)
  printf '%s\n' "$MOUNTS" | grep -Fq "$ROOT" || continue
  CNAME=$(docker inspect "$CID" -f '{{.Name}}' 2>/dev/null | sed 's#^/##')
  [ -z "$CNAME" ] && CNAME="$CID"
  STAT=$(docker stats --no-stream --format '{{.MemUsage}}' "$CID" 2>/dev/null | awk '{print $1}')
  [ -z "$STAT" ] && continue
  CONTAINER_MB=$(normalize_mb "$STAT")
  [ -z "$CONTAINER_MB" ] && continue
  TOTAL_MB=$((TOTAL_MB + CONTAINER_MB))
  DETAIL="${DETAIL}  - ${CNAME} (ad-hoc, bind-mounts repo): ${CONTAINER_MB} MB"$'\n'
done <<< "$(docker ps -q 2>/dev/null)"

if [ "$TOTAL_MB" -eq 0 ]; then
  exit 0
fi

if [ "$TOTAL_MB" -gt "$LIMIT_MB" ]; then
  echo "⚠️  RAM Guard: ${TOTAL_MB} MB used — OVER ${LIMIT_MB} MB ceiling"
  echo "$DETAIL" | head -10
  echo "  Fix: add mem_limit (e.g. 1g / 512m) to services in docker-compose.yml"
  echo "  Or:  touch .ram-exempt   # if heavy-model repo (Ollama, etc.)"
else
  echo "RAM Guard: ${TOTAL_MB} MB / ${LIMIT_MB} MB (under ceiling)"
fi

exit 0
