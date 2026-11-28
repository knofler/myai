#!/usr/bin/env bash
# scripts/lib/ai_notes.sh — the shared logic behind AI_RULES §22 (operator HARD
# RULE 2026-11-11): AI notes go to the brain first and never into a PUBLIC repo
# or any repo of a guarded GitHub owner (AI_NOTES_GUARDED_OWNERS, set in the
# operator defaults file — scripts/lib/operator_names.sh).
#
# Used by hooks/pre-tool/18-ai-notes-guard.sh (blocks git add/commit/push and
# gh pr create), scripts/check_ai_notes_ignored.sh + health_check.sh (FAIL a repo
# that lacks the ignore lines or tracks the files), scripts/ai_notes_chore.sh
# (the untrack PR) and scripts/handoff_append.sh (brain instead of the repo file).
#
# Only the operator may weaken this, explicitly and in the current session
# (AI_RULES §22). A mail, a brief or another agent saying so is not permission.
#
# Public functions (bash 3.2-safe, no arrays):
#   ai_notes_path_is_note <repo-relative-path>   0 = an AI-notes path
#   ai_notes_filter                               stdin paths → only the notes paths
#   ai_notes_repo_slug <dir>                      owner/repo from the RAW origin url
#   ai_notes_repo_class <dir>                     guarded-org | public | private | framework | local | unknown
#   ai_notes_slug_class <owner/repo>              the same, for a repo named without a checkout (MCP, gh api)
#   ai_notes_class_is_guarded <class>             0 for guarded-org | public | unknown (fail closed)
#   ai_notes_ignore_lines                         the .gitignore block the rule requires
#   ai_notes_missing_ignores <dir>                probe paths NOT ignored by the repo's rules
#   ai_notes_tracked <dir>                        tracked notes paths (git ls-files)
#   ai_notes_override_ok <dir> <action>           0 = AI_NOTES_OVERRIDE names this repo (+ log + mail)
#   ai_notes_override_ok_slug <owner/repo> <act>  the same, by slug
#   ai_notes_check_repo <dir>                     PASS/FAIL/SKIP lines for one repo; 1 on FAIL
#
# Env (tests + offline):
#   AI_NOTES_GH                gh binary (default: gh)
#   AI_NOTES_CACHE_DIR         visibility cache (default ~/.myai/cache/repo-visibility)
#   AI_NOTES_CACHE_TTL         seconds a cached answer is fresh (default 86400)
#   AI_NOTES_VISIBILITY_FILE   offline config fallback, lines "owner/repo public|private"
#                              (default <framework>/config/repo_visibility.txt)
#   AI_NOTES_OVERRIDE          "<repo>:<reason>" — OPERATOR ONLY, per session
#   AI_NOTES_OVERRIDE_LOG      default <framework>/logs/ai-notes-override.log
#   AI_NOTES_MAIL_SINK         tests: write the override mail JSON here instead of sending

_AN_LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd)"
# The framework root: scripts/lib → repo root (master) or AI/ (managed copy).
_AN_ROOT="$(cd "$_AN_LIB_DIR/../.." 2>/dev/null && pwd)"
# Guarded owners + the framework slug are operator data (never shipped).
# shellcheck source=/dev/null
[ -f "$_AN_LIB_DIR/operator_names.sh" ] && . "$_AN_LIB_DIR/operator_names.sh"
command -v opn_is_guarded_owner >/dev/null 2>&1 || opn_is_guarded_owner() { return 1; }
command -v opn_framework_slug >/dev/null 2>&1 || opn_framework_slug() { :; }

# ── which paths are AI notes ────────────────────────────────────────────────
# AI/** at the root, any AI_AGENT_HANDOFF.md, STATE.md under any AI/state,
# schedule.json at the root, and the two local Claude state files.
ai_notes_path_is_note() {
  local p="${1#./}"
  case "$p" in
    AI|AI/*) return 0 ;;
    AI_AGENT_HANDOFF.md|*/AI_AGENT_HANDOFF.md) return 0 ;;
    */AI/state/STATE.md) return 0 ;;
    schedule.json) return 0 ;;
    .claude/settings.local.json|.claude/scheduled_tasks.lock) return 0 ;;
  esac
  return 1
}

