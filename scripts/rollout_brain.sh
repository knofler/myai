#!/usr/bin/env bash
# rollout_brain.sh — roll the "Give it a brain" template (templates/brain/) out to repos.
#
# BYO AI key + model as a standard service: parseBrain SSRF guard, brainComplete,
# BrainPanel UI. See skills/add-brain/SKILL.md for the per-app wiring that follows.
#
# Usage:
#   scripts/rollout_brain.sh [--apply] [--base <branch>] [--all | <repo-path|repo-name>...]
#
# Default is DRY-RUN: reports what would change per repo, touches nothing.
# --apply   copies the template into a throwaway git worktree cut from origin/<base>,
#           commits on branch chore/add-brain, pushes it and opens a PR into <base>.
# --base    PR target branch (default: test). Never main.
# --all     every repo in config/managed_repos.txt.
#
# Per repo, SKIP (never fail the run) when: path/.git missing, no root `app/` dir
# (only the Next.js app-router-at-root layout is supported), or brain already present.
# Env: ROLLOUT_BRAIN_NO_PR=1 pushes the branch but skips `gh pr create` (tests use it).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
TEMPLATE="${BRAIN_TEMPLATE_DIR:-$ROOT/templates/brain}"
MANAGED="$ROOT/config/managed_repos.txt"
BRANCH="chore/add-brain"
BASE="test"
APPLY=0
ALL=0
TARGETS=()

GREEN=$'\033[32m'; YELLOW=$'\033[33m'; RED=$'\033[31m'; DIM=$'\033[2m'; RST=$'\033[0m'
[[ -t 1 ]] || { GREEN=""; YELLOW=""; RED=""; DIM=""; RST=""; }

usage() { sed -n '2,19p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --apply) APPLY=1 ;;
    --all) ALL=1 ;;
    --base) BASE="${2:?--base needs a branch}"; shift ;;
    -h|--help) usage; exit 0 ;;
    -*) echo "unknown flag: $1" >&2; usage >&2; exit 2 ;;
    *) TARGETS+=("$1") ;;
  esac
  shift
done

if [[ "$BASE" == "main" ]]; then
  echo "refusing: --base main (all code goes to test first)" >&2
  exit 2
fi
if [[ ! -f "$TEMPLATE/app/lib/brain/types.ts" ]]; then
  echo "template missing: $TEMPLATE/app/lib/brain/types.ts" >&2
  exit 2
fi

expand() { local p="$1"; printf '%s' "${p/#\~/$HOME}"; }

if [[ $ALL -eq 1 ]]; then
  while IFS= read -r line; do
    line="${line%%#*}"
    line="$(printf '%s' "$line" | awk '{print $1}')"
    [[ -n "$line" ]] && TARGETS+=("$line")
  done < "$MANAGED"
fi

if [[ ${#TARGETS[@]} -eq 0 ]]; then
  echo "no repos given (pass paths/names or --all)" >&2
  usage >&2
  exit 2
fi

resolve() {
  local t="$1" p
  p="$(expand "$t")"
  if [[ -d "$p" ]]; then printf '%s' "$p"; return 0; fi
  if [[ -f "$MANAGED" ]]; then
    while IFS= read -r line; do
      line="${line%%#*}"
      line="$(printf '%s' "$line" | awk '{print $1}')"
      [[ -z "$line" ]] && continue
      p="$(expand "$line")"
      if [[ "$(basename "$p")" == "$t" && -d "$p" ]]; then printf '%s' "$p"; return 0; fi
    done < "$MANAGED"
  fi
  return 1
}

n_ok=0; n_skip=0; n_fail=0

report() { printf '%s\n' "$1"; }

do_repo() {
  local target="$1" repo name
  if ! repo="$(resolve "$target")"; then
    report "${YELLOW}SKIP${RST}  $target — path not found"; n_skip=$((n_skip+1)); return 0
  fi
  name="$(basename "$repo")"
  if [[ ! -e "$repo/.git" ]]; then
    report "${YELLOW}SKIP${RST}  $name — no .git"; n_skip=$((n_skip+1)); return 0
  fi
  if [[ ! -d "$repo/app" ]]; then
    report "${YELLOW}SKIP${RST}  $name — no root app/ dir (unsupported layout)"; n_skip=$((n_skip+1)); return 0
  fi
  if [[ -f "$repo/app/lib/brain/types.ts" ]]; then
    report "${YELLOW}SKIP${RST}  $name — brain already present"; n_skip=$((n_skip+1)); return 0
  fi
  if [[ $APPLY -eq 0 ]]; then
    report "${GREEN}WOULD${RST} $name — add templates/brain/{app,components,tests} -> PR into $BASE"
    n_ok=$((n_ok+1)); return 0
  fi

  local remote="origin" wt
  if ! git -C "$repo" fetch "$remote" "$BASE" >/dev/null 2>&1; then
    report "${RED}FAIL${RST}  $name — cannot fetch $remote/$BASE"; n_fail=$((n_fail+1)); return 0
  fi
  wt="$(mktemp -d)/wt"
  if ! git -C "$repo" worktree add -q -B "$BRANCH" "$wt" "$remote/$BASE" >/dev/null 2>&1; then
    report "${RED}FAIL${RST}  $name — cannot create worktree on $BRANCH"; n_fail=$((n_fail+1)); return 0
  fi
  local sub
  for sub in app components tests; do
    mkdir -p "$wt/$sub"
    cp -a "$TEMPLATE/$sub/." "$wt/$sub/"
  done
  git -C "$wt" add app components tests
  if git -C "$wt" diff --cached --quiet; then
    report "${YELLOW}SKIP${RST}  $name — nothing to commit"; n_skip=$((n_skip+1))
  else
    git -C "$wt" commit -q -m "feat(brain): add BYO AI key + model service (templates/brain)" \
      -m "Rolled out by scripts/rollout_brain.sh. Wiring steps: skills/add-brain/SKILL.md."
    if git -C "$wt" push -q -u "$remote" "$BRANCH" >/dev/null 2>&1; then
      if [[ "${ROLLOUT_BRAIN_NO_PR:-0}" == "1" ]]; then
        report "${GREEN}PUSHED${RST} $name — $BRANCH (PR skipped)"
      elif (cd "$wt" && gh pr create --base "$BASE" --head "$BRANCH" \
              --title "feat(brain): add BYO AI key + model service" \
              --body "Adds the standard Give-it-a-brain service (parseBrain SSRF guard, brainComplete, BrainPanel). Key stays in the browser; never stored or logged server-side. Wire it per skills/add-brain/SKILL.md." >/dev/null 2>&1); then
        report "${GREEN}PR${RST}    $name — $BRANCH -> $BASE"
      else
        report "${YELLOW}WARN${RST}  $name — pushed $BRANCH but gh pr create failed"
      fi
      n_ok=$((n_ok+1))
    else
      report "${RED}FAIL${RST}  $name — push failed"; n_fail=$((n_fail+1))
    fi
  fi
  git -C "$repo" worktree remove --force "$wt" >/dev/null 2>&1 || true
  git -C "$repo" branch -D "$BRANCH" >/dev/null 2>&1 || true
}

mode="DRY-RUN"; [[ $APPLY -eq 1 ]] && mode="APPLY"
report "${DIM}rollout_brain: $mode, base=$BASE, ${#TARGETS[@]} target(s)${RST}"
for t in "${TARGETS[@]}"; do do_repo "$t"; done
report "${DIM}summary: ok=$n_ok skipped=$n_skip failed=$n_fail${RST}"
[[ $n_fail -eq 0 ]]
