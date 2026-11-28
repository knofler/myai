#!/bin/bash
set -e

# AI Management Framework - Project Initializer
# Usage: ./scripts/init_ai.sh <target_directory> [--no-commit] [--preserve] [--notes-ignored]
#
# Copies framework files from this flat repo into $TARGET/AI/ structure.
#
#   --no-commit      populate the files but never `git add`/`git commit`
#   --preserve       keep an existing CLAUDE.md / .gitignore / .dockerignore /
#                    .env.example instead of overwriting it with the master copy
#   --notes-ignored  treat the target as AI_RULES §22 guarded even when it has
#                    no public origin yet (a blueprint about to go public)
#
# A PUBLIC / guarded-org / unknown-visibility repo (scripts/lib/ai_notes.sh)
# is §22-guarded automatically: implies --preserve and --no-commit, and the §22
# ignore block is appended to .gitignore, so AI/ lands on disk but is ignored and
# never committed. Ship the .gitignore + CLAUDE.md change as a chore PR to test.

TARGET_DIR="" NO_COMMIT=0 PRESERVE=0 NOTES_IGNORED=0
for _a in "$@"; do
    case "$_a" in
        --no-commit) NO_COMMIT=1 ;;
        --preserve) PRESERVE=1 ;;
        --notes-ignored) NOTES_IGNORED=1 ;;
        -*) echo "Error: unknown flag $_a" >&2; exit 2 ;;
        *) [ -z "$TARGET_DIR" ] || { echo "Error: one target directory at a time" >&2; exit 2; }
           TARGET_DIR="$_a" ;;
    esac
done
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
# TRACKING_FILE override (same as update_all.sh): tests point it at a sandbox
# copy so a run never appends temp paths to the tracked roster.
TRACKING_FILE="${TRACKING_FILE:-$REPO_DIR/config/managed_repos.txt}"

if [ -z "$TARGET_DIR" ]; then
    echo "Error: No target directory specified."
    echo "Usage: ./scripts/init_ai.sh <target_directory>"
    exit 1
fi

# merge_json() (deep-merge, never clobber) + acquire_repo_lock/release_repo_lock
# (cross-machine mutual exclusion) — shared with update_all.sh so a re-`init`
# on an already-customized repo can't destroy repo-local settings.json
# additions, and can't race a concurrent update_all.sh sync of the same repo.
# shellcheck source=lib/merge_json.sh
. "$REPO_DIR/scripts/lib/merge_json.sh"
# shellcheck source=lib/sync_guard.sh
. "$REPO_DIR/scripts/lib/sync_guard.sh"
# sync_mcp_config() — shared with scripts/update_all.sh (scripts/lib/mcp_config.sh)
# so a freshly-scaffolded repo's .mcp.json (base servers + web/docker/api
# stack-detection overlays) can't drift from what the fleet sync ships.
# shellcheck source=lib/mcp_config.sh
. "$REPO_DIR/scripts/lib/mcp_config.sh"

# Ensure we are in the root of the master template
if [ ! -f "$REPO_DIR/documentation/AI_RULES.md" ]; then
    echo "Error: documentation/AI_RULES.md not found. Please run this script from the AI management repo root."
    exit 1
fi

# Create target directory if it doesn't exist
mkdir -p "$TARGET_DIR"

# Cross-machine mutual exclusion: refuse to race an in-flight update_all.sh
# sync of this SAME repo (both write .claude/settings.json). Best-effort —
# see sync_guard.sh for the staleness/reclaim policy.
if ! acquire_repo_lock "$TARGET_DIR" >/dev/null; then
    echo "Error: $TARGET_DIR is being synced by another process right now (lock held) — retry shortly."
    exit 1
fi
trap 'release_repo_lock "$TARGET_DIR"' EXIT

