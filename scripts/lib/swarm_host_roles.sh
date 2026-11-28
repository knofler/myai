#!/usr/bin/env bash
# shellcheck disable=SC2119,SC2120  # shr_* getters take an optional host arg; no-arg calls mean "this host"
# swarm_host_roles.sh — per-host swarm ROLES from git (config/swarm_roles.txt;
# operator 2026-11-21, decider mail-836ccce7 + mail-bf4a9277 — "it's just the
# rule, make it and enforce it"):
#
#   master   the swarm-coordinator:<host> lease holder = the decider.
#            Its session lease is renewed by a TOKEN-FREE heartbeat loop bound
#            to the decider session pid (swarm_master.sh hold-loop <pid>): no
#            model call, no mail watcher. Failover goes to tech, never to mail.
#   decider  the operator's chat lane (config/swarm_roles.txt decider=)
#   heavy    the working lane (tech): escalations, merges into test on the
#            decider's request
#   comms    the token-free mail router (mail → container myai-mail). It holds
#            its OWN lease mail-router:<host> and carries the mail; it has no
#            authority and NEVER holds swarm-coordinator:<host>.
#
#   shr_get <role> [host]          value from the host line, else the `*` line
#   shr_decider_lane / shr_heavy_lane / shr_master / shr_comms_lane
#   shr_is_daemon_lane <lane>      0 for a non-session lane
#                                  ($SWARM_DAEMON_LANES, default mail)
#   shr_is_daemon_holder <holder>  same, for "<host>/<lane>/<id>"
#   shr_comms_label [lane]         "myai-<comms lane>" (myai-mail)
#   shr_master_display <holder> [detail]
#                                  the ONE operator-facing master line:
#                                  "master: <decider> (decider, phone doorway) · comms:
#                                  myai-mail (carries the mail, holds mail-router lease)"
#   shr_lane_blocked <lane>        0 when <lane> may never hold the coordinator
#                                  lease: a daemon lane (the router). The old
#                                  doorway gate override is gone.
#   shr_converge [--check|--dry-run]
#                                  rewrite ~/.myai/swarm/master.<host> from the
#                                  roles file (needs swarm_master_config.sh);
#                                  rc 0 converged/no-op · 20 pending (--check)
#                                  · 1 refused
#
# Test seams: SWARM_ROLES_FILE (the file), SHR_HOST (the host). Sourced, never
# executed. bash 3.2-safe; safe under `set -euo pipefail`; no network.

SHR_HERE="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd)"
# shellcheck source=/dev/null
if [ -f "$SHR_HERE/operator_names.sh" ]; then
  # shellcheck source=/dev/null
  . "$SHR_HERE/operator_names.sh"
else
  # Fallback when the lib is absent (older managed repo, partial fixture):
  # env only, same defaults as scripts/lib/operator_names.sh.
  opn_doorway() { printf '%s\n' "${MYAI_DOORWAY_LANE:-doorway}"; }
  opn_decider_fallback() { printf '%s\n' "${SWARM_DECIDER_LANE:-$(opn_doorway)}"; }
  opn_budget_sh() { [ -z "${DOORWAY_BUDGET_SH:-}" ] || printf '%s\n' "$DOORWAY_BUDGET_SH"; }
fi

shr_file() { printf '%s' "${SWARM_ROLES_FILE:-$SHR_HERE/../../config/swarm_roles.txt}"; }
shr_host() {
  if [ -n "${SHR_HOST:-}" ]; then printf '%s' "$SHR_HOST"; return 0; fi
  hostname -s 2>/dev/null || true
}

# shr_get <role> [host] → value ('' when neither the host nor a `*` line sets it).
shr_get() {
  local role="$1" host="${2:-}" f
  [ -n "$host" ] || host="$(shr_host)"
  f="$(shr_file)"
  [ -f "$f" ] || return 0
  awk -v role="$role" -v host="$(printf '%s' "$host" | tr '[:upper:]' '[:lower:]')" '
    /^[[:space:]]*#/ || NF < 2 { next }
    {
      h = tolower($1); v = ""
      for (i = 2; i <= NF; i++) { split($i, kv, "="); if (kv[1] == role) v = substr($i, length(role) + 2) }
      if (h == host && v != "") { exact = v }
      else if (h == "*" && v != "") { star = v }
    }
    END { if (exact != "") print exact; else if (star != "") print star }
  ' "$f" 2>/dev/null || true
}

shr_master()       { local v; v="$(shr_get master "${1:-}")"; printf '%s' "${v:-$(shr_decider_lane "${1:-}")}"; }
# Fallbacks for a host the roles file does not list (decider = master, tech =
# heavy, mail = comms); env overrides them. The decider fallback is
# SWARM_DECIDER_LANE / the doorway lane (scripts/lib/operator_names.sh).
shr_decider_lane() { local v; v="$(shr_get decider "${1:-}")"; [ -n "$v" ] || v="$(opn_decider_fallback)"; printf '%s' "$v"; }
shr_heavy_lane()   { local v; v="$(shr_get heavy "${1:-}")"; printf '%s' "${v:-${SWARM_HEAVY_LANE:-tech}}"; }
shr_comms_lane()   { local v; v="$(shr_get comms "${1:-}")"; printf '%s' "${v:-${SWARM_COMMS_LANE:-mail}}"; }

