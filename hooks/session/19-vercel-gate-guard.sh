#!/bin/bash
set +e
# 19-vercel-gate-guard.sh — fleet Vercel deploy-gate enforcement (anti-rogue).
#
# Every managed repo MUST build on `main` only (vercel.json: deploymentEnabled
# deny-by-default {"**":false, main:true} + an ignoreCommand build-only-main guard). Without it a
# repo deploys on every push to every branch; summed account-wide that blows the
# Vercel 100/day cap and blocks production.
#
# WHAT THIS CHECKS (since 2026-06-18 — closes the old local-only blind spot):
# the gate that actually PREVENTS burn is the one live on the branch that receives
# pushes (origin/test) — Vercel reads ignoreCommand from the deployed commit. So
# this hook now classifies BOTH:
#   • origin/test  — the burn layer. ungated here  => 🔴 ROGUE (burning now).
#   • local tree   — if gated locally but origin/test isn't  => 🟡 unpushed (fix: push).
# Uses cached refs (no fetch) so it stays fast. Master repo only. Non-fatal.

REPO_ROOT="$(cd "$(dirname "$0")/../.." 2>/dev/null && pwd)"
TRACK="$REPO_ROOT/config/managed_repos.txt"
[ -f "$TRACK" ] || exit 0   # not the master repo → no-op
command -v jq >/dev/null 2>&1 || exit 0

# ADR-021 Phase 3: enumerate the fleet via the shared resolver when available
# (gateway DB roster preferred, txt seed fallback). The inline parse below
# stays as the no-lib fallback — hermetic tests copy this hook alone into a
# sandbox master repo where scripts/lib/repo_paths.sh does not exist.
[ -f "$REPO_ROOT/scripts/lib/repo_paths.sh" ] && . "$REPO_ROOT/scripts/lib/repo_paths.sh" 2>/dev/null

fleet_roster() {
  if declare -F repo_paths >/dev/null 2>&1; then
    repo_paths
    return
  fi
  while IFS= read -r raw || [ -n "$raw" ]; do
    case "$raw" in ''|\#*) continue;; esac
    echo "$raw" | grep -qiE 'NEVER write outside|AI folder only|NEVER push' && continue
    line="${raw%%#*}"; eval echo "$(echo "$line" | xargs)"
  done < "$TRACK"
}

# Read-only repos (seed lines carrying "AI folder only / NEVER push" guidance)
# are excluded from gating BY NAME — the resolver strips trailing comments, so
# the guidance must be re-read from the seed txt. Flagging such a repo rogue
# would tell an agent to commit+push a vercel.json there, which is forbidden.
readonly_names="$(grep -iE 'NEVER write outside|AI folder only|NEVER push' "$TRACK" 2>/dev/null \
  | sed 's/[[:space:]]*#.*$//' \
  | while IFS= read -r l; do l="$(echo "$l" | xargs 2>/dev/null)"; [ -n "$l" ] && basename "$l"; done)"
is_readonly_repo() { [ -n "$readonly_names" ] && printf '%s\n' "$readonly_names" | grep -qx "$1"; }