# Create AI/ directory structure in target
echo "Creating AI/ structure in $TARGET_DIR..."
mkdir -p "$TARGET_DIR/AI/agents"
mkdir -p "$TARGET_DIR/AI/documentation"
mkdir -p "$TARGET_DIR/AI/architecture"
mkdir -p "$TARGET_DIR/AI/design"
mkdir -p "$TARGET_DIR/AI/plan"
mkdir -p "$TARGET_DIR/AI/state"
mkdir -p "$TARGET_DIR/AI/logs"

# Copy framework files into target's AI/
cp -v "$REPO_DIR/documentation/AI_RULES.md"                   "$TARGET_DIR/AI/documentation/"
cp -v "$REPO_DIR/documentation/Instruction.md"                "$TARGET_DIR/AI/documentation/"
cp -v "$REPO_DIR/documentation/global_ai_management_prompt.md" "$TARGET_DIR/AI/documentation/" 2>/dev/null || true
cp -v "$REPO_DIR/documentation/INTEGRATION_GUIDE.md"          "$TARGET_DIR/AI/documentation/"
cp -v "$REPO_DIR/documentation/MULTI_AGENT_ROUTING.md"        "$TARGET_DIR/AI/documentation/"

# Copy all 13 specialist agent definitions into agents/ (single source of truth)
cp -v "$REPO_DIR/agents/"*.md "$TARGET_DIR/AI/agents/"