shr_is_daemon_lane() {
  [ -n "${1:-}" ] || return 1
  case " ${SWARM_DAEMON_LANES:-mail} " in *" $1 "*) return 0 ;; esac
  return 1
}
shr_is_daemon_holder() { shr_is_daemon_lane "$(printf '%s' "${1:-}" | cut -d/ -f2)"; }
shr_comms_label() {
  local l="${1:-}"; [ -n "$l" ] || l="$(shr_comms_lane)"
  if shr_is_daemon_lane "$l"; then printf 'myai-%s' "$l"; else printf '%s' "$l"; fi
}
# shr_master_display <coordinator holder> [detail] — master is the holder's lane
# (the decider; tech on failover); a daemon holder is a rule violation and is never
# called the master.
shr_master_display() {
  local h="${1:-}" l dec m
  dec="$(shr_decider_lane)"; l="$(printf '%s' "$h" | cut -d/ -f2)"
  if [ -z "$l" ]; then
    m="master: nobody holds the swarm-coordinator lease (should be $dec)"
  elif shr_is_daemon_lane "$l"; then
    m="master: NONE — $(shr_comms_label "$l") holds swarm-coordinator, which breaks the rule (should be $dec)"
  elif [ "$l" = "$dec" ]; then
    m="master: $l (decider, phone doorway)"
  else
    m="master: $l (failover — $dec is offline)"
  fi
  printf '%s%s · comms: %s (carries the mail, holds mail-router lease)' "$m" "${2:+ [$2]}" "$(shr_comms_label)"
}

# shr_lane_blocked <lane> → 0 when <lane> may never hold swarm-coordinator:<host>:
# the router (a daemon lane). Failover goes to tech, never to mail.
shr_lane_blocked() { shr_is_daemon_lane "${1:-}"; }

# shr_converge [--check|--dry-run] — make master.<host> say what the roles
# file says. master=<daemon> → agent=<daemon>, no profile; master=<lane> →
# agent=claude, profile ~/.claude-<lane>. decider=/heavy=/comms= are recorded
# too. The existing repo= is kept. A roles file naming a daemon lane (the
# router) as master is refused — it never holds the coordinator lease.
shr_converge() {
  local mode="${1:-}" want decider heavy comms agent prof cur_lane cur_agent cur_dec cur_heavy cur_comms repo f
  command -v smc_write >/dev/null 2>&1 || { echo "swarm roles: swarm_master_config.sh not loaded" >&2; return 1; }
  want="$(shr_get master)"
  if [ -z "$want" ]; then
    echo "swarm roles: $(smc_host) has no line in $(shr_file) — master.<host> left as it is"
    return 0
  fi
  decider="$(shr_decider_lane)"; heavy="$(shr_heavy_lane)"; comms="$(shr_comms_lane)"
  if shr_lane_blocked "$want"; then
    echo "swarm roles: refusing master=$want — a daemon lane (the router) carries the mail and never holds the coordinator lease" >&2
    return 1
  fi
  agent=claude; prof="${SMC_HOME:-$HOME}/.claude-$want"
  cur_lane="$(smc_get lane)"; cur_agent="$(smc_get agent)"
  cur_dec="$(smc_get decider)"; cur_heavy="$(smc_get heavy)"; cur_comms="$(smc_get comms)"
  if [ "$cur_lane" = "$want" ] && [ "$cur_agent" = "$agent" ] && [ "$cur_dec" = "$decider" ] && [ "$cur_heavy" = "$heavy" ] && [ "$cur_comms" = "$comms" ]; then
    echo "swarm roles: $(smc_host) already converged (master=$want decider=$decider heavy=$heavy comms=$comms)"
    return 0
  fi
  case "$mode" in
    --check) echo "swarm roles: $(smc_host) pending — master.<host> says lane=${cur_lane:-none}, roles file says master=$want"; return 20 ;;
    --dry-run) echo "swarm roles: would rewrite $(smc_file): lane ${cur_lane:-none} → $want (decider=$decider heavy=$heavy comms=$comms)"; return 0 ;;
  esac
  repo="$(smc_get repo)"
  smc_write "$agent" "$prof" "${repo:-}" || return 1
  f="$(smc_file)"
  printf 'decider=%s\nheavy=%s\ncomms=%s\nrolesFrom=%s\n' "$decider" "$heavy" "$comms" "config/swarm_roles.txt" >> "$f" || return 1
  echo "swarm roles: $(smc_host) master.<host> rewritten — lane ${cur_lane:-none} → $want (decider=$decider heavy=$heavy comms=$comms)"
  return 0
}