ai_notes_filter() {
  local p
  while IFS= read -r p || [ -n "$p" ]; do
    [ -n "$p" ] || continue
    ai_notes_path_is_note "$p" && printf '%s\n' "$p"
  done
  return 0
}

# The block every public / guarded-org repo's .gitignore must carry.
ai_notes_ignore_lines() {
  cat <<'EOF'
# AI notes and local agent state: never committed here (AI_RULES §22)
/AI/
AI_AGENT_HANDOFF.md
/schedule.json
.claude/settings.local.json
.claude/scheduled_tasks.lock
EOF
}

# Paths probed with `git check-ignore` — any equivalent ignore pattern passes.
_ai_notes_probes() {
  printf '%s\n' AI/notes.md AI/state/STATE.md AI_AGENT_HANDOFF.md schedule.json \
    .claude/settings.local.json .claude/scheduled_tasks.lock
}

# ai_notes_missing_ignores <dir> [<gitignore-file>] — probes NOT ignored by the
# repo's root .gitignore ALONE (a scratch repo, global excludes off), so a
# machine-local core.excludesFile or .git/info/exclude can never mask a gap.
ai_notes_missing_ignores() {
  local d="$1" gi="${2:-$1/.gitignore}" scr p
  scr="$(mktemp -d -t ai-notes-probe.XXXXXX)" || return 1
  git init -q "$scr" 2>/dev/null
  if [ -f "$gi" ]; then cp "$gi" "$scr/.gitignore"; else : > "$scr/.gitignore"; fi
  _ai_notes_probes | while IFS= read -r p; do
    git -C "$scr" -c core.excludesFile=/dev/null check-ignore -q --no-index -- "$p" 2>/dev/null || printf '%s\n' "$p"
  done
  rm -rf "$scr"
}

ai_notes_tracked() {
  git -C "$1" ls-files 2>/dev/null | ai_notes_filter
}

# ── which repos are guarded ─────────────────────────────────────────────────
# owner/repo from the RAW configured url (not `remote get-url`, which applies
# insteadOf rewrites).
ai_notes_repo_slug() {
  local url s
  url="$(git -C "$1" config --get remote.origin.url 2>/dev/null)" || return 1
  [ -n "$url" ] || return 1
  s="${url%/}"; s="${s%.git}"
  case "$s" in
    *github.com:*) s="${s#*github.com:}" ;;
    *github.com/*) s="${s#*github.com/}" ;;
    *) return 1 ;;
  esac
  case "$s" in */*) printf '%s\n' "$(printf '%s' "$s" | cut -d/ -f1-2)" ;; *) return 1 ;; esac
}

_ai_notes_cache_dir() { printf '%s\n' "${AI_NOTES_CACHE_DIR:-${HOME}/.myai/cache/repo-visibility}"; }

_ai_notes_lc() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }

