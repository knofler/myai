#!/usr/bin/env bash
# setup_org_dirs.sh — Multi-Org-Auth Phase 1: create per-org config dirs + install aliases.
#
# Usage: setup_org_dirs.sh [--dry-run] [--aliases-only] [<name>…]
#
# Creates ~/.claude-<name> for each profile name (the bare default ~/.claude is
# always managed) and appends a `claude-<name>` launcher per profile to ~/.zshrc
# inside a marked, idempotent block. Names: the arguments, else MYAI_PROFILES
# (the operator defaults file, scripts/lib/operator_defaults.sh), else the
# ~/.claude-* dirs already on this Mac; none → only ~/.claude (v1 G6 P4). It does NOT log you in — auth is a one-time browser step you
# run per alias afterwards (the script prints the exact commands).
#
# Safe to re-run: dirs are created only if missing; the alias block is replaced
# in place (never duplicated). Use --dry-run to preview.
#
# --aliases-only re-applies ONLY the ~/.zshrc alias block (section 2), backing up
# ~/.zshrc first and leaving the per-org dirs (1), statusline (3) and live-
# messaging hook (4) steps untouched. The boot auto-repair (boot_sync.sh /
# morning_boot.sh) calls it when it finds a STALE block — the managed marker
# present but the _claude_labelled wrapper missing, the state every Mac was left
# in when this installer died under bash 3.2 before writing (fixed a84bf984).
#
# bash 3.2-safe. See documentation/MULTI_ORG_WORKFLOW.md + plan/MULTI_ORG_AUTH.md.
set -euo pipefail
# shellcheck source=/dev/null
command -v myai_state_home >/dev/null 2>&1 \
  || { [ -f "$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)/lib/myai_home.sh" ] && . "$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)/lib/myai_home.sh"; } \
  || myai_state_home() { local h="${MYAI_HOME:-}"; { [ -n "$h" ] && [ -f "$h/scripts/lib/brain.sh" ] && [ -d "$h/runtime" ]; } && h=""; printf '%s\n' "${h:-$HOME/.myai}"; }

DRY_RUN=0
ALIASES_ONLY=0
NAME_ARGS=()
for arg in "$@"; do
  case "$arg" in
    --dry-run)      DRY_RUN=1 ;;
    --aliases-only) ALIASES_ONLY=1 ;;
    -h|--help)      sed -n '2,27p' "$0"; exit 0 ;;
    -*) echo "setup_org_dirs: unknown argument: $arg" >&2; exit 2 ;;
    *) NAME_ARGS+=("$arg") ;;
  esac
done

ZSHRC="$HOME/.zshrc"
BEGIN="# >>> claude multi-org aliases (managed by setup_org_dirs.sh) >>>"
END="# <<< claude multi-org aliases <<<"

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=scripts/lib/operator_defaults.sh
. "$SCRIPT_DIR/lib/operator_defaults.sh"
# shellcheck source=scripts/lib/swarm_roles.sh
. "$SCRIPT_DIR/lib/swarm_roles.sh"
operator_defaults_load "$SCRIPT_DIR/.."
NAMES=()
if [ "${#NAME_ARGS[@]}" -gt 0 ]; then
  while IFS= read -r _n; do NAMES+=("$_n"); done < <(role_valid_names "${NAME_ARGS[@]}")
else
  while IFS= read -r _n; do NAMES+=("$_n"); done < <(role_profile_names)
fi
unset _n
PROFILE_DIRS=()
for _n in "${NAMES[@]+"${NAMES[@]}"}"; do PROFILE_DIRS+=("$HOME/.claude-$_n"); done

# Every profile settings.json this run rewrites is announced through the change
# journal (config_journal.sh note) at the end — unannounced edits alert the
# coordinator (2026-11-02: three "UNANNOUNCED settings.json" alerts after #716).
_settings_sum() { [ -f "$1" ] && cksum < "$1" 2>/dev/null || echo absent; }
_SETTINGS_BEFORE=""
for _cfg in "$HOME/.claude" "${PROFILE_DIRS[@]+"${PROFILE_DIRS[@]}"}"; do
  _SETTINGS_BEFORE="$_SETTINGS_BEFORE$_cfg/settings.json=$(_settings_sum "$_cfg/settings.json")
"
done
unset _n
STATUSLINE_SRC="$SCRIPT_DIR/org-statusline.sh"
STATUSLINE_DEST="$HOME/.claude-org-statusline.sh"

