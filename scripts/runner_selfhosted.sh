#!/usr/bin/env bash
# runner_selfhosted.sh — manage this host's self-hosted GitHub Actions runners.
#
# WHY: GitHub-hosted minutes on a private repo are metered; self-hosted runners
# consume ZERO billable minutes. Every repo outside an exempt org (config/hosted_runner_orgs.txt) runs CI here
# (CLAUDE.md rule 9 / AI_RULES §21).
#
# ONE PROJECT, N RUNNERS: every runner, for every repo, is a service named for
# its app — gh-runner-<app>, gh-runner-<app>-2, … (operator order 2026-11-27;
# generated into docker-compose.override.yml by scripts/gen_runner_services.sh) — in
# compose project `myai`, never its own project or a compose file Compose does
# not merge into myai (a runner defined there is an orphan of myai, and `down --remove-orphans`
# destroys it). Which runners this host runs: ~/.myai/runners/slots.<host>
# (scripts/lib/runner_slots.sh). Every compose call targets ONE runner service;
# nothing here ever runs a project-wide up or down.
#
# Usage:
#   runner_selfhosted.sh up [owner/repo] [--count N | --instance N]
#        start (and register, if new) instances 1..N of that repo's runner.
#        N: --count, else config/gh_runners.txt for this host, else what runs
#        now, else 1. --instance N starts ONLY that one (e.g. add instance 2
#        beside a pre-slot instance 1 that has not been migrated yet). A running
#        instance is never recreated. Then rebalance.
#   runner_selfhosted.sh up --all        bring up EVERY repo configured for this
#        host in config/gh_runners.txt (each at its own configured count),
#        skipping any marked `stopped`. One command for the whole host.
#   runner_selfhosted.sh up --repos a/b,c/d   same, for an explicit list (each at
#        its configured count). --all/--repos reject --count/--instance.
#   runner_selfhosted.sh status [owner/repo]   containers + GitHub online/busy
#   runner_selfhosted.sh check                 one OK/WARN line per runner (boot)
#   runner_selfhosted.sh list                  the runner table (service, repo, …)
#   runner_selfhosted.sh audit                 FAIL per runner container outside
#        project myai or under a numbered service (health_check gate)
#   runner_selfhosted.sh rename [--dry-run] [--timeout SECONDS]
#        move numbered-slot runners (gh-runner-7 …) to their app service
#        (gh-runner-<app>[-N]) on the SAME volume — no re-registration: drain,
#        wait idle, stop + remove the old container, start the app service,
#        wait for Online, restore the labels. A runner stopped by choice is
#        only re-created (not started).
#   runner_selfhosted.sh logs [owner/repo] [--instance N]
#   runner_selfhosted.sh down [owner/repo] [--instance N]   stop (registration kept)
#   runner_selfhosted.sh reset [owner/repo] [--instance N]  deregister + wipe volume
#   runner_selfhosted.sh rebalance             re-split the host budget (docker update)
#   runner_selfhosted.sh migrate [--dry-run] [--timeout SECONDS]
#        move pre-slot runners (service `gh-runner`, any project) to app services
#        WITHOUT re-registering: drain (labels → myai-draining, restored by a
#        trap), wait until GitHub says busy=false, stop the old container, start
#        the slot on the SAME volume, wait for Online, restore the labels, then
#        remove the old container. Any failure rolls back.
#   runner_selfhosted.sh drain [owner/repo] [--instance N] | --all  [--wait] [--timeout S]
#        take runners out of rotation BEFORE a Docker/host restart: every custom
#        label (myai-local, myai-big, …) is replaced by myai-draining, so no
#        workflow matches them and GitHub assigns them nothing new; a running job
#        finishes. The labels are saved in ~/.myai/runners/drained.<host>; a
#        second drain keeps the saved originals. --wait polls until every drained
#        runner is idle (rc 1 at --timeout, labels stay drained).
#   runner_selfhosted.sh undrain [owner/repo] [--instance N] | --all
#        put the saved labels back without touching containers. `up` does the
#        same for every runner it brings up (already running or freshly started).
#
# Default repo: this checkout's origin. Sizing: config/gh_runner_mem.txt is the
# host's TOTAL runner budget, split by weight (config/gh_runners.txt).
#
# SAFETY: only point a self-hosted runner at a repo you control — on a PUBLIC
# repo a forked PR could execute untrusted code on this machine.
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
# SELF-COPY GUARD: the long verbs run from a private copy of this file. bash
# reads a script incrementally, so an edit to it during a run corrupts the run
# (2026-10-22: a migrate died with "unexpected EOF" while the file was edited).
if [ -z "${RS_SELF_COPY:-}" ]; then
  case "${1:-}" in
    up|migrate|rename|reset|down|rebalance|drain|undrain)
      _rs_copy="$(mktemp "${TMPDIR:-/tmp}/runner_selfhosted.XXXXXX")" \
        && cp "$0" "$_rs_copy" \
        && RS_SELF_COPY="$_rs_copy" RS_HERE="$HERE" RS_SELF="$0" exec bash "$_rs_copy" "$@"
      ;;
  esac
fi
HERE="${RS_HERE:-$HERE}"
SELF="${RS_SELF:-$0}"   # the real path, for messages (under the guard $0 is the copy)
ROOT="$(cd "$HERE/.." && pwd)"
COMPOSE_FILE="${RUNNER_COMPOSE_FILE:-$ROOT/docker-compose.override.yml}"
PROJECT="myai"
# shellcheck source=/dev/null
. "$HERE/lib/runner_mem.sh"
# shellcheck source=/dev/null
. "$HERE/lib/runner_slots.sh"

