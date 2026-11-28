#!/usr/bin/env bash
# machine_paths.sh — per-user myAI path setup on THIS machine, checked or fixed.
# One implementation, three callers: `myai setup --machine`, new_mac_setup.sh
# (both `apply`) and `myai doctor` (`check`, read-only).
#
#   machine_paths.sh check   → report only (never writes)
#   machine_paths.sh apply   → fix what is safe, report the rest
#
# Rows on stdout, one per line:  STATUS<TAB>name<TAB>detail
#   STATUS ∈ OK | FIXED | WARN | SKIP     (rc 0 unless a WARN row remains)
#
# Rows:
#   myai-token   ~/.myai/.env carries GATEWAY_LOCAL_TOKEN whenever a local
#                gateway exists. Missing (2026-11-10, home Mac):
#                clients got 401 and Cairn started a duplicate standalone stack.
#                Source: the running gateway container's env, else the
#                framework repo's .env.
#   shell-rc     no shell rc exports MYAI_HOME=<framework checkout>. MYAI_HOME
#                is the per-user STATE dir; the framework has its own name,
#                MYAI_FRAMEWORK_DIR (the .mcp.json bridge looks there first).
#                apply: back up the rc (<rc>.bak-myai-<stamp>), rename the
#                export to MYAI_FRAMEWORK_DIR, print the diff.
#
# Env (tests): MP_RC_FILES (space-separated rc list), MP_DOCKER (docker cmd),
# MP_GATEWAY_CONTAINER (default myai-gateway), MP_FRAMEWORK_DIR (repo whose .env
# to read; default this checkout). bash 3.2-safe.
set -u
MP_HERE="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
# shellcheck source=/dev/null
. "$MP_HERE/lib/myai_home.sh"

MP_MODE="${1:-check}"
case "$MP_MODE" in check|apply) ;; *) echo "usage: machine_paths.sh check|apply" >&2; exit 2 ;; esac
MP_WARN=0
mp_row() { [ "$1" = WARN ] && MP_WARN=1; printf '%s\t%s\t%s\n' "$1" "$2" "$3"; }

# ── myai-token ────────────────────────────────────────────────────────────────
mp_gateway_token() {
  local docker="${MP_DOCKER:-docker}" c="${MP_GATEWAY_CONTAINER:-myai-gateway}" t=""
  if command -v "${docker%% *}" >/dev/null 2>&1; then
    t="$($docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$c" 2>/dev/null \
         | sed -n 's/^GATEWAY_LOCAL_TOKEN=//p' | head -1)"
  fi
  if [ -z "$t" ]; then
    local fw="${MP_FRAMEWORK_DIR:-$(cd "$MP_HERE/.." && pwd)}"
    [ -f "$fw/.env" ] && t="$(sed -n 's/^GATEWAY_LOCAL_TOKEN=//p' "$fw/.env" | head -1 | tr -d '"'"'")"
  fi
  printf '%s' "$t"
}

mp_token() {
  local home envf tok; home="$(myai_state_home)"; envf="$home/.env"
  if grep -q '^GATEWAY_LOCAL_TOKEN=.' "$envf" 2>/dev/null; then
    mp_row OK myai-token "$envf has GATEWAY_LOCAL_TOKEN"; return
  fi
  tok="$(mp_gateway_token)"
  if [ -z "$tok" ]; then
    mp_row SKIP myai-token "no local gateway found (no running ${MP_GATEWAY_CONTAINER:-myai-gateway}, no token in the repo .env)"; return
  fi
  if [ "$MP_MODE" != apply ]; then
    mp_row WARN myai-token "a local gateway exists but $envf has no GATEWAY_LOCAL_TOKEN — clients get 401 (fix: myai setup --machine)"; return
  fi
  if ! { mkdir -p "$home" && touch "$envf" && chmod 600 "$envf"; }; then mp_row WARN myai-token "could not write $envf"; return; fi
  local hdr=""; [ -s "$envf" ] || hdr="# myAI machine-local secrets — mirrors the local gateway's GATEWAY_LOCAL_TOKEN (machine_paths.sh)"
  { [ -z "$hdr" ] || echo "$hdr"; echo "GATEWAY_LOCAL_TOKEN=$tok"; } >> "$envf"
  mp_row FIXED myai-token "wrote GATEWAY_LOCAL_TOKEN to $envf (from the local gateway)"
}

