#!/usr/bin/env bash
# commit_guard.sh — refuse to commit a staged tree that carries conflict
# markers or JSON that will not parse.
#
# 2026-11-23: three fleet repos (names withheld) held
# "<<<<<<< Updated upstream / >>>>>>> Stashed changes" blocks in
# .claude/settings.json, AI/config/session-limits.json, hooks/pre-tool/*.sh
# (incl. 01-block-push-main.sh — the push-to-main rail, dead on a bash syntax
# error) and docs — all committed by update_all.sh's "chore: sync AI framework"
# on 2026-09-04. stash_pop_safe (2026-10-18) closed the stash-pop path, but
# nothing checked WHAT was staged: markers from any other source (a Dropbox
# conflicted copy, a half-resolved tree) would still be committed and pushed.
# This is the commit-time backstop: it inspects the INDEX, not the worktree.
#
# staged_tree_ok <repo>
#   rc 0 → nothing staged is broken
#   rc 1 → at least one staged file has a git conflict-marker line
#          (^<<<<<<< , ^>>>>>>> ), is *.json that will not parse, or is a
#          bash script (*.sh / bash shebang) that fails `bash -n`;
#          one "commit_guard: <reason>: <path>" line per offender on stderr.
#          Reasons: "conflict markers", "invalid JSON", "shell syntax".
# Read-only (never touches the index or worktree). bash 3.2-safe; never trips
# a caller's `set -e`.

_cg_json_ok() {  # stdin = JSON text
  if command -v python3 >/dev/null 2>&1; then
    python3 -c 'import json,sys; json.load(sys.stdin)' >/dev/null 2>&1
  elif command -v jq >/dev/null 2>&1; then
    jq empty >/dev/null 2>&1
  else
    return 0   # no parser available — the marker scan still runs
  fi
}

_cg_is_bash() {  # $1 = path, $2 = file holding the staged blob
  local first=""
  IFS= read -r first < "$2" 2>/dev/null || true
  case "$first" in
    '#!'*bash*) return 0 ;;
    '#!'*) return 1 ;;          # declares another interpreter (sh, zsh, python…)
  esac
  case "$1" in *.sh|*.bash) return 0 ;; esac
  return 1
}

staged_tree_ok() {
  local repo="$1" f bad=0 blob
  # Each staged blob goes to a temp file once: piping `git show` into a reader
  # that stops early (grep -q) can SIGPIPE git, and under a caller's
  # `set -o pipefail` that turns a hit into a miss on a large file.
  blob="$(mktemp "${TMPDIR:-/tmp}/commitguard.XXXXXX")" || return 0
  while IFS= read -r -d '' f; do
    [ -n "$f" ] || continue
    git -C "$repo" show ":$f" > "$blob" 2>/dev/null || continue
    if grep -qE '^(<<<<<<<|>>>>>>>)( |$)' "$blob"; then
      printf 'commit_guard: conflict markers: %s\n' "$f" >&2; bad=1; continue
    fi
    case "$f" in
      *.json)
        if ! _cg_json_ok < "$blob"; then
          printf 'commit_guard: invalid JSON: %s\n' "$f" >&2; bad=1
        fi ;;
    esac
    # A staged bash script that will not parse (2026-09-04: the push-to-main
    # rail hooks/pre-tool/01-block-push-main.sh died on a syntax error). Only
    # files that are bash by shebang, or *.sh with no other shebang.
    if _cg_is_bash "$f" "$blob" && ! bash -n "$blob" 2>/dev/null; then
      printf 'commit_guard: shell syntax: %s\n' "$f" >&2; bad=1
    fi
  done < <(git -C "$repo" diff --cached --name-only -z --diff-filter=ACMR 2>/dev/null)
  rm -f "$blob"
  return "$bad"
}