# Copy all skills into skills/ (single source of truth)
mkdir -p "$TARGET_DIR/AI/skills"
if [ -d "$REPO_DIR/skills" ]; then
    for skill_dir in "$REPO_DIR/skills"/*/; do
        skill_name=$(basename "$skill_dir")
        mkdir -p "$TARGET_DIR/AI/skills/$skill_name"
        cp -v "$skill_dir"*.md "$TARGET_DIR/AI/skills/$skill_name/" 2>/dev/null || true
    done
    cp -v "$REPO_DIR/skills/README.md" "$TARGET_DIR/AI/skills/" 2>/dev/null || true
    echo "Copied skills to AI/skills/"
fi

# Symlink .claude/agents → agents/ so Claude Code auto-discovers them
mkdir -p "$TARGET_DIR/AI/.claude"
rm -rf "$TARGET_DIR/AI/.claude/agents"
(cd "$TARGET_DIR/AI/.claude" && ln -sf ../agents agents)
echo "Symlinked AI/.claude/agents → AI/agents/"

# Symlink .claude/skills → skills/ so Claude Code auto-discovers them
rm -rf "$TARGET_DIR/AI/.claude/skills"
(cd "$TARGET_DIR/AI/.claude" && ln -sf ../skills skills)
echo "Symlinked AI/.claude/skills → AI/skills/"

# Create initial state files if they don't already exist (don't overwrite project state)
if [ ! -f "$TARGET_DIR/AI/state/STATE.md" ]; then
    cat > "$TARGET_DIR/AI/state/STATE.md" << 'STATEEOF'
# Project State

**Timestamp:** (not yet started)
**Current Agent:** (none)

## 1. Recently Implemented
- Framework initialized.

## 2. Architectural Decisions
- (none yet)

## 3. Blockers / Bugs
- (none)

## 4. Immediate Next Steps
- [ ] Define project requirements
- [ ] Set up Docker + docker-compose
- [ ] Begin implementation
STATEEOF
    echo "Created initial AI/state/STATE.md"
fi

if [ ! -f "$TARGET_DIR/AI/state/AI_AGENT_HANDOFF.md" ]; then
    cat > "$TARGET_DIR/AI/state/AI_AGENT_HANDOFF.md" << 'HANDOFFEOF'
# AI Agent Handoff

> Workspace root: (set this to your project root)

## What you want
(describe the project goal)

## What's already done
- Framework initialized.

## Current task status
- [ ] (define tasks)

## Files to work with
- AI/documentation/AI_RULES.md
- AI/state/STATE.md
HANDOFFEOF
    echo "Created initial AI/state/AI_AGENT_HANDOFF.md"
fi

# Create empty agent logs if they don't exist
[ ! -f "$TARGET_DIR/AI/logs/claude_log.md" ] && echo "# Claude Agent Log" > "$TARGET_DIR/AI/logs/claude_log.md"
[ ! -f "$TARGET_DIR/AI/logs/gemini.md" ] && echo "# Gemini Agent Log" > "$TARGET_DIR/AI/logs/gemini.md"
[ ! -f "$TARGET_DIR/AI/logs/copilot.md" ] && echo "# Copilot Agent Log" > "$TARGET_DIR/AI/logs/copilot.md"

# Copy framework helper scripts into AI/scripts/
# notify-telegram.sh is required by the settings.json Notification hook (the
# hook command is path-rewritten to ./AI/scripts/notify-telegram.sh below).
mkdir -p "$TARGET_DIR/AI/scripts"
for script in remote.sh telegram-setup.sh rotate_state.sh local-ci.sh yolo.sh backfill_embeddings.sh notify-telegram.sh; do
  if [ -f "$REPO_DIR/scripts/$script" ]; then
    cp -v "$REPO_DIR/scripts/$script" "$TARGET_DIR/AI/scripts/"
    chmod +x "$TARGET_DIR/AI/scripts/$script" || true
  fi
done
# The propagated scripts source libs (local-ci.sh → ci_check_map.sh,
# local_ci_runner.sh, …; found via task-1944ac8e). Copy every lib in
# update_all.sh's FRAMEWORK_LIBS — the one manifest — so a fresh scaffold
# matches what the fleet sweep keeps current.
mkdir -p "$TARGET_DIR/AI/scripts/lib"
_fw_libs="$(grep -E '^FRAMEWORK_LIBS=\(' "$REPO_DIR/scripts/update_all.sh" 2>/dev/null | head -1)"
_fw_libs="${_fw_libs#FRAMEWORK_LIBS=(}"; _fw_libs="${_fw_libs%)}"
for _lib in ${_fw_libs:-ci_check_map.sh}; do
  if [ -f "$REPO_DIR/scripts/lib/$_lib" ]; then
    cp -v "$REPO_DIR/scripts/lib/$_lib" "$TARGET_DIR/AI/scripts/lib/"
  fi
done

# ── Install zero-prompt policy + safety hooks at repo root ──────────────
# The framework's zero-prompt policy (auto defaultMode — bypass is org-gated since 2026-09-03 — + 136-pattern
# allow-list + skip-prompt flags) and the PreToolUse/Session/Stop safety hooks
# live in the master's root .claude/settings.json + hooks/. Claude Code reads
# these from <repo-root>/.claude/settings.json and <repo-root>/hooks/.
#
# This mirrors scripts/update_all.sh (the fleet-wide sweep). Without it, a
# freshly-scaffolded repo starts in DEFAULT permission mode (prompts fire) and
# has NO safety hooks until the next update_all run — see AI/LL.
#
# Path rewrite: in master, helper scripts live at ./scripts/; in a scaffolded
# repo they live at ./AI/scripts/. Rewrite the notify-telegram.sh hook command
# so it resolves in the managed-repo layout. (The hook commands are anchored at
# "$CLAUDE_PROJECT_DIR" and resolve because we copy hooks/ to the repo root.)
mkdir -p "$TARGET_DIR/.claude"
if [ -d "$REPO_DIR/hooks" ]; then
  mkdir -p "$TARGET_DIR/hooks"
  cp -r "$REPO_DIR/hooks/"* "$TARGET_DIR/hooks/" 2>/dev/null || true
  # find, not a fixed-depth glob: hook_share modules nest deeper than
  # hooks/*/*.sh (e.g. hooks/hook_share/timing/timed_hook.sh).
  find "$TARGET_DIR/hooks" -name '*.sh' -exec chmod +x {} + 2>/dev/null || true
  echo "Copied safety hooks → hooks/"