say()  { printf '%s\n' "$*"; }
# Run a command, or print it under --dry-run. No eval — args are passed through
# verbatim so there is never a shell-injection surface on this fleet-wide script.
do_it() { if [ "$DRY_RUN" = "1" ]; then say "  [dry-run] $*"; else "$@"; fi; }

say "== Multi-Org-Auth Phase 1 setup =="
[ "$DRY_RUN" = "1" ] && say "(dry-run — no changes will be made)"

# --- 1. Config dirs --------------------------------------------------------
# Skipped under --aliases-only: the boot auto-repair only needs the ~/.zshrc
# alias block refreshed, not the per-org dirs re-created.
if [ "$ALIASES_ONLY" != 1 ]; then
  say ""
  say "1. Per-org config dirs:"
  [ "${#PROFILE_DIRS[@]}" -gt 0 ] || say "   none named — only the bare default ~/.claude"
  for d in "${PROFILE_DIRS[@]+"${PROFILE_DIRS[@]}"}"; do
    if [ -d "$d" ]; then
      say "   exists: $d"
    else
      do_it mkdir -p "$d"
      say "   created: $d"
    fi
  done
fi

# --- 2. Aliases in ~/.zshrc (idempotent marked block) ----------------------
say ""
say "2. Shell aliases in $ZSHRC:"

# Every interactive launch is named "<DEVICE> - <repo>" (`claude -n`), the same
# label remote_fleet.sh gives its doorways. WHY: the phone's Code list titles a
# nameless session from its first prompt and never shows the device, so hand-
# started sessions on two Macs were indistinguishable (and a session cannot be
# renamed once live). -n goes LAST: session_label_of_pid reads to end of line.
# No label for resume/continue/print, an explicit name, or a subcommand.
# EVERY launcher — each claude-<name> AND the bare `claude` — passes
# --dangerously-skip-permissions (operator directive 2026-10-02: every session
# starts in bypass) — not for a subcommand or --help/--version, and never twice.
# The bare wrapper used to be skipped (`[ -n "$dir" ]`), so every refresh left
# plain `claude` prompting (home Mac, 2026-10-19). The `bypass-v2` stamp below is
# what boot_sync.sh checks to tell a current block from an older one.
# Read via a TOP-LEVEL heredoc: bash 3.2 (macOS /bin/bash) expands $vars inside
# a quoted heredoc nested in "$(cat <<'X' …)", so `set -u` died on $repo and the
# block was never written on any Mac (sessions stayed auto-named 'ai-55').
IFS= read -r -d '' BODY <<'ZSH' || true
_claude_labelled() {
  local dir="$1"; shift
  local a label=1 bypass=1 repo
  for a in "$@"; do
    case "$a" in
      -h|--help|-v|--version) label=0; bypass=0 ;;
      --dangerously-skip-permissions|--permission-mode|--permission-mode=*) bypass=0 ;;
      -n|--name|--name=*|-r|--resume|--resume=*|-c|--continue|-p|--print) label=0 ;;
    esac
  done
  case "${1:-}" in
    mcp|config|update|doctor|install|setup-token|plugin|plugins|migrate-installer|auth|agents) label=0; bypass=0 ;;
  esac
  [ "$bypass" = 1 ] && set -- --dangerously-skip-permissions "$@"
  if [ "$label" = 1 ]; then
    repo="$(basename "$(git rev-parse --show-toplevel 2>/dev/null || pwd)")"
    set -- "$@" -n "${REMOTE_FLEET_DEVICE:-$(hostname -s)} - $repo"
  fi
  if [ -n "$dir" ]; then CLAUDE_CONFIG_DIR="$dir" command claude "$@"; else command claude "$@"; fi
}
ZSH
# The per-profile launchers are generated from NAMES (validated [a-z0-9_-]).
UNALIAS="claude"; FUNCS=""
for _n in "${NAMES[@]+"${NAMES[@]}"}"; do
  UNALIAS="$UNALIAS claude-$_n"
  FUNCS="${FUNCS}claude-$_n() { _claude_labelled ~/.claude-$_n \"\$@\"; }
