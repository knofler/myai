#!/usr/bin/env bash
# ai_notes_chore.sh — bring one public / guarded-org repo in line with
# AI_RULES §22: ignore the AI-notes paths and stop tracking them.
#
#   ai_notes_chore.sh <repo-path>            # DRY-RUN (default): show what would change
#   ai_notes_chore.sh <repo-path> --apply    # branch, commit, push, open a PR to test
#
# --apply works in a throwaway worktree, so the repo's own checkout is untouched:
#   1. git fetch origin test; branch chore/<yymmdd>-ignore-ai-notes off origin/test
#   2. append the missing ignore lines to .gitignore
#   3. git rm -r --cached the tracked AI-notes paths (the files stay on disk)
#   4. commit "chore: keep AI notes and local agent state out of the repo"
#   5. push the branch and open a PR to test
# It never merges, never touches main, never rewrites history. Refuses when the
# repo is private / the framework, when origin/test is missing, or when the
# chore branch already exists on origin.
#
# ⚠ When the PR merges, `git pull` in any OTHER checkout of the repo deletes that
# checkout's copies of the untracked files (git removes files a merge stops
# tracking). Copy AI/ aside before pulling (cp -a AI /tmp/AI.keep), or run
# `git rm -r --cached AI` there first. The PR body says so.
#
# Exit: 0 done / nothing to do · 1 refused or failed · 2 usage.
# Env: AI_NOTES_GH (gh binary), AI_NOTES_CHORE_DATE (yymmdd, tests).
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=scripts/lib/ai_notes.sh
. "$HERE/lib/ai_notes.sh"

REPO="" APPLY=0
for a in "$@"; do
  case "$a" in
    --apply) APPLY=1 ;;
    -h|--help) sed -n '2,24p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) echo "ai_notes_chore: unknown flag $a" >&2; exit 2 ;;
    *) if [ -n "$REPO" ]; then echo "ai_notes_chore: one repo at a time" >&2; exit 2; fi
       REPO="$a" ;;
  esac
done
[ -n "$REPO" ] || { echo "usage: ai_notes_chore.sh <repo-path> [--apply]" >&2; exit 2; }
TOP="$(git -C "$REPO" rev-parse --show-toplevel 2>/dev/null)" || { echo "ai_notes_chore: $REPO is not a git repo" >&2; exit 1; }

CLS="$(ai_notes_repo_class "$TOP")"
if ! ai_notes_class_is_guarded "$CLS"; then
  echo "ai_notes_chore: $(basename "$TOP") is a $CLS repo — §22 ignore rule does not apply; nothing to do."
  exit 0
fi
SLUG="$(ai_notes_repo_slug "$TOP" 2>/dev/null)"; [ -n "$SLUG" ] || SLUG="$(basename "$TOP")"
BRANCH="chore/${AI_NOTES_CHORE_DATE:-$(date +%y%m%d)}-ignore-ai-notes"
MSG="chore: keep AI notes and local agent state out of the repo"

# Computed against origin/test, which is what the PR changes.
git -C "$TOP" fetch -q origin test 2>/dev/null
if ! git -C "$TOP" rev-parse -q --verify refs/remotes/origin/test >/dev/null; then
  echo "ai_notes_chore: $SLUG has no origin/test branch — refusing (never targets main)." >&2
  exit 1
fi
TRACKED="$(git -C "$TOP" ls-tree -r --name-only refs/remotes/origin/test | ai_notes_filter)"
# Ignore check against origin/test's committed .gitignore.
SCR="$(mktemp -d -t ai-notes-chore.XXXXXX)"; trap 'rm -rf "$SCR"' EXIT
git -C "$TOP" show refs/remotes/origin/test:.gitignore > "$SCR/gitignore.test" 2>/dev/null || : > "$SCR/gitignore.test"
MISSING="$(ai_notes_missing_ignores "$TOP" "$SCR/gitignore.test")"

echo "AI notes chore for $SLUG ($CLS) against origin/test"
if [ -z "$TRACKED" ] && [ -z "$MISSING" ]; then
  echo "  🟩 already compliant: ignore lines present, nothing tracked. Nothing to do."
  exit 0