# AI_RULES §11b — every Vercel-linked repo must deploy from GitHub with production
# branch main (incident plank + skyscrawl 2026-11-24). The check is personal's
# shared scripts/lib/vercel_git.sh; it costs one API call per linked repo, so a
# session hook never waits on it: results live in a cache refreshed in the
# background once it is older than VERCEL_GIT_TTL (default 6h). VERCEL_GIT_SYNC=1
# refreshes inline (tests). No lib → silent no-op.
VG_LIB="$REPO_ROOT/scripts/lib/vercel_git.sh"
VG_CACHE="${VERCEL_GIT_CACHE:-$HOME/.myai/cache/vercel_git_link.tsv}"
VG_TTL="${VERCEL_GIT_TTL:-21600}"
vg_linked=""   # newline list of "<name>\t<path>" for Vercel-linked repos
vg_refresh() { # writes "<name>\t<rc>\t<status>" per linked repo, atomically
  # shellcheck disable=SC1090
  . "$VG_LIB" 2>/dev/null || return 0
  declare -F vercel_git_status >/dev/null 2>&1 || return 0
  mkdir -p "$(dirname "$VG_CACHE")" 2>/dev/null || return 0
  local tmp="$VG_CACHE.$$" n p st rc
  : > "$tmp" || return 0
  while IFS="$(printf '\t')" read -r n p; do
    [ -n "$n" ] || continue
    rc=0; st="$(vercel_git_status "$p/.vercel/project.json" 2>/dev/null)" || rc=$?
    printf '%s\t%s\t%s\n' "$n" "$rc" "$st" >> "$tmp"
  done <<EOF_VG
$vg_linked
EOF_VG
  mv -f "$tmp" "$VG_CACHE"
}
vg_cache_age() { # seconds since the cache was written; huge when absent
  [ -f "$VG_CACHE" ] || { echo 999999999; return; }
  local m; m="$(stat -c %Y "$VG_CACHE" 2>/dev/null || stat -f %m "$VG_CACHE" 2>/dev/null || echo 0)"
  echo $(( $(date +%s) - m ))
}

# Only a repo git-linked to a real Vercel project can burn deployments (2026-11-26,
# mail-1b674510). medialive-api/-app/-cdk/-lambda and mediaStreaming_CDK have a
# package.json but no Vercel project in any scope; AZURE's api/docker have a
# local vercel.json but no project. Flagging them made the banner cry wolf.
# The linked set is every GitHub owner/repo a Vercel project in ANY scope is
# linked to (vercel_linked_slugs), cached and refreshed in the background like
# the git-link cache. No cache yet (no token / first run) → fall back to the
# web-marker check below, so a real gap is never hidden.
VL_CACHE="${VERCEL_LINKED_CACHE:-$HOME/.myai/cache/vercel_linked_slugs.txt}"
vl_refresh() { # writes only on a complete answer from every scope
  # shellcheck disable=SC1090
  . "$VG_LIB" 2>/dev/null || return 0
  declare -F vercel_linked_slugs >/dev/null 2>&1 || return 0
  mkdir -p "$(dirname "$VL_CACHE")" 2>/dev/null || return 0
  local tmp="$VL_CACHE.$$"
  if vercel_linked_slugs > "$tmp" 2>/dev/null; then mv -f "$tmp" "$VL_CACHE"; else rm -f "$tmp"; fi
}
if [ -f "$VG_LIB" ] && [ "${VERCEL_LINKED_REFRESH:-1}" = 1 ]; then
  vl_age=999999999
  [ -f "$VL_CACHE" ] && vl_age=$(( $(date +%s) - $(stat -c %Y "$VL_CACHE" 2>/dev/null || stat -f %m "$VL_CACHE" 2>/dev/null || echo 0) ))
  if [ "${VERCEL_GIT_SYNC:-0}" = 1 ]; then vl_refresh
  elif [ "$vl_age" -gt "$VG_TTL" ]; then ( vl_refresh ) >/dev/null 2>&1 &
  fi
fi
origin_slug() { # origin URL → lowercase "owner/repo" (https, ssh or a local path)
  local u; u="$(git -C "$1" remote get-url origin 2>/dev/null)" || return 1
  u="${u%/}"; u="${u%.git}"; u="${u//://}"
  printf '%s/%s\n' "$(basename "$(dirname "$u")")" "$(basename "$u")" | tr '[:upper:]' '[:lower:]'
}
is_vercel_linked() { # 0 linked, 1 not linked; no cache → 0 (unknown: keep checking)
  [ -f "$VL_CACHE" ] || return 0
  grep -qxF "$(origin_slug "$1")" "$VL_CACHE"
}