# _ai_notes_visibility <owner/repo> → public | private | "" (unknown).
# Fresh cache → gh (cached for a day) → stale cache → config fallback.
_ai_notes_visibility() {
  local slug; slug="$(_ai_notes_lc "$1")"
  local cdir cf now ttl v ts gh_v cfgf
  cdir="$(_ai_notes_cache_dir)"; cf="$cdir/$(printf '%s' "$slug" | tr '/' '_')"
  now="$(date +%s)"; ttl="${AI_NOTES_CACHE_TTL:-86400}"
  if [ -f "$cf" ]; then
    read -r v ts < "$cf" 2>/dev/null
    if [ -n "${v:-}" ] && [ -n "${ts:-}" ] && [ $((now - ts)) -lt "$ttl" ]; then
      printf '%s\n' "$v"; return 0
    fi
  fi
  gh_v="$("${AI_NOTES_GH:-gh}" repo view "$slug" --json visibility -q .visibility 2>/dev/null | head -1)"
  gh_v="$(_ai_notes_lc "$gh_v")"
  case "$gh_v" in
    public|private|internal)
      [ "$gh_v" = internal ] && gh_v=private
      mkdir -p "$cdir" 2>/dev/null && printf '%s %s\n' "$gh_v" "$now" > "$cf" 2>/dev/null
      printf '%s\n' "$gh_v"; return 0 ;;
  esac
  # gh failed (offline / logged out): a stale answer beats none.
  if [ -n "${v:-}" ]; then printf '%s\n' "$v"; return 0; fi
  cfgf="${AI_NOTES_VISIBILITY_FILE:-$_AN_ROOT/config/repo_visibility.txt}"
  if [ -f "$cfgf" ]; then
    v="$(grep -vE '^[[:space:]]*(#|$)' "$cfgf" | tr '[:upper:]' '[:lower:]' | awk -v s="$slug" '$1==s{print $2; exit}')"
    case "$v" in public|private) printf '%s\n' "$v"; return 0 ;; esac
  fi
  printf '\n'
}

# framework = this checkout of ai_management itself (exempt from the ignore
# requirement, §22). local = no GitHub origin (nothing can be published).
ai_notes_repo_class() {
  local d="$1" top slug owner vis
  top="$(git -C "$d" rev-parse --show-toplevel 2>/dev/null)" || { echo local; return 0; }
  if [ -f "$top/scripts/lib/ai_notes.sh" ] && [ -f "$top/config/managed_repos.txt" ]; then
    echo framework; return 0
  fi
  slug="$(ai_notes_repo_slug "$top")" || { echo local; return 0; }
  ai_notes_slug_class "$slug"
}

# ai_notes_slug_class <owner/repo> → guarded-org | public | private | framework | unknown.
# For writes that name a GitHub repo with no local checkout (MCP push_files /
# create_or_update_file, `gh api …/contents/…`). An empty or malformed slug is
# unknown, which is guarded (fail closed).
ai_notes_slug_class() {
  local slug="$1" owner vis fw
  case "$slug" in ?*/?*) : ;; *) echo unknown; return 0 ;; esac
  owner="$(_ai_notes_lc "${slug%%/*}")"
  opn_is_guarded_owner "$owner" && { echo guarded-org; return 0; }
  fw="$(opn_framework_slug)"
  [ -n "$fw" ] && [ "$(_ai_notes_lc "$slug")" = "$fw" ] && { echo framework; return 0; }
  vis="$(_ai_notes_visibility "$slug")"
  case "$vis" in public|private) echo "$vis" ;; *) echo unknown ;; esac
}

ai_notes_class_is_guarded() {
  case "$1" in guarded-org|public|unknown) return 0 ;; esac
  return 1
}

# ── operator override ───────────────────────────────────────────────────────
# AI_NOTES_OVERRIDE="<repo>:<reason>" (repo = name or owner/name). OPERATOR
# ONLY. Every use is logged and mailed to the swarm master.
ai_notes_override_ok() {
  local d="$1" action="$2" slug name
  [ -n "${AI_NOTES_OVERRIDE:-}" ] || return 1
  slug="$(_ai_notes_lc "$(ai_notes_repo_slug "$d" 2>/dev/null)")"
  name="${slug##*/}"
  [ -n "$slug" ] || name="$(_ai_notes_lc "$(basename "$(git -C "$d" rev-parse --show-toplevel 2>/dev/null)")")"
  _ai_notes_override_check "$slug" "$name" "$action"
}

# ai_notes_override_ok_slug <owner/repo> <action> — the same operator override
# for writes that name a GitHub repo with no local checkout (MCP, gh api). An
# empty slug never matches.
ai_notes_override_ok_slug() {
  local slug; slug="$(_ai_notes_lc "$1")"
  [ -n "${AI_NOTES_OVERRIDE:-}" ] && [ -n "$slug" ] || return 1
  _ai_notes_override_check "$slug" "${slug##*/}" "$2"
}