"
done
unset _n
BLOCK="$BEGIN
# bypass-v2: every launcher incl. bare claude starts in bypass (boot_sync stamp)
for _a in $UNALIAS; do unalias \"\$_a\" 2>/dev/null || true; done; unset _a
${BODY%$'\n'}
${FUNCS}claude() { _claude_labelled \"\" \"\$@\"; }  # bare default (~/.claude)
$END"

# Under --aliases-only (the unattended boot auto-repair path) back up ~/.zshrc
# before rewriting the block, so a bad refresh is always recoverable. If the
# backup cannot be written, refuse to mutate ~/.zshrc rather than risk it.
if [ "$ALIASES_ONLY" = 1 ] && [ -f "$ZSHRC" ]; then
  BAK="$ZSHRC.claude-aliases.$(date +%Y%m%d%H%M%S).bak"
  if [ "$DRY_RUN" = "1" ]; then
    say "   [dry-run] would back up $ZSHRC -> $BAK"
  elif cp "$ZSHRC" "$BAK"; then
    say "   backed up $ZSHRC -> $BAK"
  else
    echo "setup_org_dirs: backup of $ZSHRC failed ($BAK) — refusing to rewrite alias block" >&2
    exit 1
  fi
fi

if [ -f "$ZSHRC" ] && grep -qF "$BEGIN" "$ZSHRC" 2>/dev/null; then
  # Replace the existing block in place.
  if [ "$DRY_RUN" = "1" ]; then
    say "   [dry-run] would refresh existing alias block"
  else
    tmp=$(mktemp)
    awk -v b="$BEGIN" -v e="$END" '
      $0==b {skip=1; next}
      $0==e {skip=0; next}
      skip!=1 {print}
    ' "$ZSHRC" > "$tmp"
    printf '%s\n' "$BLOCK" >> "$tmp"
    # Preserve the original file mode — mktemp defaults to 0600, and silently
    # tightening a user dotfile (or a shared rc) on every refresh is surprising.
    chmod --reference="$ZSHRC" "$tmp" 2>/dev/null \
      || { perms=$(stat -f '%Lp' "$ZSHRC" 2>/dev/null) && [ -n "$perms" ] && chmod "$perms" "$tmp"; }
    mv "$tmp" "$ZSHRC"
    say "   refreshed existing alias block"
  fi
else
  if [ "$DRY_RUN" = "1" ]; then
    say "   [dry-run] would append alias block to $ZSHRC"
  else
    printf '\n%s\n' "$BLOCK" >> "$ZSHRC"
    say "   appended alias block"
  fi
fi

# --- aliases-only short-circuit --------------------------------------------
# The boot auto-repair (boot_sync.sh / morning_boot.sh) calls this with
# --aliases-only once the ~/.zshrc block is detected stale: only the alias block
# above needs refreshing. The statusline (3) and live-messaging hook (4) steps
# touch every profile's settings.json and are deliberately NOT re-applied here.
if [ "$ALIASES_ONLY" = 1 ]; then
  say ""
  say "(--aliases-only) done — statusline + live-messaging hook steps skipped."
  exit 0
fi

# --- 3. Org statusline (always-visible active-org indicator) ---------------
# Installs the statusline script to a stable home path (independent of any
# config dir) and registers it as `statusLine` in EACH profile's settings.json,
# so every session in every repo shows which org is active, in colour.
say ""
say "3. Org statusline in each profile's settings.json:"
if [ ! -f "$STATUSLINE_SRC" ]; then
  say "   skipped — source not found: $STATUSLINE_SRC"
else
  do_it cp "$STATUSLINE_SRC" "$STATUSLINE_DEST"
  do_it chmod +x "$STATUSLINE_DEST"
  [ "$DRY_RUN" = "1" ] || say "   installed: $STATUSLINE_DEST"
  for cfg in "$HOME/.claude" "${PROFILE_DIRS[@]+"${PROFILE_DIRS[@]}"}"; do
    settings="$cfg/settings.json"
    if [ "$DRY_RUN" = "1" ]; then
      say "   [dry-run] would register statusLine in $settings"
      continue
    fi
    [ -d "$cfg" ] || mkdir -p "$cfg"
    # Idempotent JSON merge — set only the statusLine key, preserve everything else.
    if STATUSLINE_DEST="$STATUSLINE_DEST" SETTINGS="$settings" python3 - <<'PY'
import json, os, sys
settings = os.environ["SETTINGS"]
dest = os.environ["STATUSLINE_DEST"]
# {} only for a MISSING file; an existing file that won't parse or isn't an
# object is left byte-for-byte untouched (exit 2 → the caller WARNs).
if os.path.exists(settings):
    try:
        with open(settings) as f:
            data = json.load(f)
    except Exception as e:
        print("unparseable (%s)" % e.__class__.__name__); sys.exit(2)
    if not isinstance(data, dict):
        print("not a JSON object"); sys.exit(2)
else:
    data = {}
data["statusLine"] = {"type": "command", "command": dest, "padding": 0}
tmp = settings + ".tmp-%d" % os.getpid()
with open(tmp, "w") as f:
    json.dump(data, f, indent=2)
    f.write("\n")
os.replace(tmp, settings)
PY
    then
      say "   registered: $settings"
    else
      say "   WARN: left $settings untouched — it exists but is not a valid JSON object; fix it by hand, then re-run"
    fi
  done
fi

# --- 4. Live cross-session messaging hooks (task-d759dd15) -----------------
# Two profiles on different accounts running side by side on ONE Mac can't
# SendMessage across accounts, but the mailbox is account-independent. These
# hooks make a message land LIVE in whichever profile is open:
#   • mail-live.sh — a throttled mail_inbox poll on UserPromptSubmit + PostToolUse
#     that injects new mail into context (so a long-open session sees mail that
#     arrived after boot, not just at boot).
#   • 36-live-session-registry.sh — writes this session's tmux pane into the
#     live-session registry at SessionStart so `tell <label>` / session_ping.sh
#     can wake it.
#   • 37-arm-mail-watch.sh — SessionStart banner that ARMS the idle mail watcher
#     (scripts/mail_watch.sh) — the third delivery layer that wakes an IDLE
#     session (the mail-live hook only covers a BUSY one). Suppressed in per-task
#     runner workspaces (they read mail at claim).
#   • swarm-worker-role.sh (via the ~/.claude-swarm-worker-role.sh wrapper) —
#     SessionStart + UserPromptSubmit: while a swarm runs, every non-master
#     session is told who the master is and where to report. Registered per
#     PROFILE so it fires in EVERY repo (2026-10-26: AZURE/WEBSITE/foh sessions
#     never knew the master; the hook lived only in the swarm repo's settings).
#     The wrapper execs the framework's own copy (it needs scripts/lib).
# They are ALSO registered in most repos' own .claude/settings.json (propagated
# by update_all.sh); installing them per-PROFILE here guarantees they fire in
# every account lane even in a repo not yet updated. Each ~/.claude-<x>.sh is a
# WRAPPER (write_profile_wrapper): silent when the current repo's
# .claude/settings(.local).json registers the same hook for the same event, so
# it never fires twice (2026-10-27: every MAIL RECEIVED banner printed twice in
# repos that register mail-live). Keyed on REGISTRATION, not on the file
# existing: fleet repos ship 37-arm-mail-watch.sh but none registers it, so a
# file test would silence the only copy. Fails open (no python3, unreadable
# settings) → the hook fires: a duplicate beats a lost delivery.
say ""
say "4. Live-messaging hooks in each profile's settings.json:"
MAILLIVE_SRC="$SCRIPT_DIR/../hooks/mail-live.sh"
MAILLIVE_DEST="$HOME/.claude-mail-live.sh"
REGISTRY_SRC="$SCRIPT_DIR/../hooks/session/36-live-session-registry.sh"
REGISTRY_DEST="$HOME/.claude-live-session-registry.sh"
ARMWATCH_SRC="$SCRIPT_DIR/../hooks/session/37-arm-mail-watch.sh"
ARMWATCH_DEST="$HOME/.claude-arm-mail-watch.sh"
ROLE_DEST="$HOME/.claude-swarm-worker-role.sh"
# Workstreams session capture (hooks/workstream-capture.sh, UserPromptSubmit):
# operator OK 2026-10-28 — every session in every repo touches its card. The
# copied impl finds the gateway token through gateway.sh copied beside it.
WSCAP_SRC="$SCRIPT_DIR/../hooks/workstream-capture.sh"
WSCAP_DEST="$HOME/.claude-workstream-capture.sh"
GWLIB_SRC="$SCRIPT_DIR/lib/gateway.sh"
# The framework checkout the wrapper points at: the MAIN checkout when this
# runs from a linked worktree (a lane/runner worktree is deleted later).
FW_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
_common="$(git -C "$FW_ROOT" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)"
if [ -n "$_common" ] && [ -f "$(dirname "$_common")/hooks/swarm-worker-role.sh" ]; then FW_ROOT="$(dirname "$_common")"; fi
unset _common
ROLE_SRC="$FW_ROOT/hooks/swarm-worker-role.sh"
# The mandatory boot check (39-session-checkin.sh, operator 2026-11-02) also
# needs scripts/lib, so like the role hook its wrapper execs the framework copy.
CHECKIN_SRC="$FW_ROOT/hooks/session/39-session-checkin.sh"
CHECKIN_DEST="$HOME/.claude-session-checkin.sh"
# The copied implementations live in the per-user dir (never a repo).
HOOK_LIB="${MYAI_USER_DIR:-$HOME/.myai}/hooks"

# write_profile_wrapper <dest> <impl> <repo-relative hook path>
write_profile_wrapper() {
  local dest="$1" impl="$2" rel="$3"
  if [ "$DRY_RUN" = "1" ]; then say "  [dry-run] would write $dest (-> $impl)"; return 0; fi
  {
    printf '%s\n' '#!/usr/bin/env bash' \
      "# Managed by setup_org_dirs.sh — profile-level $rel. Silent when this" \
      '# repo registers the same hook for the same event (.claude/settings.json or' \
      '# settings.local.json), so it never fires twice; fires otherwise.'
    printf 'IMPL=%q\nREL=%q\n' "$impl" "$rel"
    cat <<'WRAP'
[ -f "$IMPL" ] || exit 0
# The input (a prompt, for UserPromptSubmit) travels by pipe only: never argv,
# env or a temp file.
in="$(cat)"
top="$(git rev-parse --show-toplevel 2>/dev/null)"
if [ -n "$top" ] && printf '%s' "$in" | python3 -c '
import json, os, sys
top, rel, arg = sys.argv[1:4]
try:
    ev = json.load(sys.stdin).get("hook_event_name") or arg
except Exception:
    ev = arg
if not ev:
    sys.exit(1)
for name in ("settings.json", "settings.local.json"):
    try:
        with open(os.path.join(top, ".claude", name)) as f:
            groups = (json.load(f).get("hooks") or {}).get(ev) or []
    except Exception:
        continue
    for g in groups:
        for h in (g.get("hooks") or []) if isinstance(g, dict) else []:
            if isinstance(h, dict) and rel in str(h.get("command", "")):
                sys.exit(0)
sys.exit(1)' "$top" "$REL" "${1:-}" 2>/dev/null; then exit 0; fi
printf '%s' "$in" | bash "$IMPL" "$@"
WRAP
  } > "$dest"
  chmod +x "$dest"
}

if [ ! -f "$MAILLIVE_SRC" ] || [ ! -f "$REGISTRY_SRC" ] || [ ! -f "$ARMWATCH_SRC" ]; then
  say "   skipped — hook source(s) not found next to this script"
else
  do_it mkdir -p "$HOOK_LIB"
  do_it cp "$MAILLIVE_SRC" "$HOOK_LIB/mail-live.sh"
  do_it cp "$REGISTRY_SRC" "$HOOK_LIB/36-live-session-registry.sh"
  do_it cp "$ARMWATCH_SRC" "$HOOK_LIB/37-arm-mail-watch.sh"
  do_it cp "$WSCAP_SRC" "$HOOK_LIB/workstream-capture.sh"
  do_it cp "$GWLIB_SRC" "$HOOK_LIB/gateway.sh"
  write_profile_wrapper "$MAILLIVE_DEST" "$HOOK_LIB/mail-live.sh" hooks/mail-live.sh
  write_profile_wrapper "$REGISTRY_DEST" "$HOOK_LIB/36-live-session-registry.sh" hooks/session/36-live-session-registry.sh
  write_profile_wrapper "$ARMWATCH_DEST" "$HOOK_LIB/37-arm-mail-watch.sh" hooks/session/37-arm-mail-watch.sh
  write_profile_wrapper "$WSCAP_DEST" "$HOOK_LIB/workstream-capture.sh" hooks/workstream-capture.sh
  # The role hook needs scripts/lib, so its wrapper execs the framework's own
  # copy; it goes silent if the framework moves.
  [ -f "$ROLE_SRC" ] && write_profile_wrapper "$ROLE_DEST" "$ROLE_SRC" hooks/swarm-worker-role.sh
  [ -f "$CHECKIN_SRC" ] && write_profile_wrapper "$CHECKIN_DEST" "$CHECKIN_SRC" hooks/session/39-session-checkin.sh
  [ "$DRY_RUN" = "1" ] || say "   installed: $MAILLIVE_DEST, $REGISTRY_DEST, $ARMWATCH_DEST, $WSCAP_DEST${ROLE_SRC:+, $ROLE_DEST} (implementations in $HOOK_LIB)"
  for cfg in "$HOME/.claude" "${PROFILE_DIRS[@]+"${PROFILE_DIRS[@]}"}"; do
    settings="$cfg/settings.json"
    if [ "$DRY_RUN" = "1" ]; then
      say "   [dry-run] would register mail-live + registry + arm-mail-watch + workstream-capture + swarm-worker-role + session-checkin hooks in $settings"
      continue
    fi
    [ -d "$cfg" ] || mkdir -p "$cfg"
    _role=""; [ -f "$ROLE_DEST" ] && _role="$ROLE_DEST"
    _checkin=""; [ -f "$CHECKIN_DEST" ] && _checkin="$CHECKIN_DEST"
    if CHECKIN_DEST="$_checkin" MAILLIVE_DEST="$MAILLIVE_DEST" REGISTRY_DEST="$REGISTRY_DEST" ARMWATCH_DEST="$ARMWATCH_DEST" WSCAP_DEST="$WSCAP_DEST" ROLE_DEST="$_role" SETTINGS="$settings" python3 - <<'PY'
import json, os, sys
settings = os.environ["SETTINGS"]
mail = os.environ["MAILLIVE_DEST"]
reg = os.environ["REGISTRY_DEST"]
arm = os.environ["ARMWATCH_DEST"]
# {} only for a MISSING file; an existing file that won't parse or isn't an
# object is left byte-for-byte untouched (exit 2 → the caller WARNs).
if os.path.exists(settings):
    try:
        with open(settings) as f:
            data = json.load(f)
    except Exception as e:
        print("unparseable (%s)" % e.__class__.__name__); sys.exit(2)
    if not isinstance(data, dict):
        print("not a JSON object"); sys.exit(2)
else:
    data = {}
hooks = data.setdefault("hooks", {})
if not isinstance(hooks, dict):
    hooks = data["hooks"] = {}

def ensure(event, command, timeout):
    """Idempotently add {command} to the matcher:"" group of {event}."""
    groups = hooks.setdefault(event, [])
    if not isinstance(groups, list):
        groups = hooks[event] = []
    grp = None
    for g in groups:
        if isinstance(g, dict) and g.get("matcher", "") == "":
            grp = g
            break
    if grp is None:
        grp = {"matcher": "", "hooks": []}
        groups.append(grp)
    hlist = grp.setdefault("hooks", [])
    if any(isinstance(h, dict) and h.get("command") == command for h in hlist):
        return
    hlist.append({"type": "command", "command": command, "timeout": timeout})

ensure("UserPromptSubmit", mail, 6000)
ensure("PostToolUse", mail, 6000)
ensure("SessionStart", reg, 5000)
ensure("SessionStart", arm, 5000)
ensure("UserPromptSubmit", os.environ["WSCAP_DEST"], 3000)
role = os.environ.get("ROLE_DEST", "")
if role:
    ensure("SessionStart", role + " SessionStart", 5000)
    ensure("UserPromptSubmit", role + " UserPromptSubmit", 5000)
checkin = os.environ.get("CHECKIN_DEST", "")
if checkin:
    ensure("SessionStart", checkin, 8000)

tmp = settings + ".tmp-%d" % os.getpid()
with open(tmp, "w") as f:
    json.dump(data, f, indent=2)
    f.write("\n")
os.replace(tmp, settings)
PY
    then
      say "   registered: $settings"
    else
      say "   WARN: left $settings untouched — it exists but is not a valid JSON object; fix it by hand, then re-run"
    fi
  done
fi

# --- 5. Bypass without the confirmation prompt -------------------------------
# Every launcher passes --dangerously-skip-permissions (step 2); without
# skipDangerousModePermissionPrompt each profile still stops on a confirmation
# screen at launch, which an unattended doorway can't answer (one profile was
# missing it, 2026-10-19). Idempotent merge — only that key is touched.
say "5. Bypass-prompt suppression in each profile's settings.json:"
for cfg in "$HOME/.claude" "${PROFILE_DIRS[@]+"${PROFILE_DIRS[@]}"}"; do
  settings="$cfg/settings.json"
  if [ "$DRY_RUN" = "1" ]; then
    say "   [dry-run] would set skipDangerousModePermissionPrompt=true in $settings"
    continue
  fi
  [ -d "$cfg" ] || mkdir -p "$cfg"
  # Start from {} ONLY when the file does not exist. A file that exists but
  # won't parse (comments, trailing comma, a partial write) or isn't an object
  # is left byte-for-byte untouched with a WARN — rewriting it would wipe the
  # profile's statusLine/permissions/hooks. Written atomically (tmp + replace).
  if SETTINGS="$settings" python3 - <<'PY'
import json, os, sys
settings = os.environ["SETTINGS"]
if os.path.exists(settings):
    try:
        with open(settings) as f:
            data = json.load(f)
    except Exception as e:
        print("unparseable (%s)" % e.__class__.__name__); sys.exit(2)
    if not isinstance(data, dict):
        print("not a JSON object"); sys.exit(2)
else:
    data = {}
if data.get("skipDangerousModePermissionPrompt") is not True:
    data["skipDangerousModePermissionPrompt"] = True
    tmp = settings + ".tmp-%d" % os.getpid()
    with open(tmp, "w") as f:
        json.dump(data, f, indent=2)
        f.write("\n")
    os.replace(tmp, settings)
PY
  then
    say "   ensured: $settings"
  else
    say "   WARN: left $settings untouched — it exists but is not a valid JSON object; fix it by hand, then re-run"
  fi
done

# --- 5b. Per-user stack-limits map ------------------------------------------
# hooks/session/13-ram-guard.sh in a managed repo finds no config/ of its own,
# and config/stack_limits.txt never ships in the npm package (it names hosts).
# Copy the master repo's map to ${MYAI_HOME:-~/.myai}/stack_limits.txt so every
# repo on this Mac gets this host's ceiling. Refreshed when the map changes.
STACK_MAP_SRC="$SCRIPT_DIR/../config/stack_limits.txt"
STACK_MAP_DEST="$(myai_state_home)/stack_limits.txt"
if [ -f "$STACK_MAP_SRC" ]; then
  if [ -f "$STACK_MAP_DEST" ] && cmp -s "$STACK_MAP_SRC" "$STACK_MAP_DEST"; then
    say "   stack limits: $STACK_MAP_DEST up to date"
  elif [ "$DRY_RUN" = "1" ]; then
    say "   [dry-run] would copy $STACK_MAP_SRC -> $STACK_MAP_DEST"
  else
    mkdir -p "$(dirname "$STACK_MAP_DEST")"
    cp "$STACK_MAP_SRC" "$STACK_MAP_DEST.tmp-$$" && mv "$STACK_MAP_DEST.tmp-$$" "$STACK_MAP_DEST"
    say "   stack limits: seeded $STACK_MAP_DEST"
  fi
fi

# Journal every profile settings.json this run changed (see top).
_JOURNAL="${CONFIG_JOURNAL_CMD:-$SCRIPT_DIR/config_journal.sh}"   # test seam
if [ "$DRY_RUN" != "1" ] && [ -x "$_JOURNAL" ]; then
  for _cfg in "$HOME/.claude" "${PROFILE_DIRS[@]+"${PROFILE_DIRS[@]}"}"; do
    _f="$_cfg/settings.json"
    case "$_SETTINGS_BEFORE" in *"$_f=$(_settings_sum "$_f")"*) continue ;; esac
    "$_JOURNAL" note "$_f" "setup_org_dirs.sh: profile hooks/statusLine/bypass registration" >/dev/null 2>&1 \
      && say "   journalled: $_f"
  done
fi

# --- 6. Next steps ---------------------------------------------------------
say ""
say "== Next steps (one-time, you run these) =="
say "   source ~/.zshrc        # load the new aliases into this shell"
for _n in "${NAMES[@]+"${NAMES[@]}"}"; do
  say "   claude-$_n   # /login -> pick the account for this profile"
done
say "   claude                 # bare default (whichever account is primary)"
say ""
say "Every session now shows the active org in its statusline (colour-coded)."
say "Map repos to orgs in config/repo_org_map.txt so the session hook can guard"
say "against mismatches."