# Classify a ref's vercel.json: prints GATED | WEAK | UNGATED | NOFILE
classify() { # $1=dir $2=ref ("" = working tree)
  local content
  if [ -z "$2" ]; then
    [ -f "$1/vercel.json" ] || { echo NOFILE; return; }
    content="$(cat "$1/vercel.json" 2>/dev/null)"
  else
    git -C "$1" cat-file -e "$2:vercel.json" 2>/dev/null || { echo NOFILE; return; }
    content="$(git -C "$1" show "$2:vercel.json" 2>/dev/null)"
  fi
  printf '%s' "$content" | jq -e '.git.deploymentEnabled.test==false' >/dev/null 2>&1 || { echo UNGATED; return; }
  # GATED = deny-by-default ("**":false — every non-main branch, lane/* and
  # dependabot/* included, creates NO deployment) AND an ignoreCommand. test:false
  # alone leaks every unlisted branch (2026-11-26: 100 deploys/24h, prod blocked).
  printf '%s' "$content" | jq -e '.git.deploymentEnabled["**"]==false and ((.ignoreCommand // "")|length>0)' >/dev/null 2>&1 && echo GATED || echo WEAK
}

rogue=""; unpushed=""; weak=""; n_rogue=0; n_unpushed=0; n_weak=0
while IFS= read -r d || [ -n "$d" ]; do
  [ -n "$d" ] || continue
  [ -d "$d/.git" ] || continue
  git -C "$d" remote get-url origin >/dev/null 2>&1 || continue   # no remote → can't git-deploy

  # A repo with no web-app markers cannot deploy to Vercel AT ALL, so a missing
  # vercel.json there means "nothing to gate" — not "burning quota". Without this
  # gate, every docs/ops repo lands in the 🔴 ROGUE list and the banner cries wolf
  # every single session (TNEW-OPS — monitoring reports, no package.json — did
  # exactly that until 2026-08-24). Mirrors CLAUDE.md's web-project detection.
  is_web=0
  for _m in package.json next.config.js next.config.mjs next.config.ts next.config.cjs vercel.json .vercel; do
    if [ -e "$d/$_m" ] || git -C "$d" cat-file -e "origin/test:$_m" 2>/dev/null \
                       || git -C "$d" cat-file -e "origin/main:$_m" 2>/dev/null \
                       || git -C "$d" cat-file -e "origin/master:$_m" 2>/dev/null; then
      is_web=1; break
    fi
  done
  [ "$is_web" = 1 ] || continue

  name="$(basename "$d")"
  is_readonly_repo "$name" && continue
  is_vercel_linked "$d" || continue   # no Vercel project linked to this repo → cannot deploy
  [ -f "$d/.vercel/project.json" ] && vg_linked="$vg_linked$name	$d
"
  # The burn layer is whichever branch actually receives day-to-day pushes.
  # Most fleet repos use `origin/test`; a multi-remote repo whose `test` branch
  # lives on a non-origin remote (e.g. when `origin` is a legacy upstream with
  # only `master`) resolves `<remote>/test`; a repo with no `test` branch at all
  # ships feature-branch → `main` (or `master`) and burns there instead.
  burn_ref=""
  if git -C "$d" rev-parse --verify -q origin/test >/dev/null 2>&1; then
    burn_ref=origin/test
  else
    burn_ref="$(git -C "$d" for-each-ref --format='%(refname:short)' 'refs/remotes/*/test' 2>/dev/null | head -n 1)"
  fi
  if [ -z "$burn_ref" ]; then
    if git -C "$d" rev-parse --verify -q origin/main >/dev/null 2>&1; then
      burn_ref=origin/main
    elif git -C "$d" rev-parse --verify -q origin/master >/dev/null 2>&1; then
      burn_ref=origin/master
    else
      burn_ref=origin/main
    fi
  fi
  remote_state="$(classify "$d" "$burn_ref")"
  local_state="$(classify "$d" "")"
  case "$remote_state" in
    GATED) : ;;  # ✅ burn-safe on the branch that receives pushes
    WEAK)
      # test:false but not deny-by-default ("**":false) or no ignoreCommand —
      # lane/*, dependabot/*, claude/* pushes still create deployments
      weak="$weak $name"; n_weak=$((n_weak+1)) ;;
    UNGATED|NOFILE)
      # not gated on origin/test. If gated locally → just needs a push; else truly rogue.
      if [ "$local_state" = "GATED" ] || [ "$local_state" = "WEAK" ]; then
        unpushed="$unpushed $name"; n_unpushed=$((n_unpushed+1))
      else
        rogue="$rogue $name"; n_rogue=$((n_rogue+1))
      fi ;;
  esac