ONLINE_WAIT="${RUNNER_ONLINE_WAIT:-90}"
# A migrated runner reuses its registration, so GitHub holds the old
# container's session for a few minutes ("A session for this runner already
# exists … Conflict. Retrying until reconnected") before the new one connects.
MIGRATE_ONLINE_WAIT="${RUNNER_MIGRATE_ONLINE_WAIT:-600}"
POLL="${RUNNER_POLL:-2}"
DRAIN_POLL="${RUNNER_DRAIN_POLL:-15}"
DRAIN_LABEL="myai-draining"
DEFAULT_LABELS="self-hosted,linux,ARM64,myai-local"

die() { echo "FATAL: $*" >&2; exit 1; }

# need_compose_env — compose interpolates the WHOLE file on every call (the app
# services carry mandatory vars + env_file .env), so with no .env beside it
# every slot call fails. Fail fast, once, before touching any runner — a
# worktree without .env is a normal state (2026-10-22: a migrate from one
# rolled back runner by runner instead).
need_compose_env() {
  local envf
  envf="$(dirname "$COMPOSE_FILE")/.env"
  [ -f "$envf" ] && return 0
  die "no .env next to $COMPOSE_FILE — docker compose cannot load that file without it. In a worktree, link the main checkout's: ln -s <main checkout>/.env $envf"
}

# ── args ─────────────────────────────────────────────────────────────────────
VERB="${1:-status}"; [ $# -gt 0 ] && shift
REPO_ARG=""; COUNT=""; INSTANCE=""; DRY=0; ALL=0; WAIT=0; REPOS_LIST=""; DRAIN_TIMEOUT="${RUNNER_DRAIN_TIMEOUT:-3600}"
while [ $# -gt 0 ]; do
  case "$1" in
    --count) [ $# -ge 2 ] || die "--count needs a number"; COUNT="$2"; shift 2 ;;
    --instance) [ $# -ge 2 ] || die "--instance needs a number"; INSTANCE="$2"; shift 2 ;;
    --timeout) [ $# -ge 2 ] || die "--timeout needs seconds"; DRAIN_TIMEOUT="$2"; shift 2 ;;
    --all) ALL=1; shift ;;
    --repos) [ $# -ge 2 ] || die "--repos needs a comma/space list"; REPOS_LIST="$2"; shift 2 ;;
    --dry-run) DRY=1; shift ;;
    --wait) WAIT=1; shift ;;
    -*) die "unknown flag $1" ;;
    *) REPO_ARG="$1"; shift ;;
  esac
done
for v in "$COUNT" "$INSTANCE" "$DRAIN_TIMEOUT"; do
  case "$v" in ''|*[!0-9]*) [ -z "$v" ] || die "not a number: $v" ;; esac
done

# owner/repo from a slug or clone URL.
norm_slug() {
  local s="$1"
  case "$s" in
    https://github.com/*) s="${s#https://github.com/}" ;;
    git@github.com:*)     s="${s#git@github.com:}" ;;
  esac
  s="${s%.git}"; printf '%s' "${s%/}"
}
default_slug() { norm_slug "$(git -C "$ROOT" remote get-url origin 2>/dev/null)"; }
SLUG="$(norm_slug "${REPO_ARG:-$(default_slug)}")"
# up --all / up --repos operate on a list, not this checkout's origin.
if [ "$VERB" = up ] && { [ "$ALL" = 1 ] || [ -n "$REPOS_LIST" ]; }; then :
elif { [ "$VERB" = drain ] || [ "$VERB" = undrain ]; } && [ "$ALL" = 1 ]; then :
else
  case "$VERB" in check|list|audit|rebalance|migrate|rename|help|-h|--help) ;;
    *) case "$SLUG" in */*) ;; *) die "no repo: pass owner/repo (origin of $ROOT not found)" ;; esac ;;
  esac
fi

# ── touchpoints ──────────────────────────────────────────────────────────────
need_gh() {
  command -v gh >/dev/null 2>&1 || die "gh CLI not found"
  gh auth status >/dev/null 2>&1 || die "gh not authenticated (run: gh auth login)"
}
# gh_runners <slug> → "<id>\t<name>\t<status>\t<busy>\t<custom,labels>" per runner.
gh_runners() {
  gh api --paginate "repos/$1/actions/runners" \
    --jq '.runners[] | [(.id|tostring), .name, .status, (.busy|tostring), ([.labels[] | select(.type=="custom") | .name] | join(","))] | @tsv' 2>/dev/null
}
gh_runner() { gh_runners "$1" | awk -F'\t' -v n="$2" '$2 == n { print; exit }'; }
mint_token() { gh api -X POST "repos/$1/actions/runners/registration-token" --jq .token 2>/dev/null; }
# gh_set_labels <slug> <id> <comma,custom,labels> — replace the custom labels
# (empty → remove them all).
gh_set_labels() {
  if [ -z "$3" ]; then
    gh api -X DELETE "repos/$1/actions/runners/$2/labels" >/dev/null 2>&1
  else
    printf '%s' "$3" | /usr/bin/python3 -c 'import json,sys; print(json.dumps({"labels": [l for l in sys.stdin.read().split(",") if l]}))' \
      | gh api -X PUT "repos/$1/actions/runners/$2/labels" --input - >/dev/null 2>&1
  fi
}
container_running() { docker ps --filter "name=^/$1\$" --format '{{.Names}}' 2>/dev/null | grep -qx "$1"; }
container_exists()  { docker ps -a --filter "name=^/$1\$" --format '{{.Names}}' 2>/dev/null | grep -qx "$1"; }
# vol_runner_name <volume> → the agentName registered in that volume ("" if none).
vol_runner_name() {
  docker run --rm -v "$1:/c" alpine:3 \
    sh -c 'sed -n "s/.*\"agentName\": *\"\([^\"]*\)\".*/\1/p" /c/.runner 2>/dev/null' 2>/dev/null | tr -d '\r'
}
wait_seconds() { sleep "$1"; }

