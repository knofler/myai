#!/usr/bin/env bash
# runner_slots.sh — which self-hosted runner lives in which docker-compose slot
# on THIS host, what it is called, and how much of the host's runner budget it
# gets (2026-10-22: more runner capacity, every runner inside project myai).
#
# docker-compose.yml defines one service per app runner, gh-runner-<app> and
# gh-runner-<app>-<N> for the 2nd+ instance (generated from config/gh_runners.txt
# by scripts/gen_runner_services.sh; operator order 2026-11-27 replaced the
# generic numbered slots gh-runner-1..16). This lib records, per host, which of
# them run here in the state file
#   ${MYAI_HOME:-~/.myai}/runners/slots.<host>      (never Dropbox)
# one row per runner, tab-separated:
#   <service>  <owner/repo>  <instance>  <container>  <volume>  <runner name>
# A row whose first column is a NUMBER is a pre-2026-11-27 slot row;
# `runner_selfhosted.sh rename` moves it to its app service.
#
# Names: container myai-gh-runner-<repo>[-N]; volume <repo>-gh-runner-config[-N]
# (instance 1 keeps whatever volume already holds its registration); runner
# name myai-<host>[-N].
#
# Sizing: config/gh_runner_mem.txt (scripts/lib/runner_mem.sh) is this host's
# TOTAL runner budget. It is split across the host's runners by weight —
# config/gh_runners.txt `<host|*> <owner/repo> <count> [weight] [stopped]`,
# weight default 1. A trailing `stopped` marks that repo's runners stopped BY
# CHOICE on that host: `check` reports them OK, not WARN.
#
# bash 3.2-safe; safe under `set -euo pipefail`. Touchpoints are plain
# functions so tests can stub them.

# shellcheck source=/dev/null
command -v myai_state_home >/dev/null 2>&1 \
  || { [ -f "$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)/myai_home.sh" ] && . "$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)/myai_home.sh"; } \
  || myai_state_home() { local h="${MYAI_HOME:-}"; { [ -n "$h" ] && [ -f "$h/scripts/lib/brain.sh" ] && [ -d "$h/runtime" ]; } && h=""; printf '%s\n' "${h:-$HOME/.myai}"; }
RS_HERE="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
RS_MAX="${RS_MAX:-32}"   # runners per host (sanity cap)

rs_host()  { hostname -s 2>/dev/null | tr '[:upper:]' '[:lower:]' || true; }
rs_dir()   { printf '%s/runners' "$(myai_state_home)"; }
rs_state() { printf '%s/slots.%s' "$(rs_dir)" "$(rs_host)"; }
rs_conf()  { printf '%s' "${GH_RUNNERS_CONF:-$RS_HERE/../../config/gh_runners.txt}"; }

# rs_repo_name <owner/repo> → repo
rs_repo_name() { printf '%s' "${1##*/}"; }

# rs_rows → the state rows (no comments/blank lines).
rs_rows() {
  local f; f="$(rs_state)"
  [ -f "$f" ] || return 0
  awk -F'\t' '!/^#/ && NF >= 6' "$f"
}

# rs_field <service> <col> → one field of that runner's row (2 repo … 6 name).
rs_field() { rs_rows | awk -F'\t' -v s="$1" -v c="$2" '$1 == s { print $c; exit }'; }

# rs_find <owner/repo> <instance> → its row key (service; rc 1 when none).
rs_find() {
  local s
  s="$(rs_rows | awk -F'\t' -v r="$1" -v i="$2" '$2 == r && $3 == i { print $1; exit }')"
  [ -n "$s" ] || return 1
  printf '%s' "$s"
}

# rs_instances <owner/repo> → the instance numbers this host runs for <repo>.
rs_instances() { rs_rows | awk -F'\t' -v r="$1" '$2 == r { print $3 }' | sort -n; }

# rs_service <owner/repo> <instance> → its compose service: gh-runner-<app>,
# gh-runner-<app>-<N> for instance N ≥ 2.
rs_service() {
  local sfx=""
  if [ "$2" != 1 ]; then sfx="-$2"; fi
  printf 'gh-runner-%s%s' "$(rs_repo_name "$1")" "$sfx"
}

# rs_env_key <service> → its GH_RUNNER_<KEY>_* key (gh-runner-llm-2 → LLM_2,
# gh-runner-medialive_NEXT → MEDIALIVE_NEXT; a legacy numeric slot 7 → 7).
rs_env_key() { printf '%s' "${1#gh-runner-}" | tr '[:lower:]' '[:upper:]' | tr -c 'A-Z0-9' '_'; }

# rs_is_numeric <key> → 0 for a pre-2026-11-27 numbered slot row.
rs_is_numeric() { case "$1" in ''|*[!0-9]*) return 1 ;; *) return 0 ;; esac; }

# rs_has_room → 0 while this host runs fewer than RS_MAX runners.
rs_has_room() { [ "$(rs_rows | wc -l | tr -d ' ')" -lt "$RS_MAX" ]; }

# rs_names <owner/repo> <instance> → "<container>\t<volume>\t<runner name>"
# for a NEW row (an existing row keeps its own values).
rs_names() {
  local repo sfx=""
  repo="$(rs_repo_name "$1")"
  if [ "$2" != 1 ]; then sfx="-$2"; fi
  printf 'myai-gh-runner-%s%s\t%s-gh-runner-config%s\tmyai-%s%s\n' "$repo" "$sfx" "$repo" "$sfx" "$(rs_host)" "$sfx"
}