done < <(fleet_roster)

nolink=""; badprod=""; stale=""; n_nolink=0; n_badprod=0; n_stale=0
if [ -f "$VG_LIB" ] && [ -n "$vg_linked" ]; then
  if [ "${VERCEL_GIT_SYNC:-0}" = 1 ]; then
    vg_refresh
  elif [ "$(vg_cache_age)" -gt "$VG_TTL" ]; then
    ( vg_refresh ) >/dev/null 2>&1 &   # next session reads the fresh result
  fi
  if [ -f "$VG_CACHE" ]; then
    while IFS="$(printf '\t')" read -r n rc st; do
      [ -n "$n" ] || continue
      # only repos still linked + tracked this run (the cache may be older)
      printf '%s\n' "$vg_linked" | cut -f1 | grep -qx "$n" || continue
      case "$rc" in
        1) nolink="$nolink $n"; n_nolink=$((n_nolink+1)) ;;
        2) badprod="$badprod $n(${st##* })"; n_badprod=$((n_badprod+1)) ;;
        4) stale="$stale $n"; n_stale=$((n_stale+1)) ;;
      esac
    done < "$VG_CACHE"
  fi
fi

if [ "$n_rogue" -eq 0 ] && [ "$n_unpushed" -eq 0 ] && [ "$n_weak" -eq 0 ] \
   && [ "$n_nolink" -eq 0 ] && [ "$n_badprod" -eq 0 ] && [ "$n_stale" -eq 0 ]; then
  echo "Vercel Gate Guard: all managed repos gated build-only-main on their burn branch (no burn)."
  exit 0
fi

echo "!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!"
echo "  VERCEL GATE GUARD — fleet gate gaps detected:"
[ "$n_rogue"   -gt 0 ] && { echo "   🔴 ROGUE (deploying previews on every push, burning quota NOW):"; echo "      $rogue"; }
[ "$n_unpushed" -gt 0 ] && { echo "   🟡 GATED LOCALLY but NOT on the burn branch yet (fix: commit+push/merge the gate):"; echo "      $unpushed"; }
[ "$n_weak"    -gt 0 ] && { echo "   🟠 WEAK on burn branch (not deny-by-default \"**\":false, or no ignoreCommand — lane/dependabot branches still deploy):"; echo "      $weak"; }
[ "$n_nolink"  -gt 0 ] && { echo "   🔴 NO GIT LINK (Vercel project never connected to GitHub — merges deploy nothing):"; echo "      $nolink"; }
[ "$n_badprod" -gt 0 ] && { echo "   🔴 PRODUCTION BRANCH NOT main (prod follows the wrong branch):"; echo "      $badprod"; }
[ "$n_stale"   -gt 0 ] && { echo "   🟠 STALE .vercel LINK (Vercel project not found — remove .vercel/ or re-link):"; echo "      $stale"; }
echo ""
echo "  FIX rogue/weak: ./scripts/rollout_ci_thrift.sh --apply  (then commit + push each)"
echo "  FIX unpushed:   cd <repo> && push the gate to its burn branch (test, or main where there is no test)"
echo "  FIX git link / prod branch: . scripts/lib/vercel_git.sh && vercel_git_ensure <repo> <owner/repo>"
echo "!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!"
exit 0