fi
# Deep-merge, never overwrite (AI_RULES §14): a raw overwrite here used to
# destroy repo-local settings.json additions (extra hooks, statusLine, custom
# permissions) on every re-`init` of an already-customized repo — the same
# clobber class PR #289 fixed in update_all.sh, just via a callsite that fix
# never touched. merge_json() is idempotent, so a repeat `init` on an
# up-to-date repo is a clean no-op.
if [ -f "$REPO_DIR/.claude/settings.json" ]; then
  _settings_tmp=$(mktemp)
  sed -e 's|"./scripts/notify-telegram.sh|"./AI/scripts/notify-telegram.sh|g' \
      -e 's|\\"/scripts/notify-telegram.sh|\\"/AI/scripts/notify-telegram.sh|g' \
    "$REPO_DIR/.claude/settings.json" > "$_settings_tmp"
  merge_json "$TARGET_DIR/.claude/settings.json" "$_settings_tmp" "settings.json"
  rm -f "$_settings_tmp"
fi

# ── .githooks/ (conflicted-copy pre-commit guard + local-ci pre-push gate) ──
# Blueprint-audit gap (plan/blueprint-audit-2026-09-10.md): a scaffolded repo
# never got the committed pre-push hook until its first update_all.sh run —
# core.hooksPath is only wired below, once the target is a git repo.
if [ -d "$REPO_DIR/.githooks" ]; then
  sync_tree "$REPO_DIR/.githooks" "$TARGET_DIR/.githooks"
  chmod +x "$TARGET_DIR"/.githooks/* 2>/dev/null || true
  echo "Copied git hooks → .githooks/"
fi

# ── .mcp.json (base MCP servers + web/docker/api stack-detection overlays) ──
# Same blueprint-audit gap as .githooks/ above — scaffolded repos previously
# shipped with no .mcp.json at all. Shared with update_all.sh via
# scripts/lib/mcp_config.sh so scaffold and fleet-sync can't drift apart.
sync_mcp_config "$TARGET_DIR"

# AI_RULES §22: a public / guarded-org / unknown repo must ignore and never
# commit the AI notes. Classify before anything below writes .gitignore.
# shellcheck source=lib/ai_notes.sh
. "$REPO_DIR/scripts/lib/ai_notes.sh"
GUARDED=0
if [ "$NOTES_IGNORED" = 1 ]; then
    GUARDED=1
elif ai_notes_class_is_guarded "$(ai_notes_repo_class "$TARGET_DIR")"; then
    GUARDED=1
fi
if [ "$GUARDED" = 1 ]; then
    PRESERVE=1; NO_COMMIT=1
    echo "§22 guarded repo: keeping its own files, AI/ stays ignored, nothing committed"
fi

# copy_std <src> <dest> — the master's copy, unless --preserve and dest exists.
copy_std() {
    if [ "$PRESERVE" = 1 ] && [ -e "$2" ]; then
        echo "Kept existing $(basename "$2") (--preserve)"
        return 0
    fi
    cp -v "$1" "$2" 2>/dev/null || true
}

# Copy CLAUDE_TEMPLATE.md as the project's root CLAUDE.md
copy_std "$REPO_DIR/templates/CLAUDE_TEMPLATE.md" "$TARGET_DIR/CLAUDE.md"

# Generate instruction files for all AI agents (Gemini, Copilot)
"$REPO_DIR/scripts/introduce_agent.sh" all "$TARGET_DIR"

# Copy standard project files
copy_std "$REPO_DIR/.gitignore" "$TARGET_DIR/.gitignore"
copy_std "$REPO_DIR/.dockerignore" "$TARGET_DIR/.dockerignore"
copy_std "$REPO_DIR/.env.example" "$TARGET_DIR/.env.example"

# §22: append the ignore block when any AI-notes path is not ignored yet.
if [ "$GUARDED" = 1 ] && [ -n "$(ai_notes_missing_ignores "$TARGET_DIR")" ]; then
    if [ -s "$TARGET_DIR/.gitignore" ]; then printf '\n' >> "$TARGET_DIR/.gitignore"; fi
    ai_notes_ignore_lines >> "$TARGET_DIR/.gitignore"
    echo "Appended the AI_RULES §22 ignore block to .gitignore"
fi

echo "-----------------------------------------------"
echo "AI Management files copied to: $TARGET_DIR"
echo ""
echo "Agent instruction files created:"
echo "  Claude Code  -> CLAUDE.md"
echo "  Gemini CLI   -> GEMINI.md"
echo "  Copilot      -> .github/copilot-instructions.md"
echo ""
echo "Agent definitions at: $TARGET_DIR/AI/agents/"

# Add to managed repos tracking file if not already present
ABS_TARGET_DIR=$(cd "$TARGET_DIR" && pwd)
# The roster writes home paths as ~/… with optional trailing comments — match
# that spelling too, or a re-init of a listed repo appends a duplicate line.
TILDE_TARGET_DIR="$ABS_TARGET_DIR"
# shellcheck disable=SC2088  # a literal ~ is the roster's spelling
case "$ABS_TARGET_DIR" in "$HOME"/*) TILDE_TARGET_DIR="~/${ABS_TARGET_DIR#"$HOME"/}" ;; esac
if ! sed -e 's/[[:space:]]*#.*$//' -e 's/[[:space:]]*$//' "$TRACKING_FILE" 2>/dev/null \
        | grep -qxF -e "$ABS_TARGET_DIR" -e "$TILDE_TARGET_DIR"; then
    echo "$ABS_TARGET_DIR" >> "$TRACKING_FILE"
    echo "Added $ABS_TARGET_DIR to $TRACKING_FILE"
fi

# Navigate to target directory
cd "$TARGET_DIR" || exit

# Initialize git if it's not already a repository
if [ ! -d ".git" ]; then
    git init
    echo "Initialized new Git repository in $TARGET_DIR"
fi

# Wire core.hooksPath at .githooks/ now that TARGET_DIR is definitely a git
# repo (the DEVOPS 2026-07-20 conflicted-copy guard is inert until this runs).
# Idempotent — safe on every init/re-init.
"$REPO_DIR/scripts/install_git_hooks.sh" "$TARGET_DIR" || true

# A developer Mac always has ~/.gitconfig user.name/user.email set, but CI
# runners and other sandboxes commit as nobody — `git commit` then dies with
# "fatal: unable to auto-detect email address" (exit 128). Never override a
# real identity; only supply a local (repo-scoped, not --global) fallback when
# totally unset, so init_ai.sh's own commit works anywhere.
git config user.email >/dev/null 2>&1 || git config user.email "ai-management-init@localhost"
git config user.name  >/dev/null 2>&1 || git config user.name  "AI Management Init"

# Add and commit the management files. Tolerant of a no-op re-init: on a repeat
# `init` with no framework changes there is nothing staged, and `git commit` would
# exit non-zero under `set -e` and abort the run — so guard on a dirty index.
if [ "$NO_COMMIT" = 1 ]; then
    if [ "$GUARDED" = 1 ]; then
        echo "Not committing (§22 guarded). Ship .gitignore + CLAUDE.md as a chore PR to test; AI/ stays local."
    else
        echo "Not committing (--no-commit)."
    fi
else
git add AI/ CLAUDE.md
git add .gitignore .dockerignore .env.example 2>/dev/null || true
git add .claude/settings.json hooks/ .githooks/ .mcp.json 2>/dev/null || true
if git diff --cached --quiet 2>/dev/null; then
    echo "Re-init: AI framework already up to date — nothing new to commit."
else
    git commit -m "chore: initialize AI Management Framework with 13 specialist agents and 59 skills"
fi
fi

echo "-----------------------------------------------"
echo "Initialization complete! Project is ready for AI orchestration."
echo "Next step: use the 'Start Work' prompt from the master README."