fi
[ -n "$MISSING" ] && { echo "  .gitignore does not ignore:"; printf '%s\n' "$MISSING" | sed 's/^/    - /'; echo "  lines to add:"; ai_notes_ignore_lines | sed 's/^/    | /'; }
if [ -n "$TRACKED" ]; then
  echo "  untrack (git rm --cached, files stay on disk): $(printf '%s\n' "$TRACKED" | wc -l | tr -d ' ') path(s)"
  printf '%s\n' "$TRACKED" | head -15 | sed 's/^/    - /'
  [ "$(printf '%s\n' "$TRACKED" | wc -l)" -gt 15 ] && echo "    …"
  echo "  ⚠ after merge, other checkouts lose their local copies on git pull — copy AI/ aside first."
fi
echo "  branch: $BRANCH (off origin/test) · commit: \"$MSG\" · PR → test"
if [ "$APPLY" = 0 ]; then
  echo "  DRY-RUN — nothing changed. Re-run with --apply to open the PR."
  exit 0
fi

if git -C "$TOP" ls-remote --exit-code --heads origin "$BRANCH" >/dev/null 2>&1; then
  echo "ai_notes_chore: $BRANCH already exists on origin — refusing to overwrite." >&2
  exit 1
fi
WT="$SCR/wt"
git -C "$TOP" worktree add -q -b "$BRANCH" "$WT" refs/remotes/origin/test || { echo "ai_notes_chore: worktree add failed" >&2; exit 1; }
cleanup_wt() { git -C "$TOP" worktree remove --force "$WT" >/dev/null 2>&1; }
trap 'cleanup_wt; rm -rf "$SCR"' EXIT

if [ -n "$MISSING" ]; then
  gi="$WT/.gitignore" sep=""
  if [ -s "$gi" ]; then
    sep=$'\n'
    [ -n "$(tail -c1 "$gi")" ] && sep=$'\n\n'
  fi
  printf '%s%s\n' "$sep" "$(ai_notes_ignore_lines)" >> "$gi"
  git -C "$WT" add .gitignore
fi
if [ -n "$TRACKED" ]; then
  printf '%s\n' "$TRACKED" | while IFS= read -r p; do git -C "$WT" rm -r -q --cached -- "$p"; done
fi
git -C "$WT" commit -q -m "$MSG" -m "AI_RULES §22 (operator HARD RULE 2026-11-11): AI notes go to the brain, never into a public or guarded-org repo. Adds the ignore lines and untracks the AI-notes paths; files stay on disk, history is not rewritten." \
  || { echo "ai_notes_chore: commit failed" >&2; exit 1; }
git -C "$WT" push -q -u origin "$BRANCH" || { echo "ai_notes_chore: push failed" >&2; exit 1; }

BODY="$(cat <<EOF
AI_RULES §22 (operator HARD RULE, 2026-11-11): AI notes go to the brain first and are never committed to a public or guarded-org repo.

- \`.gitignore\`: adds the AI-notes block (\`/AI/\`, \`AI_AGENT_HANDOFF.md\`, \`/schedule.json\`, \`.claude/settings.local.json\`, \`.claude/scheduled_tasks.lock\`)
- untracks $(printf '%s\n' "$TRACKED" | grep -c . | tr -d ' ') AI-notes path(s) with \`git rm --cached\`. The files stay on disk, and history is not rewritten.

> ⚠ **Before pulling this in any other checkout**, copy \`AI/\` aside (\`cp -a AI /tmp/AI.keep\`) or run \`git rm -r --cached AI\` there first. Otherwise git deletes the local copies of the files this PR stops tracking.

Opened by \`scripts/ai_notes_chore.sh\`. Merge to \`test\`; the next prod PR carries it to \`main\`.
EOF
)"
url="$("${AI_NOTES_GH:-gh}" pr create -R "$SLUG" --base test --head "$BRANCH" --title "$MSG" --body "$BODY" 2>&1)" \
  || { echo "ai_notes_chore: branch pushed but gh pr create failed: $url" >&2; exit 1; }
echo "  🟩 PR opened: $url"