# slot_env <service> [token] [labels] — export that runner's GH_RUNNER_<KEY>_*
# values (gh-runner-llm-2 → GH_RUNNER_LLM_2_*) from its state row and budget share.
slot_env() {
  local s="$1" k share
  k="$(rs_env_key "$s")"
  share="$(rs_share "$s")"
  export "GH_RUNNER_${k}_CONTAINER=$(rs_field "$s" 4)"
  export "GH_RUNNER_${k}_VOLUME=$(rs_field "$s" 5)"
  export "GH_RUNNER_${k}_NAME=$(rs_field "$s" 6)"
  export "GH_RUNNER_${k}_REPO_URL=https://github.com/$(rs_field "$s" 2)"
  export "GH_RUNNER_${k}_TOKEN=${2:-}"
  export "GH_RUNNER_${k}_LABELS=${3:-$DEFAULT_LABELS}"
  export "GH_RUNNER_${k}_MEM=$(printf '%s' "$share" | cut -f1)"
  export "GH_RUNNER_${k}_CPUS=$(printf '%s' "$share" | cut -f2)"
}
# dc_slot <service> <compose verb…> — compose scoped to project myai + ONE runner service.
dc_slot() {
  local s="$1"; shift
  COMPOSE_IGNORE_ORPHANS=1 docker compose -p "$PROJECT" -f "$COMPOSE_FILE" --profile "$s" "$@" "$s"
}
# compose_has <service> → 0 when the runner compose file defines it.
compose_has() { grep -q "^  $1:\$" "$COMPOSE_FILE"; }
need_service() {
  compose_has "$1" || die "$1 is not in $COMPOSE_FILE — add the repo to config/gh_runners.txt, run scripts/gen_runner_services.sh and commit"
}

# wait_online <slug> <name> → 0 once GitHub reports it online.
wait_online() {
  local i=0 tries step
  step="$POLL"; [ "$step" -gt 0 ] 2>/dev/null || step=1
  tries=$((ONLINE_WAIT / step)); [ "$tries" -gt 0 ] || tries=1
  while [ "$i" -lt "$tries" ]; do
    [ "$(gh_runner "$1" "$2" | cut -f3)" = online ] && return 0
    wait_seconds "$POLL"; i=$((i + 1))
  done
  return 1
}

# wait_offline <slug> <name> → best effort: give GitHub up to ONLINE_WAIT to
# notice the old container stopped, so the new one's "online" is really its own.
wait_offline() {
  local i=0 tries step
  step="$POLL"; [ "$step" -gt 0 ] 2>/dev/null || step=1
  tries=$((ONLINE_WAIT / step)); [ "$tries" -gt 0 ] || tries=1
  while [ "$i" -lt "$tries" ]; do
    [ "$(gh_runner "$1" "$2" | cut -f3)" = online ] || return 0
    wait_seconds "$POLL"; i=$((i + 1))
  done
  return 1
}
# wait_listening <container> → 0 once its runner logs "Listening for Jobs" (idle,
# connected) — the runner's own word that it is ready, not just "Up".
wait_listening() {
  local i=0 tries step
  step="$POLL"; [ "$step" -gt 0 ] 2>/dev/null || step=1
  tries=$((ONLINE_WAIT / step)); [ "$tries" -gt 0 ] || tries=1
  while [ "$i" -lt "$tries" ]; do
    docker logs --tail 50 "$1" 2>&1 | grep -q 'Listening for Jobs' && return 0
    wait_seconds "$POLL"; i=$((i + 1))
  done
  return 1
}

# ── verbs ────────────────────────────────────────────────────────────────────
# legacy_rows → "<container>\t<project>" for every pre-slot runner container.
legacy_rows() {
  docker ps -a --filter "label=com.docker.compose.service=gh-runner" \
    --format '{{.Names}}\t{{.Label "com.docker.compose.project"}}' 2>/dev/null
}
# legacy_info <container> → "<owner/repo>\t<volume>" from its env + mount.
legacy_info() {
  local url vol
  url="$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$1" 2>/dev/null | sed -n 's/^REPO_URL=//p' | head -1)"
  vol="$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/home/runner/actions-runner"}}{{.Name}}{{end}}{{end}}' "$1" 2>/dev/null)"
  printf '%s\t%s\n' "$(norm_slug "$url")" "$vol"
}

# ── drain ledger ─────────────────────────────────────────────────────────────
# ~/.myai/runners/drained.<host>: "<owner/repo>\t<runner name>\t<custom,labels>"
# per drained runner — the labels to put back. Never Dropbox (per host).
dr_state() { printf '%s/drained.%s' "$(rs_dir)" "$(rs_host)"; }
# dr_saved <slug> <name> → its saved labels; rc 1 when it is not drained.
dr_saved() {
  local f; f="$(dr_state)"; [ -f "$f" ] || return 1
  awk -F'\t' -v r="$1" -v n="$2" '$1 == r && $2 == n { print $3; found=1; exit } END { exit !found }' "$f"
}
dr_put() {
  local f tmp; f="$(dr_state)"; mkdir -p "$(rs_dir)"
  tmp="$(mktemp "${TMPDIR:-/tmp}/drained.XXXXXX")"
  { [ -f "$f" ] && awk -F'\t' -v r="$1" -v n="$2" '!($1 == r && $2 == n)' "$f"; printf '%s\t%s\t%s\n' "$1" "$2" "$3"; } > "$tmp"
  mv "$tmp" "$f"
}
dr_del() {
  local f tmp; f="$(dr_state)"; [ -f "$f" ] || return 0
  tmp="$(mktemp "${TMPDIR:-/tmp}/drained.XXXXXX")"
  awk -F'\t' -v r="$1" -v n="$2" '!($1 == r && $2 == n)' "$f" > "$tmp"
  if [ -s "$tmp" ]; then mv "$tmp" "$f"; else rm -f "$tmp" "$f"; fi
}
# undrain_one <slug> <name> — put the saved labels back (no-op if not drained).
undrain_one() {
  local saved id
  saved="$(dr_saved "$1" "$2")" || return 0
  id="$(gh_runner "$1" "$2" | cut -f1)"
  if [ -z "$id" ]; then
    echo "  ⚠ $2 is drained but not registered on $1 — saved labels [$saved] kept in $(dr_state)"
    return 1
  fi
  if gh_set_labels "$1" "$id" "$saved"; then
    dr_del "$1" "$2"
    echo "  labels restored on $2: [$saved]"
  else
    echo "  ⚠ could not restore labels on $2 ($1) — still drained; retry: $SELF undrain $1"
    return 1
  fi
}