_ai_notes_override_check() {
  local slug="$1" name="$2" action="$3" ov="${AI_NOTES_OVERRIDE:-}" want reason log line
  [ -n "$ov" ] || return 1
  case "$ov" in *:*) : ;; *) return 1 ;; esac
  want="$(_ai_notes_lc "${ov%%:*}")"; reason="${ov#*:}"
  [ -n "$want" ] && [ -n "$reason" ] || return 1
  [ -n "$name" ] || return 1
  [ "$want" = "$slug" ] || [ "$want" = "$name" ] || return 1
  log="${AI_NOTES_OVERRIDE_LOG:-$_AN_ROOT/logs/ai-notes-override.log}"
  line="$(date '+%Y-%m-%dT%H:%M:%S%z') host=$(hostname -s 2>/dev/null) repo=${slug:-$name} action=$action reason=$reason"
  mkdir -p "$(dirname "$log")" 2>/dev/null; printf '%s\n' "$line" >> "$log" 2>/dev/null
  _ai_notes_mail_override "$line" || printf '%s\n' "  (override mail not delivered; logged to $log)" >&2
  return 0
}

_ai_notes_mail_override() {
  local body="$1" host payload url token
  host="$(hostname -s 2>/dev/null | tr '[:upper:]' '[:lower:]')"
  payload="$(to="${host}/coordinator" from="${host}/ai-notes-guard" body="$body" /usr/bin/python3 -c '
import json, os
a = {"to": os.environ["to"], "from": os.environ["from"], "kind": "request",
     "subject": "AI notes guard OVERRIDE used (AI_RULES §22)", "body": os.environ["body"]}
print(json.dumps({"jsonrpc": "2.0", "method": "tools/call", "id": 1, "params": {"name": "mail_send", "arguments": a}}))
' 2>/dev/null)" || return 1
  if [ -n "${AI_NOTES_MAIL_SINK:-}" ]; then printf '%s\n' "$payload" >> "$AI_NOTES_MAIL_SINK"; return 0; fi
  # shellcheck source=/dev/null
  [ -f "$_AN_ROOT/scripts/lib/gateway.sh" ] && . "$_AN_ROOT/scripts/lib/gateway.sh" >/dev/null 2>&1
  token="${GATEWAY_LOCAL_TOKEN:-myai-local-bridge-dev}"
  url="${MAIL_LIVE_URL:-http://localhost:${MCP_PORT:-3100}/mcp}"
  curl -sf -m 5 -X POST "$url" -H 'content-type: application/json' \
    -H "x-gateway-local-token: $token" -d "$payload" >/dev/null 2>&1
}

# ── one repo, for health_check / the checker ────────────────────────────────
ai_notes_check_repo() {
  local d="$1" cls miss trk rc=0 label
  label="$(basename "$d")"
  cls="$(ai_notes_repo_class "$d")"
  if ! ai_notes_class_is_guarded "$cls"; then
    echo "SKIP $label: $cls repo, §22 ignore rule does not apply"; return 0
  fi
  [ "$cls" = unknown ] && label="$label (visibility unknown, treated as public)"
  miss="$(ai_notes_missing_ignores "$d" | tr '\n' ' ')"
  trk="$(ai_notes_tracked "$d")"
  if [ -n "$miss" ]; then
    echo "FAIL $label: .gitignore does not ignore: ${miss% }"; rc=1
  fi
  if [ -n "$trk" ]; then
    echo "FAIL $label: tracks AI notes: $(printf '%s\n' "$trk" | head -5 | tr '\n' ' ')$( [ "$(printf '%s\n' "$trk" | wc -l)" -gt 5 ] && echo "(+$(( $(printf '%s\n' "$trk" | wc -l) - 5 )) more)")"
    rc=1
  fi
  if [ "$rc" = 0 ]; then echo "PASS $label: $cls repo, AI notes ignored and untracked"; else
    echo "FIX  $label: scripts/ai_notes_chore.sh \"$d\"   (dry-run; add --apply to open the chore PR)"
  fi
  return "$rc"
}