# ── shell-rc ─────────────────────────────────────────────────────────────────
# _mp_rc_value <line> → the MYAI_HOME value with quotes stripped and $HOME / ~
# expanded (nothing else is evaluated — an rc line is never executed).
_mp_rc_value() {
  local v
  v="$(printf '%s\n' "$1" | sed -E 's/^[[:space:]]*(export[[:space:]]+)?MYAI_HOME=//; s/[[:space:]]+#.*$//; s/^["'"'"']//; s/["'"'"'];?$//; s/;$//')"
  case "$v" in "~"/*) v="$HOME/${v#\~/}" ;; esac
  v="${v//\$\{HOME\}/$HOME}"; v="${v//\$HOME/$HOME}"
  printf '%s' "$v"
}

mp_shell_rc() {
  local rcs="${MP_RC_FILES:-$HOME/.zshenv $HOME/.zprofile $HOME/.zshrc $HOME/.bash_profile $HOME/.bashrc $HOME/.profile}"
  local rc found=0 line val
  for rc in $rcs; do
    [ -f "$rc" ] || continue
    # Only the MYAI_HOME lines that name a framework checkout — a real state
    # dir export is left alone.
    local nums="" first=""
    while IFS= read -r line; do
      [ -n "$line" ] || continue
      val="$(_mp_rc_value "${line#*:}")"
      myai_home_is_framework "$val" || continue
      nums="$nums ${line%%:*}"; [ -n "$first" ] || first="${line%%:*} ($val)"
    done <<EOF_RC
$(grep -nE '^[[:space:]]*(export[[:space:]]+)?MYAI_HOME=' "$rc")
EOF_RC
    [ -n "$nums" ] || continue
    found=1
    if [ "$MP_MODE" != apply ]; then
      mp_row WARN shell-rc "$rc:$first exports MYAI_HOME as a framework checkout (MYAI_HOME is the state dir) — fix: myai setup --machine"
      continue
    fi
    local bak; bak="$rc.bak-myai-$(date +%Y%m%d%H%M%S)"
    cp -p "$rc" "$bak" || { mp_row WARN shell-rc "could not back up $rc"; continue; }
    # Rename every MYAI_HOME=<that value> export to MYAI_FRAMEWORK_DIR; if the rc
    # already sets MYAI_FRAMEWORK_DIR, comment the old line out instead.
    local has_fw=0; grep -qE '^[[:space:]]*(export[[:space:]]+)?MYAI_FRAMEWORK_DIR=' "$rc" && has_fw=1
    # shellcheck disable=SC2086  # $nums is a deliberate word-split list of line numbers
    python3 - "$rc" "$has_fw" $nums <<'PY' || { cp -p "$bak" "$rc"; mp_row WARN shell-rc "rewrite of $rc failed — restored from $bak"; continue; }
import re, sys
rc, has_fw = sys.argv[1], sys.argv[2] == "1"
targets = {int(n) for n in sys.argv[3:]}
pat = re.compile(r'^(\s*)(export\s+)?MYAI_HOME=(.*)$')
out = []
for i, l in enumerate(open(rc).read().split('\n'), 1):
    m = pat.match(l) if i in targets else None
    if m:
        if has_fw:
            l = '# ' + l + '   # migrated by myai (machine_paths.sh): MYAI_HOME is the state dir'
        else:
            out.append(m.group(1) + '# migrated by myai (machine_paths.sh): MYAI_HOME is the per-user state dir (~/.myai)')
            l = m.group(1) + 'export MYAI_FRAMEWORK_DIR=' + m.group(3)
    out.append(l)
open(rc, 'w').write('\n'.join(out))
PY
    mp_row FIXED shell-rc "$rc: MYAI_HOME=<framework> → MYAI_FRAMEWORK_DIR (backup $bak); open a new shell to pick it up"
    diff -u "$bak" "$rc" | sed 's/^/    /' >&2
  done
  [ "$found" = 1 ] || mp_row OK shell-rc "no shell rc exports MYAI_HOME as a framework checkout"
}

mp_token
mp_shell_rc
[ "$MP_WARN" = 0 ]