# ensure_instance <slug> <instance> — start (registering if needed) one runner.
ensure_instance() {
  local slug="$1" inst="$2" slot names container volume name labels base token l
  if ! slot="$(rs_find "$slug" "$inst")"; then
    if [ "$inst" = 1 ]; then
      while IFS="$(printf '\t')" read -r l _p; do
        [ -n "$l" ] || continue
        [ "$(legacy_info "$l" | cut -f1)" = "$slug" ] && die "$slug already has a pre-slot runner ($l) — run: $SELF migrate"
      done <<EOF
$(legacy_rows)
EOF
    fi
    slot="$(rs_service "$slug" "$inst")"
    rs_has_room || die "$(rs_host) already runs $RS_MAX runners (RS_MAX)"
    names="$(rs_names "$slug" "$inst")"
    name="$(printf '%s' "$names" | cut -f3)"
    # RUNNER_NAME pins instance 1's GitHub name (e.g. a host registered before
    # the per-host default existed).
    if [ "$inst" = 1 ] && [ -n "${RUNNER_NAME:-}" ]; then name="$RUNNER_NAME"; fi
    rs_put "$slot" "$slug" "$inst" "$(printf '%s' "$names" | cut -f1)" "$(printf '%s' "$names" | cut -f2)" "$name"
  fi
  container="$(rs_field "$slot" 4)"; volume="$(rs_field "$slot" 5)"; name="$(rs_field "$slot" 6)"
  rs_is_numeric "$slot" && die "$slug instance $inst still sits in numbered slot gh-runner-$slot — run: $SELF rename"
  if container_running "$container"; then
    echo "  $slot: $container already running ($name) — not recreated"
    undrain_one "$slug" "$name" || true
    return 0
  fi
  # Collision pre-flight: a registered name this host's volume does not own
  # belongs to ANOTHER machine — registering (config.sh --replace) would steal it.
  if [ -n "$(gh_runner "$slug" "$name")" ] && [ "$(vol_runner_name "$volume")" != "$name" ] && [ "${RUNNER_REPLACE:-0}" != 1 ]; then
    die "a runner named '$name' is registered on $slug but volume $volume is not it — another machine owns it. Pick RUNNER_NAME or set RUNNER_REPLACE=1 if certain."
  fi
  labels="${GH_RUNNER_LABELS:-$DEFAULT_LABELS}"
  if [ "$inst" != 1 ] && [ -z "${GH_RUNNER_LABELS:-}" ] && base="$(rs_find "$slug" 1)"; then
    l="$(dr_saved "$slug" "$(rs_field "$base" 6)")" || l="$(gh_runner "$slug" "$(rs_field "$base" 6)" | cut -f5)"
    [ -n "$l" ] && labels="self-hosted,linux,ARM64,$l"
  fi
  need_service "$slot"
  token="$(mint_token "$slug")"
  [ -n "$token" ] || die "could not mint a registration token (need admin on $slug)"
  slot_env "$slot" "$token" "$labels"
  echo "  $slot: starting $container ($name, volume $volume, mem $(rs_share "$slot" | cut -f1), cpus $(rs_share "$slot" | cut -f2))"
  dc_slot "$slot" up -d --build || die "compose up failed for $slot"
  wait_online "$slug" "$name" || die "'$name' not Online after ${ONLINE_WAIT}s — check: $SELF logs $slug --instance $inst"
  echo "  ✅ $name Online"
  undrain_one "$slug" "$name" || true
}

do_rebalance() {
  local s c share
  for s in $(rs_rows | cut -f1); do
    c="$(rs_field "$s" 4)"; share="$(rs_share "$s")"
    # every EXISTING slot container — a stopped one too, so a later `docker
    # start` comes up at its share, not at the share it was created with.
    if container_exists "$c"; then
      docker update --memory "$(printf '%s' "$share" | cut -f1)" --memory-swap "$(printf '%s' "$share" | cut -f1)" \
        --cpus "$(printf '%s' "$share" | cut -f2)" "$c" >/dev/null 2>&1 \
        && echo "  $c → mem $(printf '%s' "$share" | cut -f1), cpus $(printf '%s' "$share" | cut -f2)" \
        || echo "  ⚠ could not update $c"
    fi
  done
}

# up_repo <slug> — bring up instances 1..N of one repo (N = --count, else this
# host's config/gh_runners.txt count, else what runs now, else 1).
up_repo() {
  local slug="$1" n i
  n="${COUNT:-$(rs_desired_count "$slug")}"
  [ -n "$n" ] || n="$(rs_instances "$slug" | tail -1)"
  [ -n "$n" ] || n=1
  echo "▶ $slug: $n runner(s) on $(rs_host)"
  i=1
  while [ "$i" -le "$n" ]; do ensure_instance "$slug" "$i"; i=$((i + 1)); done
}