# rs_put <service> <owner/repo> <instance> <container> <volume> <name> — upsert.
rs_put() {
  local f tmp
  f="$(rs_state)"; mkdir -p "$(rs_dir)" 2>/dev/null || return 1
  tmp="$f.tmp.$$"
  { [ -f "$f" ] && awk -F'\t' -v s="$1" '$1 != s' "$f"
    printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$1" "$2" "$3" "$4" "$5" "$6"
  } | LC_ALL=C sort -t "$(printf '\t')" -k2,2 -k3,3n > "$tmp" && mv -f "$tmp" "$f"
}

# rs_del <service>
rs_del() {
  local f tmp
  f="$(rs_state)"; [ -f "$f" ] || return 0
  tmp="$f.tmp.$$"
  awk -F'\t' -v s="$1" '$1 != s' "$f" > "$tmp" && mv -f "$tmp" "$f"
}

# _rs_conf_row <owner/repo> → "<count> <weight> <state>" from gh_runners.txt
# for this host (exact host row, else `*`); state is "stopped" or "-"; empty
# when the repo has no row.
_rs_conf_row() {
  local conf host
  conf="$(rs_conf)"; [ -f "$conf" ] || return 0
  host="$(rs_host)"
  awk -v h="$host" -v r="$1" '
    /^[[:space:]]*#/ || NF < 3 { next }
    $2 != r { next }
    tolower($1) == h && !ex { ex = $3 " " ($4 == "" ? 1 : $4) " " ($5 == "stopped" ? "stopped" : "-") }
    $1 == "*" && !st { st = $3 " " ($4 == "" ? 1 : $4) " " ($5 == "stopped" ? "stopped" : "-") }
    END { if (ex != "") print ex; else if (st != "") print st }' "$conf"
}

# rs_desired_count <owner/repo> → the configured count for this host (empty = no row).
rs_desired_count() { _rs_conf_row "$1" | awk '{ print $1 }'; }
# rs_weight <owner/repo> → its per-runner weight (default 1).
rs_weight() { local w; w="$(_rs_conf_row "$1" | awk '{ print $2 }')"; printf '%s' "${w:-1}"; }
# rs_stopped_by_choice <owner/repo> → 0 when this host's row marks it `stopped`.
rs_stopped_by_choice() { [ "$(_rs_conf_row "$1" | awk '{ print $3 }')" = stopped ]; }

# rs_host_repos → every owner/repo configured for THIS host in gh_runners.txt,
# one per line, in file order: exact-host rows first, then `*` rows whose repo
# has no exact-host row (exact wins, same precedence as _rs_conf_row). This is
# the set `runner_selfhosted.sh up --all` brings up on this host.
rs_host_repos() {
  local conf host
  conf="$(rs_conf)"; [ -f "$conf" ] || return 0
  host="$(rs_host)"
  awk -v h="$host" '
    /^[[:space:]]*#/ || NF < 3 { next }
    tolower($1) == h { if (!($2 in sh)) { sh[$2]=1; ho[++nh]=$2 } }
    $1 == "*"        { if (!($2 in ss)) { ss[$2]=1; so[++ns]=$2 } }
    END {
      for (i = 1; i <= nh; i++) print ho[i]
      for (i = 1; i <= ns; i++) if (!(so[i] in sh)) print so[i]
    }' "$conf"
}

# _rs_mb <docker size> → megabytes ("16g" → 16384, "512m" → 512).
_rs_mb() {
  printf '%s' "$1" | awk '{
    v = tolower($0); n = v + 0
    if (v ~ /g$/) n = n * 1024; else if (v ~ /k$/) n = n / 1024; else if (v ~ /b$/) n = n / 1048576
    printf "%d", n }'
}

# rs_share <service> [extra-weight] → "<mem>\t<cpus>" for that runner: the host budget
# (resolve_runner_mem / resolve_runner_cpus) × its weight ÷ the total weight of
# every row in the state file (+ extra-weight for runners about to be added).
# Floors: 512m and 0.5 cpu.
rs_share() {
  local slot="$1" extra="${2:-0}" budget cpus total w r
  if ! command -v resolve_runner_mem >/dev/null 2>&1; then
    # shellcheck source=/dev/null
    . "$RS_HERE/runner_mem.sh"
  fi
  budget="$(_rs_mb "${GH_RUNNER_MEM_LIMIT:-$(resolve_runner_mem)}")"
  cpus="${GH_RUNNER_CPUS:-$(resolve_runner_cpus)}"
  total="$extra"
  for r in $(rs_rows | cut -f2); do total=$((total + $(rs_weight "$r"))); done
  r="$(rs_field "$slot" 2)"
  w="$(rs_weight "$r")"
  [ "$total" -gt 0 ] || total="$w"
  awk -v b="$budget" -v c="$cpus" -v w="$w" -v t="$total" 'BEGIN {
    m = int(b * w / t); if (m < 512) m = 512
    p = c * w / t; if (p < 0.5) p = 0.5
    printf "%dm\t%.1f\n", m, p }'
}