# up_many <repo…> — bring each up (fleet bring-up for --all / --repos). --all
# skips repos marked `stopped` on this host; an explicit --repos brings up the
# whole list. Both ignore --count/--instance (each repo uses its config count).
up_many() {
  local r seen=0
  for r in "$@"; do
    [ -n "$r" ] || continue
    r="$(norm_slug "$r")"
    case "$r" in */*) ;; *) die "not owner/repo: $r" ;; esac
    if [ "$ALL" = 1 ] && rs_stopped_by_choice "$r"; then
      echo "▶ $r: stopped by choice (config/gh_runners.txt) — skipped"
      continue
    fi
    seen=1
    up_repo "$r"
  done
  [ "$seen" = 1 ] || echo "▶ nothing to bring up (no eligible repos)"
}

do_up() {
  need_compose_env
  need_gh
  if [ "$ALL" = 1 ] || [ -n "$REPOS_LIST" ]; then
    { [ -z "$COUNT" ] && [ -z "$INSTANCE" ]; } || die "--count/--instance cannot be combined with --all/--repos (each repo uses its config/gh_runners.txt count)"
    local list
    if [ "$ALL" = 1 ]; then
      list="$(rs_host_repos)"
      [ -n "$list" ] || die "--all: no repos configured for $(rs_host) in $(rs_conf)"
    else
      list="$(printf '%s' "$REPOS_LIST" | tr ',' ' ')"
    fi
    # shellcheck disable=SC2086  # word-split the comma/space list on purpose
    up_many $list
  elif [ -n "$INSTANCE" ]; then
    echo "▶ $SLUG: instance $INSTANCE only on $(rs_host)"
    ensure_instance "$SLUG" "$INSTANCE"
  else
    up_repo "$SLUG"
  fi
  echo "▶ rebalancing the host budget"
  do_rebalance
}

do_status() {
  local s r c
  echo "── runners on $(rs_host) (project $PROJECT) ──"
  for s in $(rs_rows | cut -f1); do
    r="$(rs_field "$s" 2)"
    [ -z "$REPO_ARG" ] || [ "$r" = "$SLUG" ] || continue
    c="$(rs_field "$s" 4)"
    printf '  %-28s %-38s %s\n' "$s" "$c" "$(docker ps -a --filter "name=^/$c\$" --format '{{.Status}}' 2>/dev/null | head -1)"
  done
  need_gh
  echo "── registered at GitHub ($SLUG) ──"
  gh_runners "$SLUG" | awk -F'\t' '{ printf "  %s  status=%s  busy=%s  labels=[%s]\n", $2, $3, $4, $5 }'
}

# do_check → one line per runner; rc 0 when every runner is Up AND Online.
do_check() {
  local s r c n st gh ghs rc=0 any=0
  for s in $(rs_rows | cut -f1); do
    any=1
    r="$(rs_field "$s" 2)"; c="$(rs_field "$s" 4)"; n="$(rs_field "$s" 6)"
    if container_running "$c"; then st=up
    elif container_exists "$c"; then st="stopped (start: $SELF up $r)"
    else st=missing; fi
    gh="$(gh_runner "$r" "$n")"
    ghs="not registered"; [ -n "$gh" ] && ghs="$(printf '%s' "$gh" | cut -f3)"
    if [ "$st" = up ] && [ "$ghs" = online ]; then
      echo "OK   $c ($r, $n): up, online, $( [ "$(printf '%s' "$gh" | cut -f4)" = true ] && echo busy || echo idle)"
    elif [ "$st" != up ] && [ "$st" != missing ] && rs_stopped_by_choice "$r"; then
      echo "OK   $c ($r, $n): stopped by choice (config/gh_runners.txt)"
    else
      rc=1
      echo "WARN $c ($r, $n): container $st, github $ghs"
    fi
  done
  if [ "$any" = 0 ]; then
    if [ -n "$(legacy_rows)" ]; then echo "WARN pre-slot runners only — run: $SELF migrate"; else echo "WARN no runners configured on $(rs_host)"; fi
    return 1
  fi
  return "$rc"
}

instances_for_verb() { if [ -n "$INSTANCE" ]; then echo "$INSTANCE"; else rs_instances "$SLUG"; fi; }

do_down() {
  local i s
  need_compose_env
  for i in $(instances_for_verb); do
    s="$(rs_find "$SLUG" "$i")" || { echo "  no instance $i for $SLUG"; continue; }
    slot_env "$s"
    dc_slot "$s" stop || die "could not stop $s (is .env present?)"
    dc_slot "$s" rm -f || die "could not remove $s"
    echo "  stopped $(rs_field "$s" 4) (registration kept — 'up' restarts it)"
  done
}

do_reset() {
  local i s v n id
  need_compose_env
  need_gh
  for i in $(instances_for_verb); do
    s="$(rs_find "$SLUG" "$i")" || { echo "  no instance $i for $SLUG"; continue; }
    v="$(rs_field "$s" 5)"; n="$(rs_field "$s" 6)"
    slot_env "$s"
    # Local teardown must fully succeed before the GitHub-side deletion, or the
    # volume keeps a .runner whose registration is gone and auth-fails forever.
    dc_slot "$s" stop || die "could not stop $s"
    dc_slot "$s" rm -f || die "could not remove $s"
    if docker volume inspect "$v" >/dev/null 2>&1; then
      docker volume rm "$v" >/dev/null || die "could not remove volume $v — registration left intact on purpose"
    fi
    id="$(gh_runner "$SLUG" "$n" | cut -f1)"
    [ -n "$id" ] && gh api -X DELETE "repos/$SLUG/actions/runners/$id" >/dev/null 2>&1 && echo "  deregistered $n (id $id)"
    rs_del "$s"
    echo "  reset instance $i ($n)"
  done
}

# drain_slots → the runner rows (services) this drain/undrain covers (--all | repo [--instance]).
drain_slots() {
  local s
  for s in $(rs_rows | cut -f1); do
    if [ "$ALL" = 0 ]; then
      [ "$(rs_field "$s" 2)" = "$SLUG" ] || continue
      [ -z "$INSTANCE" ] || [ "$(rs_field "$s" 3)" = "$INSTANCE" ] || continue
    fi
    echo "$s"
  done
}

do_drain() {
  local s r n gh id labels saved busy rc=0 any=0 waited=0 names=""
  need_gh
  [ "$ALL" = 0 ] || [ -z "$INSTANCE" ] || die "--instance cannot be combined with --all"
  echo "▶ draining runners on $(rs_host) (labels → [$DRAIN_LABEL]; saved in $(dr_state))"
  for s in $(drain_slots); do
    any=1
    r="$(rs_field "$s" 2)"; n="$(rs_field "$s" 6)"
    gh="$(gh_runner "$r" "$n")"
    if [ -z "$gh" ]; then echo "  ⚠ $n: not registered on $r — skipped"; rc=1; continue; fi
    id="$(printf '%s' "$gh" | cut -f1)"; labels="$(printf '%s' "$gh" | cut -f5)"; busy="$(printf '%s' "$gh" | cut -f4)"
    # a second drain must never save myai-draining as the "original" labels
    if saved="$(dr_saved "$r" "$n")"; then labels="$saved"
    elif [ "$labels" = "$DRAIN_LABEL" ]; then
      echo "  ⚠ $n: already [$DRAIN_LABEL] with nothing saved — left as is (set its labels by hand)"; rc=1; continue
    else dr_put "$r" "$n" "$labels"; fi
    if gh_set_labels "$r" "$id" "$DRAIN_LABEL"; then
      echo "  $n ($r): [$labels] → [$DRAIN_LABEL], $( [ "$busy" = true ] && echo "busy — its job finishes" || echo idle)"
      names="$names $r|$n"
    else
      [ -n "$saved" ] || dr_del "$r" "$n"
      echo "  ⚠ could not drain $n ($r)"; rc=1
    fi
    saved=""
  done
  [ "$any" = 1 ] || { echo "  no runners matched on $(rs_host)"; return 1; }
  [ "$WAIT" = 1 ] || { echo "▶ drained. Bring them back with: $SELF up … (or: $SELF undrain …)"; return "$rc"; }
  echo "▶ waiting up to ${DRAIN_TIMEOUT}s for every drained runner to go idle"
  while :; do
    busy=""
    for s in $names; do
      [ "$(gh_runner "${s%%|*}" "${s#*|}" | cut -f4)" = false ] || busy="$busy ${s#*|}"
    done
    [ -n "$busy" ] || { echo "  ✅ all idle — safe to restart"; return "$rc"; }
    if [ "$waited" -ge "$DRAIN_TIMEOUT" ]; then
      echo "  ⚠ still busy after ${DRAIN_TIMEOUT}s:$busy — labels stay drained"; return 1
    fi
    wait_seconds "$DRAIN_POLL"; waited=$((waited + (DRAIN_POLL > 0 ? DRAIN_POLL : 1)))
  done
}

do_undrain() {
  local s rc=0 any=0
  need_gh
  [ "$ALL" = 0 ] || [ -z "$INSTANCE" ] || die "--instance cannot be combined with --all"
  for s in $(drain_slots); do
    dr_saved "$(rs_field "$s" 2)" "$(rs_field "$s" 6)" >/dev/null || continue
    any=1
    undrain_one "$(rs_field "$s" 2)" "$(rs_field "$s" 6)" || rc=1
  done
  [ "$any" = 1 ] || echo "  nothing drained on $(rs_host)"
  return "$rc"
}

# ── migrate ──────────────────────────────────────────────────────────────────
R_SLUG=""; R_ID=""; R_LABELS=""; R_ARMED=0
restore_labels() {
  if [ "$R_ARMED" = 1 ]; then
    gh_set_labels "$R_SLUG" "$R_ID" "$R_LABELS" && echo "  labels restored on runner $R_ID: [${R_LABELS}]" \
      || echo "  ⚠ could not restore labels on runner $R_ID ($R_SLUG) — set them back to [${R_LABELS}] by hand"
    R_ARMED=0
  fi
}
rs_cleanup() { if [ -n "${RS_SELF_COPY:-}" ]; then rm -f "$RS_SELF_COPY" 2>/dev/null || true; fi; }
trap 'restore_labels; rs_cleanup' EXIT
trap 'restore_labels; rs_cleanup; exit 130' INT TERM

# migrate_one <old container> <old project>
migrate_one() {
  local old="$1" proj="$2" info slug vol name gh id labels slot names waited=0 container
  info="$(legacy_info "$old")"; slug="$(printf '%s' "$info" | cut -f1)"; vol="$(printf '%s' "$info" | cut -f2)"
  [ -n "$slug" ] && [ -n "$vol" ] || { echo "  ⚠ $old: cannot read its repo/volume — skipped"; return 1; }
  name="$(vol_runner_name "$vol")"
  [ -n "$name" ] || { echo "  ⚠ $old: volume $vol holds no registration — skipped"; return 1; }
  if rs_find "$slug" 1 >/dev/null; then echo "  ⚠ $old: $slug instance 1 already has a slot — skipped"; return 1; fi
  names="$(rs_names "$slug" 1)"; container="$(printf '%s' "$names" | cut -f1)"
  if [ "$DRY" = 1 ]; then
    echo "  would move $old (project $proj, $slug, runner $name, volume $vol, $(container_running "$old" && echo running || echo STOPPED — stays stopped)) → $container in project $PROJECT"
    return 0
  fi
  # A STOPPED runner was stopped on purpose: move it without starting it (no
  # job can be running, so no drain) — the slot container is created, not run.
  if ! container_running "$old"; then
    slot="$(rs_service "$slug" 1)"
    compose_has "$slot" || { echo "  ⚠ $slot is not in $COMPOSE_FILE — add $slug to config/gh_runners.txt + run scripts/gen_runner_services.sh"; return 1; }
    rs_put "$slot" "$slug" 1 "$container" "$vol" "$name"
    slot_env "$slot"
    if dc_slot "$slot" up --no-start && container_exists "$container"; then
      docker rm "$old" >/dev/null 2>&1 || echo "  ⚠ could not remove $old — remove it by hand"
      if [ "$proj" != "$PROJECT" ]; then docker network rm "${proj}_default" >/dev/null 2>&1 || true; fi
      echo "  ✅ $old was stopped — moved to $container ($slot), still stopped (start: $SELF up $slug)"
      return 0
    fi
    rs_del "$slot"; echo "  ✗ could not create $container — $old left untouched"; return 1
  fi
  gh="$(gh_runner "$slug" "$name")"
  [ -n "$gh" ] || { echo "  ⚠ $old: runner '$name' is not registered on $slug — skipped"; return 1; }
  id="$(printf '%s' "$gh" | cut -f1)"; labels="$(printf '%s' "$gh" | cut -f5)"
  echo "▶ $old → $container ($slug, runner $name, volume $vol)"
  # 1. drain: no label any workflow asks for, so GitHub assigns it nothing new.
  R_SLUG="$slug"; R_ID="$id"; R_LABELS="$labels"; R_ARMED=1
  gh_set_labels "$slug" "$id" "$DRAIN_LABEL" || { restore_labels; echo "  ⚠ could not drain $name — skipped"; return 1; }
  echo "  draining (labels [$labels] → [$DRAIN_LABEL])"
  # 2. never kill a job: wait until GitHub reports it idle.
  while [ "$(gh_runner "$slug" "$name" | cut -f4)" != false ]; do
    if [ "$waited" -ge "$DRAIN_TIMEOUT" ]; then
      restore_labels; echo "  ⚠ $name still busy (or unreadable) after ${DRAIN_TIMEOUT}s — left as is"; return 1
    fi
    wait_seconds "$DRAIN_POLL"; waited=$((waited + (DRAIN_POLL > 0 ? DRAIN_POLL : 1)))
  done
  echo "  idle — switching"
  # 3. stop old, start the slot on the SAME volume (no re-registration).
  slot="$(rs_service "$slug" 1)"
  compose_has "$slot" || { restore_labels; echo "  ⚠ $slot is not in $COMPOSE_FILE — add $slug to config/gh_runners.txt + run scripts/gen_runner_services.sh"; return 1; }
  rs_put "$slot" "$slug" 1 "$container" "$vol" "$name"
  docker stop -t 60 "$old" >/dev/null 2>&1 || { rs_del "$slot"; restore_labels; echo "  ⚠ could not stop $old"; return 1; }
  wait_offline "$slug" "$name" || echo "  (GitHub still shows $name online — continuing; the listening check below decides)"
  slot_env "$slot" "" "self-hosted,linux,ARM64${labels:+,$labels}"
  echo "  waiting up to ${MIGRATE_ONLINE_WAIT}s for $container to connect (GitHub may hold the old session for a few minutes)"
  if dc_slot "$slot" up -d && container_running "$container" \
     && ONLINE_WAIT="$MIGRATE_ONLINE_WAIT" wait_listening "$container" \
     && ONLINE_WAIT="$MIGRATE_ONLINE_WAIT" wait_online "$slug" "$name"; then
    restore_labels
    docker rm "$old" >/dev/null 2>&1 || echo "  ⚠ could not remove $old — remove it by hand"
    if [ "$proj" != "$PROJECT" ]; then docker network rm "${proj}_default" >/dev/null 2>&1 || true; fi
    echo "  ✅ $container Online as $slot (old $old removed)"
    return 0
  fi
  echo "  ✗ $container did not come Online within ${MIGRATE_ONLINE_WAIT}s — rolling back. Its last log lines:"
  docker logs --tail 12 "$container" 2>&1 | sed 's/^/      /'
  dc_slot "$slot" rm -sf >/dev/null 2>&1 || true
  rs_del "$slot"
  docker start "$old" >/dev/null 2>&1 || echo "  ⚠ could not restart $old — start it by hand"
  restore_labels
  return 1
}

do_migrate() {
  local rows c p rc=0
  if [ "$DRY" = 0 ]; then need_compose_env; need_gh; fi
  rows="$(legacy_rows)"
  [ -n "$rows" ] || { echo "nothing to migrate — no pre-slot runner containers on $(rs_host)"; return 0; }
  while IFS="$(printf '\t')" read -r c p; do
    [ -n "$c" ] || continue
    migrate_one "$c" "$p" || rc=1
  done <<EOF
$rows
EOF
  if [ "$DRY" = 0 ]; then echo "▶ rebalancing the host budget"; do_rebalance; fi
  return "$rc"
}

# ── rename (operator order 2026-11-27) ──────────────────────────────────────
# rename_one <numbered slot> — move one pre-2026-11-27 slot runner to its app
# service on the SAME container name + volume (its registration), so GitHub
# sees the same runner. compose cannot rename a service in place and the
# container name is shared, so the old container is removed BEFORE the new
# service comes up; a running job is never cut (drain → wait idle first).
rename_one() {
  local old="$1" slug inst svc container vol name gh id l labels="" waited=0 run=0
  slug="$(rs_field "$old" 2)"; inst="$(rs_field "$old" 3)"
  container="$(rs_field "$old" 4)"; vol="$(rs_field "$old" 5)"; name="$(rs_field "$old" 6)"
  svc="$(rs_service "$slug" "$inst")"
  if rs_rows | awk -F'\t' -v s="$svc" '$1 == s { f = 1 } END { exit !f }'; then
    echo "  ⚠ gh-runner-$old ($slug #$inst): $svc already has a row — skipped"; return 1
  fi
  compose_has "$svc" || { echo "  ⚠ gh-runner-$old: $svc is not in $COMPOSE_FILE — add $slug to config/gh_runners.txt + run scripts/gen_runner_services.sh"; return 1; }
  if container_running "$container"; then run=1
  elif rs_stopped_by_choice "$slug"; then run=2; fi
  if [ "$DRY" = 1 ]; then
    case "$run" in
      1) l="running: drain, wait idle, restart" ;;
      2) l="stopped by choice: re-created, stays stopped" ;;
      *) l="not running: started" ;;
    esac
    echo "  would rename gh-runner-$old → $svc ($container, volume $vol, runner $name; $l)"
    return 0
  fi
  echo "▶ gh-runner-$old → $svc ($slug, runner $name, volume $vol)"
  if [ "$run" = 1 ]; then
    gh="$(gh_runner "$slug" "$name")"
    if [ -n "$gh" ]; then
      id="$(printf '%s' "$gh" | cut -f1)"; labels="$(printf '%s' "$gh" | cut -f5)"
      # a runner drained earlier (drain --all) keeps its saved labels
      if l="$(dr_saved "$slug" "$name")"; then labels="$l"; fi
      if [ "$labels" != "$DRAIN_LABEL" ]; then
        R_SLUG="$slug"; R_ID="$id"; R_LABELS="$labels"; R_ARMED=1
        gh_set_labels "$slug" "$id" "$DRAIN_LABEL" || { restore_labels; echo "  ⚠ could not drain $name — skipped"; return 1; }
        echo "  draining (labels [$labels] → [$DRAIN_LABEL])"
      fi
      while [ "$(gh_runner "$slug" "$name" | cut -f4)" = true ]; do
        if [ "$waited" -ge "$DRAIN_TIMEOUT" ]; then
          restore_labels; echo "  ⚠ $name still busy after ${DRAIN_TIMEOUT}s — left as is"; return 1
        fi
        wait_seconds "$DRAIN_POLL"; waited=$((waited + (DRAIN_POLL > 0 ? DRAIN_POLL : 1)))
      done
      echo "  idle — switching"
    fi
    docker stop -t 60 "$container" >/dev/null 2>&1 || { restore_labels; echo "  ⚠ could not stop $container — left as is"; return 1; }
  fi
  if container_exists "$container"; then
    docker rm "$container" >/dev/null 2>&1 || { restore_labels; echo "  ⚠ could not remove $container — left as is"; return 1; }
  fi
  rs_put "$svc" "$slug" "$inst" "$container" "$vol" "$name"
  rs_del "$old"
  slot_env "$svc" "" "self-hosted,linux,ARM64${labels:+,$labels}"
  if [ "$run" = 2 ]; then
    if dc_slot "$svc" up --no-start && container_exists "$container"; then
      echo "  ✅ $container re-created as $svc, still stopped (by choice)"; return 0
    fi
    echo "  ✗ could not create $svc — its row is in place; retry: $SELF up $slug"; return 1
  fi
  if [ "$run" = 1 ]; then wait_offline "$slug" "$name" || true; fi
  if dc_slot "$svc" up -d && container_running "$container" \
     && ONLINE_WAIT="$MIGRATE_ONLINE_WAIT" wait_listening "$container" \
     && ONLINE_WAIT="$MIGRATE_ONLINE_WAIT" wait_online "$slug" "$name"; then
    restore_labels
    undrain_one "$slug" "$name" >/dev/null 2>&1 || true
    echo "  ✅ $container Online as $svc"
    return 0
  fi
  restore_labels
  echo "  ✗ $svc did not come Online within ${MIGRATE_ONLINE_WAIT}s (registration kept in $vol; retry: $SELF up $slug). Last log lines:"
  docker logs --tail 12 "$container" 2>&1 | sed 's/^/      /'
  return 1
}

do_rename() {
  local s rc=0 any=0
  if [ "$DRY" = 0 ]; then need_compose_env; need_gh; fi
  for s in $(rs_rows | cut -f1); do
    rs_is_numeric "$s" || continue
    any=1
    rename_one "$s" || rc=1
  done
  [ "$any" = 1 ] || { echo "nothing to rename — every runner on $(rs_host) already has its app service"; return 0; }
  if [ "$DRY" = 0 ]; then echo "▶ rebalancing the host budget"; do_rebalance || rc=1; fi
  return "$rc"
}

# do_audit → one line per runner container on this Docker host; FAIL (rc 1)
# for one outside project myai, under a numbered service (gh-runner-<n>) or
# under the pre-slot service gh-runner. A runner container = named myai-gh-runner*.
do_audit() {
  local c p sv rc=0 any=0 rows
  rows="$(docker ps -a --format '{{.Names}}	{{.Label "com.docker.compose.project"}}	{{.Label "com.docker.compose.service"}}' 2>/dev/null)"
  while IFS="$(printf '\t')" read -r c p sv; do
    case "$c" in myai-gh-runner*) ;; *) continue ;; esac
    any=1
    if [ "$p" != "$PROJECT" ]; then
      rc=1; echo "FAIL $c: outside project $PROJECT (project '${p:-none}', service '${sv:-none}') — fix: $SELF migrate"
    elif printf '%s' "$sv" | grep -qE '^gh-runner-[0-9]+$'; then
      rc=1; echo "FAIL $c: numbered service $sv — fix: $SELF rename"
    elif [ "$sv" = gh-runner ]; then
      rc=1; echo "FAIL $c: pre-slot service gh-runner — fix: $SELF migrate"
    else
      echo "OK   $c: $p/$sv"
    fi
  done <<ROWS
$rows
ROWS
  [ "$any" = 1 ] || echo "OK   no runner containers on this Docker host"
  return "$rc"
}

case "$VERB" in
  up) do_up ;;
  status) do_status ;;
  check) do_check ;;
  list) rs_rows | awk -F'\t' 'BEGIN { print "service\trepo\tinstance\tcontainer\tvolume\tname" } { print }' ;;
  audit) do_audit ;;
  rename) do_rename ;;
  logs) need_compose_env; s="$(rs_find "$SLUG" "${INSTANCE:-1}")" || die "no instance ${INSTANCE:-1} for $SLUG"; slot_env "$s"; dc_slot "$s" logs -f --tail=100 ;;
  down) do_down ;;
  reset) do_reset ;;
  rebalance) do_rebalance ;;
  migrate) do_migrate ;;
  drain) do_drain ;;
  undrain) do_undrain ;;
  help|-h|--help) sed -n '2,65p' "$SELF" | sed 's/^# \{0,1\}//' ;;
  *) sed -n '2,65p' "$SELF" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
