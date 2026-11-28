#!/bin/bash

# AI Management Framework - Health Check
# Usage: ./scripts/health_check.sh [target_directory]
# If no target, checks all managed repos from config/managed_repos.txt

set -o pipefail
# shellcheck source=/dev/null
command -v myai_state_home >/dev/null 2>&1 \
  || { [ -f "$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)/lib/myai_home.sh" ] && . "$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)/lib/myai_home.sh"; } \
  || myai_state_home() { local h="${MYAI_HOME:-}"; { [ -n "$h" ] && [ -f "$h/scripts/lib/brain.sh" ] && [ -d "$h/runtime" ]; } && h=""; printf '%s\n' "${h:-$HOME/.myai}"; }

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# Old usernames that must not linger in a repo (e.g. after an account rename):
# $HEALTH_STALE_USERNAMES (space-separated), else config/stale_usernames.txt
# (local, one per line, # comments). Neither → the stale-username check is skipped.
STALE_USERNAMES="${HEALTH_STALE_USERNAMES-}"
if [ -z "$STALE_USERNAMES" ] && [ -f "$SCRIPT_DIR/../config/stale_usernames.txt" ]; then
    STALE_USERNAMES="$(grep -vE '^[[:space:]]*(#|$)' "$SCRIPT_DIR/../config/stale_usernames.txt" | tr '\n' ' ')"
fi
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
# ADR-021 Phase 3: roster via the shared resolver (gateway DB roster preferred,
# managed_repos.txt bootstrap-seed fallback). TRACKING_FILE kept only as the
# seed-file pointer for the no-resolver error message.
. "$SCRIPT_DIR/lib/repo_paths.sh" 2>/dev/null || true
# AI_RULES §11a — vercel.json must live in the Vercel project's Root Directory.
. "$SCRIPT_DIR/lib/vercel_root.sh" 2>/dev/null || true
# AI_RULES §11b — a Vercel project deploys from GitHub with production branch main.
# vercel_git.sh is personal's shared check (make_prod/init_blueprint use it too);
# when it is absent the check below is a silent no-op.
[ -f "$SCRIPT_DIR/lib/vercel_git.sh" ] && . "$SCRIPT_DIR/lib/vercel_git.sh" 2>/dev/null
# AI_RULES §21 — self-hosted runners only (outside exempt orgs).
. "$SCRIPT_DIR/lib/selfhosted_runner.sh" 2>/dev/null || true
# AI_RULES §22 — AI notes never in a public / guarded-org repo (AI_NOTES_GUARDED_OWNERS).
. "$SCRIPT_DIR/lib/ai_notes.sh" 2>/dev/null || true
TRACKING_FILE="$REPO_DIR/config/managed_repos.txt"

# Colors
RED='\033[0;31m'
GREEN='\033[38;5;208m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
NC='\033[0m' # No Color

PASS=0
WARN=0
FAIL=0
TOTAL_REPOS=0
REPOS_HEALTHY=0

# The 13 required specialist agents
AGENTS=(
    "solution-architect"
    "frontend-specialist"
    "api-specialist"
    "database-specialist"
    "devops-specialist"
    "ui-ux-specialist"
    "security-specialist"
    "documentation-specialist"
    "product-manager"
    "qa-specialist"
    "tech-ba"
    "tech-lead"
    "project-manager"
)

# Required documentation files (relative to AI/)
REQUIRED_DOCS=(
    "documentation/AI_RULES.md"
    "documentation/Instruction.md"
    "CLAUDE.md"
    "documentation/INTEGRATION_GUIDE.md"
    "documentation/MULTI_AGENT_ROUTING.md"
)

# Required directories (relative to AI/)
REQUIRED_DIRS=(
    ".claude/agents"
    ".claude/skills"
    "agents"
    "skills"
    "documentation"
    "architecture"
    "design"
    "plan"
    "state"
    "logs"
)

pass() {
    echo -e "  ${GREEN}✓${NC} $1"
    ((PASS++))
}

warn() {
    echo -e "  ${YELLOW}⚠${NC} $1"
    ((WARN++))
}

fail() {
    echo -e "  ${RED}✗${NC} $1"
    ((FAIL++))
}

check_org_health() {
    # Multi-Org Auth health check (Phase 6)
    # Non-fatal: warnings only for missing dirs/auth — org setup is optional
    # Fails only on inconsistent state (dirs exist but hook missing)

    echo ""
    echo -e "${CYAN}━━━ Multi-Org Auth ━━━${NC}"

    # The org profiles are whatever ~/.claude-<x> dirs this Mac has (v1 G6:
    # names are user data, never a list in code).
    local org_dirs="" d
    for d in "$HOME"/.claude-*; do [ -d "$d" ] && org_dirs="$org_dirs ${d##*/.claude-}"; done
    org_dirs="${org_dirs# }"
    local dir_count=0
    local auth_count=0
    local has_any_dir=0

    # 1. Check each expected config dir exists + is authenticated
    [ -n "$org_dirs" ] || warn "no ~/.claude-<org> profile dirs (org setup optional)"
    for org in $org_dirs; do
        local dir_path="$HOME/.claude-${org}"
        if [ -d "$dir_path" ]; then
            ((dir_count++))
            has_any_dir=1
            # Check for .claude.json with oauthAccount (credential indicator on macOS)
            if [ -f "$dir_path/.claude.json" ] && grep -q "oauthAccount" "$dir_path/.claude.json" 2>/dev/null; then
                ((auth_count++))
                pass "~/.claude-${org} exists + authenticated"
            else
                warn "~/.claude-${org} exists but not authenticated (no oauthAccount in .claude.json)"
            fi
        else
            warn "~/.claude-${org} not found (org setup optional)"
        fi
    done

    # 2. Check repo_org_map.txt exists and has actual mappings
    local map_file="$REPO_DIR/config/repo_org_map.txt"
    local map_entries=0
    if [ -f "$map_file" ]; then
        # Count non-comment, non-empty lines
        map_entries=$(grep -vcE '^\s*#|^\s*$' "$map_file" 2>/dev/null || echo 0)
        if [ "$map_entries" -gt 0 ]; then
            pass "config/repo_org_map.txt exists ($map_entries entries)"
        else
            warn "config/repo_org_map.txt exists but has no repo mappings"
        fi
    else
        warn "config/repo_org_map.txt not found (needed for org-per-repo routing)"
    fi

    # 3. Check org-context session hook exists
    local hook_path="$REPO_DIR/hooks/session/16-org-context.sh"
    if [ -f "$hook_path" ]; then
        pass "hooks/session/16-org-context.sh exists"
    else
        if [ "$has_any_dir" -eq 1 ]; then
            # Inconsistent state: dirs exist but hook is missing
            fail "hooks/session/16-org-context.sh missing but org config dirs exist (inconsistent state)"
        else
            warn "hooks/session/16-org-context.sh not found (org setup not started)"
        fi
    fi

    # 4. Check setup scripts exist
    for script in setup_org_dirs.sh setup_org_envrc.sh; do
        if [ -f "$REPO_DIR/scripts/$script" ]; then
            pass "scripts/$script exists"
        else
            warn "scripts/$script not found"
        fi
    done

    # 5. Summary line
    echo -e "  ${CYAN}Multi-Org: ${dir_count}/3 dirs, ${auth_count}/3 authenticated, org map: ${map_entries} entries${NC}"
}

check_vercel_root_placement() {
    # AI_RULES §11a — vercel.json must live in the Vercel project's Root Directory.
    # Vercel reads vercel.json ONLY from the Root Directory, so a monorepo whose
    # Root Directory is apps/web but whose vercel.json sits at the repo root has
    # its deploy-gate AND its crons SILENTLY IGNORED in production (incident foh
    # 2026-10-01: /api/warm cron showed "not deployed", zero calls in 24h). This
    # audits placement against the resolved Root Directory and (opt-in) confirms
    # crons are actually deployed. Returns non-zero on a confirmed misplacement.
    # $1 = repo root.
    local d="$1"
    # Only audit repos tied to Vercel: a .vercel link OR a vercel.json somewhere.
    # No signal → nothing to audit (skip silently so non-web repos stay clean).
    local linked=0; vercel_is_linked "$d" 2>/dev/null && linked=1
    local root_vj=0; [ -f "$d/vercel.json" ] && root_vj=1
    [ "$linked" = 0 ] && [ "$root_vj" = 0 ] && return 0

    local rootsub=""
    declare -F vercel_root_dir >/dev/null 2>&1 && rootsub="$(vercel_root_dir "$d" 2>/dev/null)"

    local placement_fail=0
    if [ -z "$rootsub" ]; then
        # Root Directory is the repo root (or unresolved) → gate belongs at root.
        if [ "$root_vj" = 1 ]; then
            pass "vercel.json at repo root (Vercel Root Directory = repo root)"
        else
            warn "Vercel-linked but no vercel.json at repo root — deploy-gate/crons may be ungated"
        fi
    else
        # Root Directory is a subdir → vercel.json MUST live there.
        if [ -f "$d/$rootsub/vercel.json" ]; then
            pass "vercel.json in Vercel Root Directory ($rootsub/)"
            [ "$root_vj" = 1 ] && warn "stray vercel.json ALSO at repo root — Vercel ignores it; $rootsub/vercel.json is authoritative"
        elif [ "$root_vj" = 1 ]; then
            fail "vercel.json MISPLACED — at repo root but Vercel Root Directory is $rootsub/ → deploy-gate + crons SILENTLY IGNORED in prod (AI_RULES §11a). Fix: git mv vercel.json $rootsub/vercel.json  (or ./scripts/rollout_ci_thrift.sh --apply)"
            placement_fail=1
        else
            warn "Vercel Root Directory is $rootsub/ but no vercel.json there — deploy-gate/crons ungated"
        fi
    fi

    # Vercel's schema caps ignoreCommand at 256 chars; a longer one ERRORs every
    # deployment before the build (connect-hub prod, 2026-09-10 → 2026-10-21,
    # the 334-char v2 gate from templates/vercel.json). Checked wherever a
    # vercel.json sits — a stray root copy may be the one someone moves later.
    local vj iclen
    for vj in "$d/vercel.json" ${rootsub:+"$d/$rootsub/vercel.json"}; do
        [ -f "$vj" ] || continue
        iclen="$(jq -r '.ignoreCommand // "" | length' "$vj" 2>/dev/null)" || continue
        if [ "${iclen:-0}" -gt 256 ]; then
            fail "${vj#"$d"/}: ignoreCommand is $iclen chars (Vercel max 256) → EVERY deployment fails before build. Fix: ./scripts/rollout_ci_thrift.sh --apply (replaces our old gate) or shorten it by hand"
            placement_fail=1
        fi
    done

    # Deny-by-default gate (2026-11-26): the authoritative vercel.json (Root
    # Directory, else repo root) must carry git.deploymentEnabled "**":false.
    # Without it every branch Vercel isn't told about (lane/*, dependabot/*,
    # claude/*) builds a preview; the fleet hit 100 deploys/24h and blocked prod.
    local gate_vj="$d/vercel.json"
    [ -n "$rootsub" ] && gate_vj="$d/$rootsub/vercel.json"
    if [ -f "$gate_vj" ]; then
        if jq -e '.git.deploymentEnabled["**"] == false' "$gate_vj" >/dev/null 2>&1; then
            pass "$(basename "$d")/${gate_vj#"$d"/}: deploy gate is deny-by-default (\"**\": false)"
        else
            fail "$(basename "$d")/${gate_vj#"$d"/}: deploy gate is NOT deny-by-default — lane/*, dependabot/* and claude/* branches still build previews (account cap 100/24h). Fix: ./scripts/rollout_ci_thrift.sh --apply"
            placement_fail=1
        fi
    fi

    # Opt-in (network + auth): confirm crons actually deployed after a prod deploy.
    # OFF by default so the fleet sweep stays fast and offline; set HEALTH_VERCEL_CRONS=1.
    if [ "${HEALTH_VERCEL_CRONS:-0}" = 1 ] && [ "$linked" = 1 ] && command -v vercel >/dev/null 2>&1; then
        local crons
        crons="$(cd "$d" && _vercel_timeout 15 vercel crons list 2>/dev/null)" || crons=""
        if printf '%s' "$crons" | grep -qiE 'not deployed'; then
            fail "vercel crons list shows 'not deployed' after a prod deploy — a cron is defined but not live (often a misplaced/ignored vercel.json). Verify: vercel crons list"
            placement_fail=1
        elif [ -n "$crons" ]; then
            pass "vercel crons list: all crons deployed"
        fi
    fi
    return $placement_fail
}

check_vercel_git_link() {
    # AI_RULES §11b (incident plank + skyscrawl, 2026-11-24): a Vercel project
    # made with `vercel link` alone is never connected to GitHub, so merges to
    # main deploy nothing and prod is pushed by hand with `vercel deploy --prod`.
    # A project linked while the GitHub default branch was `test` gets
    # productionBranch=test, so prod follows test. Both are FAILs.
    # A .vercel link to a deleted project is a WARN (stale link, nothing deploys).
    # No token / no network is a WARN-skip, never a FAIL. Opt out: HEALTH_VERCEL_GIT=0.
    # $1 = repo root. Returns non-zero on a confirmed FAIL.
    local d="$1" st rc=0
    [ "${HEALTH_VERCEL_GIT:-1}" = 0 ] && return 0
    [ -f "$d/.vercel/project.json" ] || return 0
    declare -F vercel_git_status >/dev/null 2>&1 || return 0
    st="$(vercel_git_status "$d/.vercel/project.json" 2>/dev/null)" || rc=$?
    case "$rc" in
        0) pass "Vercel deploys from Git, production branch main ($st)" ;;
        1) fail "Vercel project has NO Git link — merges to main deploy nothing (AI_RULES §11b). Fix: source scripts/lib/vercel_git.sh && vercel_git_ensure <repo> <owner/repo>"
           return 1 ;;
        2) fail "Vercel production branch is '${st##* }', not main ($st) — prod follows the wrong branch (AI_RULES §11b). Fix: vercel_git_ensure <repo> <owner/repo> (sets GitHub default=main, re-links)"
           return 1 ;;
        4) warn "stale .vercel link — Vercel project not found (deleted?). Remove .vercel/ or re-link" ;;
        *) warn "Vercel Git link not verified (no token or no network) — skipped" ;;
    esac
    return 0
}

check_swarm_rule() {
    # AI_RULES §23 — THE RULE (operator 2026-11-23, mail-8764d312): the decider
    # (tech, config/swarm_roles.txt) holds the swarm-coordinator badge
    # (token-free hold-loop), the myai-mail router only carries mail on
    # mail-router:<host>. `swarm_master.sh check` exits 2 (RED) when the router
    # holds swarm-coordinator, or when the badge holder is not the decider
    # while a decider session is live on this host — that is a FAIL here.
    # rc 1 (WARN: gateway down, failover, no hold-loop) and rc 3 (no master
    # file) are warnings. $1 = repo root (holds scripts/swarm_master.sh).
    local sm="${SWARM_MASTER_SH:-$1/scripts/swarm_master.sh}" out rc=0
    [ -f "$sm" ] || return 0
    out="$(bash "$sm" check 2>&1)" || rc=$?
    out="$(printf '%s' "$out" | head -1)"
    case "$rc" in
        0) pass "Swarm rule: ${out#OK — }" ;;
        2) fail "Swarm rule broken (§23): $out"; return 1 ;;
        *) warn "Swarm rule: $out" ;;
    esac
    return 0
}

check_doorway_lane() {
    # Doorway lane (2026-11-23; MYAI_DOORWAY_LANE, scripts/lib/operator_names.sh).
    # FAIL: `swarm_master.sh doorway-check` rc 2 — the doorway holds
    # swarm-coordinator while the decider or heavy lane is live, or a doorway
    # session runs a mail watcher. WARN: the lane (fleet month-to-date) or any
    # class is at ≥ 70% of its cap (DOORWAY_WARN_AT, default 0.7) — only when a
    # spend script is configured (DOORWAY_BUDGET_SH). $1 = repo root. Seam:
    # SWARM_MASTER_SH.
    local sm="${SWARM_MASTER_SH:-$1/scripts/swarm_master.sh}"
    local mb="" out rc=0 rec line
    if [ -f "$1/scripts/lib/operator_names.sh" ]; then
        # shellcheck source=/dev/null
        . "$1/scripts/lib/operator_names.sh"
        mb="$(opn_budget_sh)"
    fi
    if [ -f "$sm" ]; then
        out="$(bash "$sm" doorway-check 2>&1)" || rc=$?
        out="$(printf '%s' "$out" | head -1)"
        if [ "$rc" = 2 ]; then fail "Doorway lane rule broken: $out"; return 1; fi
    fi
    [ -n "$mb" ] && [ -f "$mb" ] || return 0
    rec="$(bash "$mb" --json 2>/dev/null | head -1)"
    [ -n "$rec" ] || { warn "Doorway lane: spend unknown (DOORWAY_BUDGET_SH could not compute)"; return 0; }
    line="$(R="$rec" W="${DOORWAY_WARN_AT:-0.7}" /usr/bin/python3 -c '
import json, os
try:
    r = json.loads(os.environ["R"]); w = float(os.environ["W"])
except Exception:
    raise SystemExit(0)
p = r.get("pub") or {}
hot = [c for c in r.get("classes") or [] if float(c.get("pct") or 0) >= w]
lane = float(p.get("pct") or 0)
head = "lane $%.2f of $%.0f (%.0f%%)" % (float(p.get("fleetMtdUsd") or 0), float(p.get("capUsd") or 0), lane * 100)
tail = "".join(" · %s $%.2f/$%.0f%s" % (c["name"], c["spentUsd"], c["capUsd"], " CAPPED" if c.get("capped") else "") for c in hot)
print(("WARN " if (lane >= w or hot) else "OK ") + head + tail)' 2>/dev/null)"
    case "$line" in
        WARN*) warn "Doorway lane spend at/over $(awk -v w="${DOORWAY_WARN_AT:-0.7}" 'BEGIN{printf "%d", w*100}')%: ${line#WARN }" ;;
        OK*)   pass "Doorway lane: ${line#OK } · ${out#OK — }" ;;
        *)     warn "Doorway lane: spend record unreadable" ;;
    esac
    return 0
}

check_hook_paths() {
    # Hook paths must be ANCHORED (mail-640b7f23 B, 2026-11-23). Claude Code
    # runs a hook command in the session's CURRENT directory, so a relative
    # "./hooks/pre-tool/01-block-push-main.sh" exits 127 after any `cd` into a
    # subdir (plan/visual) and every PreToolUse safety rail fails OPEN. Every
    # hook / statusLine command must start its paths with "$CLAUDE_PROJECT_DIR".
    # $1 = settings.json. FAIL lists the first offenders; never auto-fixed here
    # (update_all.sh re-anchors framework entries via json_merge.py).
    local settings="$1" out
    [ -f "$settings" ] || return 0
    command -v python3 >/dev/null 2>&1 || { warn "python3 missing — hook path anchoring not checked"; return 0; }
    out="$(python3 -I - "$settings" <<'EOF'
import json, re, sys
try:
    d = json.load(open(sys.argv[1]))
except Exception as e:
    print("ERR " + str(e)); sys.exit(0)
rel = re.compile(r'(^|[\s;&|(])(\./|\.\./)?(AI/)?(hooks|scripts)/')
bad = []
def walk(v):
    if isinstance(v, dict):
        for k, x in v.items():
            if k == "command" and isinstance(x, str):
                # anchored paths ("$CLAUDE_PROJECT_DIR"/hooks/...) follow a "/",
                # which is not a boundary char, so only relative ones match.
                if rel.search(x):
                    bad.append(x)
            else:
                walk(x)
    elif isinstance(v, list):
        for x in v: walk(x)
for key in ("hooks", "statusLine"):
    walk(d.get(key))
print("BAD %d %s" % (len(bad), " | ".join(bad[:3])) if bad else "OK")
EOF
)"
    case "$out" in
        OK) pass "Hook commands anchored / myai-hook shimmed (${settings##*/})" ;;
        ERR*) warn "Hook path check skipped — ${settings##*/} unreadable: ${out#ERR }" ;;
        BAD*) fail "Relative hook path(s) in ${settings} — hooks fail OPEN after a cd into a subdir: ${out#BAD }. Fix: migrate to \`myai hook\` shims (./scripts/update_all.sh)"; return 1 ;;
    esac
    return 0
}

check_hook_resolution() {
    # ADR-041 Step 4: verify every hook command in <repo>/.claude/settings.json
    # resolves cleanly against the installed `ai-management` package AND passes
    # a headless PreToolUse dry-run probe. FAILs when any hook cannot resolve.
    # Also WARNs on legacy copied hooks/ or git-tracked volatile hook state.
    # Seams for tests: HEALTH_MYAI_PKG_ROOT, HEALTH_SKIP_LIVE_PROBE=1.
    local repo_path="$1" settings="$1/.claude/settings.json" rc=0
    [ -f "$settings" ] || return 0
    command -v python3 >/dev/null 2>&1 || { warn "python3 missing — hook resolution check skipped"; return 0; }

    local pkg_root="${HEALTH_MYAI_PKG_ROOT:-}"
    if [ -z "$pkg_root" ]; then
        if command -v myai >/dev/null 2>&1; then
            pkg_root="$(myai root 2>/dev/null || true)"
        fi
    fi
    if [ -z "$pkg_root" ] && [ -f "$REPO_DIR/bin/myai.cjs" ] && [ -d "$REPO_DIR/hooks" ]; then
        pkg_root="$REPO_DIR"
    fi

    local out
    out="$(python3 -I - "$settings" "$repo_path" "${pkg_root:-}" <<'PY'
import json, os, re, sys

settings_path, repo_path, pkg_root = sys.argv[1:4]
try:
    d = json.load(open(settings_path))
except Exception as e:
    print("WARN unreadable settings.json: " + str(e))
    sys.exit(0)

def parse_ver(v):
    parts = re.sub(r'^v', '', str(v or ''), flags=re.I).split('-')[0].split('.')
    if len(parts) < 3:
        return None
    try:
        return tuple(int(p) for p in parts[:3])
    except ValueError:
        return None

fails = []
# 0. Installed package integrity: required hook libraries must exist
if pkg_root:
    for req_lib in ("framework_resolve.sh", "ai_notes.sh"):
        if not os.path.isfile(os.path.join(pkg_root, "scripts", "lib", req_lib)):
            fails.append(f"installed package missing scripts/lib/{req_lib}")

# 1. Version check if $myai_min_version is declared
min_ver = d.get("$myai_min_version")
if min_ver and pkg_root and os.path.isfile(os.path.join(pkg_root, "package.json")):
    try:
        inst_ver = json.load(open(os.path.join(pkg_root, "package.json"))).get("version", "")
        pv_inst, pv_min = parse_ver(inst_ver), parse_ver(min_ver)
        if pv_inst and pv_min and pv_inst < pv_min:
            fails.append(f"installed ai-management@{inst_ver} < required $myai_min_version {min_ver}")
    except Exception:
        pass

HOOK_ALIASES = {"notify-telegram": os.path.join("scripts", "notify-telegram.sh"), "notify-telegram.sh": os.path.join("scripts", "notify-telegram.sh")}

def resolve_myai_hook(name):
    if not pkg_root:
        return False
    if name in HOOK_ALIASES:
        return os.path.isfile(os.path.join(pkg_root, HOOK_ALIASES[name]))
    if ".." in name.split("/") or os.path.isabs(name):
        return False
    hooks_dir = os.path.join(pkg_root, "hooks")
    cands = [name] if name.endswith(".sh") else [name, name + ".sh"]
    for c in cands:
        if os.path.isfile(os.path.join(hooks_dir, c)):
            return True
    return False

checked = 0
myai_re = re.compile(r'\bmyai\s+hook\b([^;&|\n]*)')
proj_re = re.compile(r'[\x22\x27]?\$CLAUDE_PROJECT_DIR[\x22\x27]?/(AI/)?(hooks|scripts)/([^\s\x22\x27;&|]+)')

for ev, groups in (d.get("hooks") or {}).items():
    if not isinstance(groups, list):
        continue
    for g in groups:
        for h in (g.get("hooks") or []):
            cmd = h.get("command", "")
            if not isinstance(cmd, str) or not cmd.strip():
                continue
            m = myai_re.search(cmd)
            if m:
                checked += 1
                tokens = m.group(1).strip().split()
                name = None
                i = 0
                while i < len(tokens):
                    t = tokens[i]
                    if t == "--":
                        if name is None and i + 1 < len(tokens):
                            name = tokens[i + 1]
                        break
                    if t in ("--timed", "--fail-closed", "--fail-open", "--list"):
                        i += 1
                        continue
                    if t == "--version-check":
                        i += 2
                        continue
                    if t.startswith("--version-check="):
                        i += 1
                        continue
                    if t.startswith("-"):
                        i += 1
                        continue
                    name = t
                    break
                if not name:
                    fails.append(f"{ev}: myai hook missing hook name")
                elif not resolve_myai_hook(name):
                    fails.append(f"{ev}: unresolvable myai hook '{name}' (pkg={pkg_root or 'missing'})")
            else:
                for pm in proj_re.finditer(cmd):
                    checked += 1
                    rel = (pm.group(1) or "") + pm.group(2) + "/" + pm.group(3)
                    if not os.path.isfile(os.path.join(repo_path, rel)):
                        fails.append(f"{ev}: missing hook/script target '{rel}' in {repo_path}")

if fails:
    print("FAIL " + "; ".join(fails[:5]))
else:
    print(f"OK {checked}")
PY
    )"
    case "$out" in
        OK*)
            pass "Hook resolution verified (${out#OK } hook command(s) resolve in ${pkg_root:-pkg})"
            ;;
        WARN*)
            warn "Hook resolution skipped: ${out#WARN }"
            ;;
        FAIL*)
            fail "Hook resolution FAILED in ${repo_path}: ${out#FAIL }. Fix: npm i -g ai-management@latest && myai doctor"
            rc=1
            ;;
    esac

    # Headless PreToolUse dry-run probe (benign Bash payload — every probed
    # Tier-1 Bash safety hook must exit 0; catches missing ai_notes.sh / missing myai)
    if [ "$rc" -eq 0 ] && [ "${HEALTH_SKIP_LIVE_PROBE:-0}" != "1" ]; then
        local probe_cmds="" probe_cmd="" probe_count=0 probe_failed=0
        probe_cmds="$(python3 -I - "$settings" <<'PY'
import json, sys
try:
    d = json.load(open(sys.argv[1]))
except Exception:
    sys.exit(0)
seen = set()
for g in d.get("hooks", {}).get("PreToolUse", []):
    if "Bash" in (g.get("matcher") or ""):
        for h in g.get("hooks", []):
            c = h.get("command", "")
            for key in ("01-block-push-main", "18-ai-notes-guard"):
                if key in c and key not in seen:
                    seen.add(key)
                    print(c)
PY
        )"
        while IFS= read -r probe_cmd; do
            [ -n "$probe_cmd" ] || continue
            probe_count=$((probe_count + 1))
            local probe_out="" probe_rc=0
            probe_out="$(cd "$repo_path" && printf '{"tool_name":"Bash","cwd":"%s","tool_input":{"command":"git status"}}' "$repo_path" \
                | env CLAUDE_PROJECT_DIR="$repo_path" PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin" /bin/sh -c "$probe_cmd" 2>&1)" || probe_rc=$?
            if [ "$probe_rc" -ne 0 ]; then
                fail "Headless PreToolUse hook probe FAILED (rc=${probe_rc}): $(printf '%s' "$probe_out" | head -1). Fix: npm i -g ai-management@latest && myai doctor"
                probe_failed=1
                rc=1
            fi
        done <<< "$probe_cmds"
        if [ "$probe_count" -gt 0 ] && [ "$probe_failed" -eq 0 ]; then
            pass "Headless PreToolUse hook probe passed (${probe_count} safety hook(s))"
        fi
    fi

    # Non-master repos: warn on legacy copied hooks/ or AI/hooks/
    if [ "$repo_path" != "$REPO_DIR" ]; then
        if [ -d "$repo_path/hooks" ] || [ -d "$repo_path/AI/hooks" ]; then
            warn "Legacy copied hooks directory present in ${repo_path} — run ./scripts/update_all.sh to migrate to myai hook shims"
        fi
    fi

    # Warn if volatile hook runtime state files are tracked in git
    if [ -d "$repo_path/.git" ]; then
        local tracked_volatile=""
        tracked_volatile="$(git -C "$repo_path" ls-files -- \
            'AI/state/.hook-timing.log*' 'AI/state/.session-metrics*' 'AI/state/.telegram-active-host' \
            'state/.hook-timing.log*' 'state/.session-metrics*' 'state/.telegram-active-host' 2>/dev/null || true)"
        if [ -n "$tracked_volatile" ]; then
            warn "Tracked volatile hook state file(s): $(printf '%s' "$tracked_volatile" | tr '\n' ' ') — untrack with git rm --cached and run ./scripts/update_all.sh"
        fi
    fi

    return "$rc"
}

check_master() {
    local repo_path="$1"
    local repo_fail=0

    echo ""
    echo -e "${CYAN}━━━ Checking master repo: ${repo_path} ━━━${NC}"

    # Check agents at root .claude/agents/
    local agent_count=0
    for agent in "${AGENTS[@]}"; do
        [ -f "$repo_path/.claude/agents/${agent}.md" ] && ((agent_count++))
    done
    if [ $agent_count -eq 13 ]; then
        pass "All 13 agents in .claude/agents/"
    else
        fail "Missing agents in .claude/agents/ ($agent_count/13)"
        ((repo_fail++))
    fi

    # Check agent mirrors
    local mirror_count=0
    for agent in "${AGENTS[@]}"; do
        [ -f "$repo_path/agents/${agent}.md" ] && ((mirror_count++)) || true
    done
    if [ $mirror_count -eq 13 ]; then
        pass "All 13 mirrors in agents/"
    else
        warn "Only $mirror_count/13 mirrors in agents/"
    fi

    # Check skills directory and count
    if [ -d "$repo_path/skills" ]; then
        local skill_count
        skill_count=$(find "$repo_path/skills" -name "SKILL.md" -maxdepth 2 | wc -l | tr -d ' ')
        if [ "$skill_count" -ge 59 ]; then
            pass "All 59 skills in skills/ ($skill_count found)"
        else
            warn "Only $skill_count/59 skills in skills/"
        fi
    else
        fail "skills/ directory missing"
        ((repo_fail++))
    fi

    # Check .claude/skills symlink
    if [ -L "$repo_path/.claude/skills" ] || [ -d "$repo_path/.claude/skills" ]; then
        pass ".claude/skills exists"
    else
        fail ".claude/skills symlink missing"
        ((repo_fail++))
    fi

    # Check key files at root and in subdirectories
    for f in CLAUDE.md; do
        if [ -f "$repo_path/$f" ]; then
            pass "$f exists"
        else
            fail "$f missing"
            ((repo_fail++))
        fi
    done
    if [ -f "$repo_path/templates/CLAUDE_TEMPLATE.md" ]; then
        pass "templates/CLAUDE_TEMPLATE.md exists"
    else
        fail "templates/CLAUDE_TEMPLATE.md missing"
        ((repo_fail++))
    fi
    for f in documentation/AI_RULES.md documentation/Instruction.md state/STATE.md state/AI_AGENT_HANDOFF.md; do
        if [ -f "$repo_path/$f" ]; then
            pass "$f exists"
        else
            fail "$f missing"
            ((repo_fail++))
        fi
    done

    # Check documentation
    for f in documentation/INTEGRATION_GUIDE.md documentation/MULTI_AGENT_ROUTING.md; do
        if [ -f "$repo_path/$f" ]; then
            pass "$f exists"
        else
            fail "$f missing"
            ((repo_fail++))
        fi
    done

    # Check dirs
    for d in architecture design plan documentation agents state logs scripts templates; do
        if [ -d "$repo_path/$d" ]; then
            pass "$d/ exists"
        else
            fail "$d/ missing"
            ((repo_fail++))
        fi
    done

    # Check scripts
    for f in init_ai.sh update_all.sh health_check.sh; do
        if [ -f "$repo_path/scripts/$f" ]; then
            pass "scripts/$f exists"
        else
            fail "scripts/$f missing"
            ((repo_fail++))
        fi
    done
    # ADR-021 Phase 3: the txt is an optional bootstrap seed (DB roster is the
    # authority), so a missing file is informational — not a health failure.
    if [ -f "$repo_path/config/managed_repos.txt" ]; then
        pass "config/managed_repos.txt exists (bootstrap seed)"
    else
        warn "config/managed_repos.txt missing (optional seed — DB roster is authority, ADR-021)"
    fi

    # Check git
    if [ -d "$repo_path/.git" ]; then
        pass "Git repository initialized"
    else
        warn "Not a git repository"
    fi

    # Stale refs
    local stale_refs="" _u
    for _u in $STALE_USERNAMES; do
        stale_refs+=$(grep -rl "$_u" "$repo_path/" --include="*.md" 2>/dev/null | xargs grep -l "[^\`]${_u}[^'\`]" 2>/dev/null | head -5)
    done
    if [ -z "$STALE_USERNAMES" ]; then
        :
    elif [ -n "$stale_refs" ]; then
        warn "Stale username found: $stale_refs"
    else
        pass "No stale username references"
    fi

    # AI_RULES §11a — vercel.json in the Vercel project's Root Directory
    check_vercel_root_placement "$repo_path" || ((repo_fail++))
    check_vercel_git_link "$repo_path" || ((repo_fail++))

    # AI_RULES §23 — the decider (personal) holds the swarm-coordinator badge, never the router
    check_swarm_rule "$repo_path" || ((repo_fail++))
    check_doorway_lane "$repo_path" || ((repo_fail++))
    check_hook_paths "$repo_path/.claude/settings.json" || ((repo_fail++))
    check_hook_resolution "$repo_path" || ((repo_fail++))

    return $repo_fail
}

# Kernel-only (greenfield `myai init`) repo — ADR-016 §0.2 / S-INIT-6.
# A kernel-only repo carries ONLY a ~30-line kernel CLAUDE.md + gitignored
# .myai-local; the framework (agents/skills/hooks/rules) resolves from the
# installed ai-management module at runtime. A missing AI/ folder is
# therefore CORRECT, not a failure. Compliance = the myai-init guardrails hold.
check_kernel_repo() {
    local repo_path="$1"

    pass "Kernel-only repo (greenfield 'myai init') — framework resolves from installed module; no AI/ folder expected"

    # Delegate the guardrail asserts to lint_myai_init.sh (single source of truth):
    #   .myai-local gitignored + not tracked, kernel + pointer secret-free.
    local lint="$SCRIPT_DIR/lint_myai_init.sh"
    if [ -f "$lint" ]; then
        local out rc
        out=$(bash "$lint" "$repo_path" 2>/dev/null); rc=$?
        if [ "$rc" -eq 0 ]; then
            pass "myai-init guardrails GREEN (.myai-local gitignored + kernel secret-free)"
        else
            fail "myai-init guardrails: $(echo "$out" | grep '✗' | sed 's/^  ✗ //' | paste -sd'; ' -)"
            return 1
        fi
    else
        warn "lint_myai_init.sh not found — skipped kernel guardrail asserts"
    fi

    # Safety-hook wiring (S-INIT-5): PreToolUse rails must resolve from the module.
    if [ -f "$repo_path/.claude/settings.json" ] && grep -q 'myAI kernel settings' "$repo_path/.claude/settings.json" 2>/dev/null; then
        pass ".claude/settings.json module safety wiring present (push-main / secret / protected-files hooks)"
    else
        warn ".claude/settings.json module safety wiring not found — verify safety hooks fire from the module"
    fi

    if [ -d "$repo_path/.git" ]; then
        pass "Git repository initialized"
    else
        warn "Not a git repository"
    fi

    check_hook_paths "$repo_path/.claude/settings.json" || return 1
    check_hook_resolution "$repo_path" || return 1

    return 0
}

check_repo() {
    local repo_path="$1"
    local repo_fail=0

    echo ""
    echo -e "${CYAN}━━━ Checking: ${repo_path} ━━━${NC}"

    # 1. Check AI/ directory exists — OR recognize a kernel-only (greenfield
    #    `myai init`) repo as compliant. If there is no AI/ but the root
    #    CLAUDE.md is a genuine myAI kernel, this is a greenfield repo (ADR-016
    #    §0.2), not a broken one — hand off to check_kernel_repo.
    if [ ! -d "$repo_path/AI" ]; then
        if [ -f "$repo_path/CLAUDE.md" ] && head -n 3 "$repo_path/CLAUDE.md" 2>/dev/null | grep -qE '^#[[:space:]]+myAI kernel'; then
            check_kernel_repo "$repo_path"
            return $?
        fi
        fail "AI/ directory missing — run 'myai init' (kernel-only) or init_ai.sh (managed) on this project"
        return 1
    fi
    pass "AI/ directory exists"

    # 2. Check required subdirectories
    for dir in "${REQUIRED_DIRS[@]}"; do
        if [ -d "$repo_path/AI/$dir" ]; then
            pass "AI/$dir/ exists"
        else
            fail "AI/$dir/ missing"
            ((repo_fail++))
        fi
    done

    # 3. Check all 13 agent definitions (.claude/agents/)
    local agent_count=0
    local missing_agents=()
    for agent in "${AGENTS[@]}"; do
        if [ -f "$repo_path/AI/.claude/agents/${agent}.md" ]; then
            ((agent_count++))
        else
            missing_agents+=("$agent")
        fi
    done

    if [ $agent_count -eq 13 ]; then
        pass "All 13 specialist agents present in AI/.claude/agents/"
    else
        fail "Missing ${#missing_agents[@]} agents in AI/.claude/agents/: ${missing_agents[*]}"
        ((repo_fail++))
    fi

    # 4. Check agent-agnostic mirrors (AI/agents/)
    local mirror_count=0
    for agent in "${AGENTS[@]}"; do
        if [ -f "$repo_path/AI/agents/${agent}.md" ]; then
            ((mirror_count++))
        fi
    done

    if [ $mirror_count -eq 13 ]; then
        pass "All 13 agent mirrors present in AI/agents/"
    else
        warn "Only $mirror_count/13 agent mirrors in AI/agents/ (Gemini/Copilot may lack definitions)"
    fi

    # 4b. Check skills
    if [ -d "$repo_path/AI/skills" ]; then
        local skill_count
        skill_count=$(find "$repo_path/AI/skills" -name "SKILL.md" -maxdepth 2 | wc -l | tr -d ' ')
        if [ "$skill_count" -ge 59 ]; then
            pass "All 59 skills present in AI/skills/ ($skill_count found)"
        else
            warn "Only $skill_count/59 skills in AI/skills/"
        fi
    else
        fail "AI/skills/ directory missing"
        ((repo_fail++))
    fi

    # 5. Check required documentation files
    for doc in "${REQUIRED_DOCS[@]}"; do
        if [ -f "$repo_path/AI/$doc" ]; then
            pass "AI/$doc exists"
        else
            fail "AI/$doc missing"
            ((repo_fail++))
        fi
    done

    # 6. Check root CLAUDE.md (Claude Code reads this on startup)
    if [ -f "$repo_path/CLAUDE.md" ]; then
        pass "CLAUDE.md at project root"
    else
        fail "CLAUDE.md missing at project root — Claude Code won't auto-route"
        ((repo_fail++))
    fi

    # 7. Check STATE.md exists (required for mobile Claude sessions)
    if [ -f "$repo_path/AI/state/STATE.md" ]; then
        pass "AI/state/STATE.md exists"
    else
        fail "AI/state/STATE.md missing — mobile Claude cannot manage this repo"
        ((repo_fail++))
    fi

    # 8. Check AI_AGENT_HANDOFF.md exists
    if [ -f "$repo_path/AI/state/AI_AGENT_HANDOFF.md" ]; then
        pass "AI/state/AI_AGENT_HANDOFF.md exists"
    else
        fail "AI/state/AI_AGENT_HANDOFF.md missing — agent handoff broken"
        ((repo_fail++))
    fi

    # 8b. Check claude_log.md exists
    if [ -f "$repo_path/AI/logs/claude_log.md" ]; then
        pass "AI/logs/claude_log.md exists"
    else
        fail "AI/logs/claude_log.md missing — session logging broken"
        ((repo_fail++))
    fi

    # 9. Check for stale username references (config: STALE_USERNAMES above)
    local stale_refs="" _u
    for _u in $STALE_USERNAMES; do
        stale_refs+=$(grep -rl "$_u" "$repo_path/AI/" 2>/dev/null | head -5)
    done
    if [ -z "$STALE_USERNAMES" ]; then
        :
    elif [ -n "$stale_refs" ]; then
        warn "Stale username found in: $stale_refs"
    else
        pass "No stale username references"
    fi

    # 10. Check git repo
    if [ -d "$repo_path/.git" ]; then
        pass "Git repository initialized"
    else
        warn "Not a git repository"
    fi

    # 11. Check Docker files
    if [ -f "$repo_path/.gitignore" ]; then
        pass ".gitignore present"
    else
        warn ".gitignore missing"
    fi

    if [ -f "$repo_path/.dockerignore" ]; then
        # AI_RULES §12 — node_modules MUST be in .dockerignore (first condition)
        if grep -q "node_modules" "$repo_path/.dockerignore"; then
            pass ".dockerignore present (node_modules excluded)"
        else
            warn ".dockerignore present but MISSING node_modules (AI_RULES §12)"
        fi
    else
        warn ".dockerignore missing (required for Docker projects — AI_RULES §12)"
    fi

    # 12. Check tech stack indicators
    if [ -f "$repo_path/docker-compose.yml" ] || [ -f "$repo_path/docker-compose.yaml" ]; then
        pass "docker-compose.yml present"
    else
        warn "No docker-compose.yml found (mandated by AI_RULES.md)"
    fi

    if [ -f "$repo_path/.env.example" ]; then
        pass ".env.example present"
    else
        warn ".env.example missing (mandated by AI_RULES.md)"
    fi

    # 13. Verify AI_RULES.md contains tech stack mandates
    if [ -f "$repo_path/AI/documentation/AI_RULES.md" ]; then
        local has_docker has_nextjs has_mongo
        has_docker=$(grep -c "Docker" "$repo_path/AI/documentation/AI_RULES.md" 2>/dev/null)
        has_nextjs=$(grep -c "Next.js" "$repo_path/AI/documentation/AI_RULES.md" 2>/dev/null)
        has_mongo=$(grep -c "MongoDB" "$repo_path/AI/documentation/AI_RULES.md" 2>/dev/null)
        if [ "$has_docker" -gt 0 ] && [ "$has_nextjs" -gt 0 ] && [ "$has_mongo" -gt 0 ]; then
            pass "AI_RULES.md contains all tech stack mandates (Docker, Next.js, MongoDB)"
        else
            fail "AI_RULES.md missing tech stack mandates"
            ((repo_fail++))
        fi
    fi

    # 14. AI_RULES §11a — vercel.json in the Vercel project's Root Directory
    check_vercel_root_placement "$repo_path" || ((repo_fail++))
    check_vercel_git_link "$repo_path" || ((repo_fail++))

    # 15. AI_RULES §21 — self-hosted runners only outside exempt orgs (config/hosted_runner_orgs.txt).
    #     A hosted ubuntu/windows/macos runner on a repo outside the exempt org
    #     burns billable Actions minutes; it must be [self-hosted, myai-local].
    if declare -F sh_workflow_dir >/dev/null 2>&1; then
        local _wfdir; _wfdir="$(sh_workflow_dir "$repo_path")"
        if [ -n "$_wfdir" ]; then
            if sh_is_exempt_org "$repo_path"; then
                pass "CI runners: exempt org $(sh_repo_owner "$repo_path") — hosted runners allowed (§21)"
            else
                local _hostf _hits _any=0
                for _hostf in "$_wfdir"/*.yml "$_wfdir"/*.yaml; do
                    [ -f "$_hostf" ] || continue
                    _hits="$(sh_hosted_runner_hits "$_hostf")"
                    if [ -n "$_hits" ]; then
                        _any=1
                        fail "$(basename "$_hostf"): hosted runner on a non-exempt repo — must be [self-hosted, myai-local] (§21). Fix: ./scripts/rollout_selfhosted_runner.sh --apply"
                    fi
                done
                [ "$_any" = 0 ] && pass "CI runners: all workflows on self-hosted (§21)"
                [ "$_any" = 1 ] && ((repo_fail++))
            fi
        fi
    fi

    # 15b. This host's runners (slots of project myai, 2026-10-22) — one line per
    #      runner, master repo only, and only on a host that has runner slots.
    #      A down/offline runner warns; it never fails the repo.
    if [ "$repo_path" = "$REPO_DIR" ] && [ -f "$SCRIPT_DIR/runner_selfhosted.sh" ] \
       && [ -f "$(myai_state_home)/runners/slots.$(hostname -s 2>/dev/null | tr '[:upper:]' '[:lower:]')" ]; then
        local _rl
        while IFS= read -r _rl; do
            case "$_rl" in
                "OK   "*) pass "gh runner ${_rl#OK   }" ;;
                "WARN "*) warn "gh runner ${_rl#WARN } — scripts/runner_selfhosted.sh status" ;;
            esac
        done <<< "$(bash "$SCRIPT_DIR/runner_selfhosted.sh" check 2>&1)"
    fi

    # 15c. Runner naming (operator order 2026-11-27): every runner container is
    #      a service named for its app (gh-runner-<app>[-N]) in project myai.
    #      FAIL on one outside myai, a numbered service (gh-runner-<n>) or the
    #      pre-slot `gh-runner`, and on a docker-compose.yml whose runner
    #      services (docker-compose.override.yml) drifted from config/gh_runners.txt. Master repo only.
    if [ "$repo_path" = "$REPO_DIR" ] && [ -f "$SCRIPT_DIR/runner_selfhosted.sh" ]; then
        if [ -f "$SCRIPT_DIR/gen_runner_services.sh" ]; then
            if bash "$SCRIPT_DIR/gen_runner_services.sh" --check >/dev/null 2>&1; then
                pass "runner services in docker-compose.override.yml match config/gh_runners.txt"
            else
                fail "runner services in docker-compose.override.yml drifted from config/gh_runners.txt. Fix: scripts/gen_runner_services.sh && commit"
                ((repo_fail++))
            fi
        fi
        if docker info >/dev/null 2>&1; then
            local _ra _ra_fail=0
            while IFS= read -r _ra; do
                case "$_ra" in
                    "OK   "*) pass "runner naming: ${_ra#OK   }" ;;
                    "FAIL "*) fail "runner naming: ${_ra#FAIL }"; _ra_fail=1 ;;
                esac
            done <<< "$(bash "$SCRIPT_DIR/runner_selfhosted.sh" audit 2>&1)"
            [ "$_ra_fail" = 1 ] && ((repo_fail++))
        fi
    fi

    # 16. AI notes (§22, operator HARD RULE 2026-11-11): a public or
    #     guarded-org repo must ignore AI/ + the notes files and track none.
    #     Never auto-fixed — the fix is a chore PR (scripts/ai_notes_chore.sh).
    if declare -F ai_notes_check_repo >/dev/null 2>&1; then
        local _an
        while IFS= read -r _an; do
            case "$_an" in
                "PASS "*) pass "AI notes (§22): ${_an#PASS }" ;;
                "FAIL "*) fail "AI notes (§22): ${_an#FAIL }"; repo_fail=1 ;;
                "FIX  "*) echo "      fix: ${_an#FIX  }" ;;
            esac
        done <<< "$(ai_notes_check_repo "$repo_path" 2>/dev/null)"
    fi

    # 17. Hook paths anchored / myai-hook shimmed, and every hook resolves cleanly (ADR-041).
    check_hook_paths "$repo_path/.claude/settings.json" || repo_fail=1
    check_hook_resolution "$repo_path" || repo_fail=1

    # 18. Propagated script libs (update_all.sh FRAMEWORK_LIBS) present and
    #     current. A missing lib breaks the propagated scripts that source it
    #     (skyscrawl remote_fleet.sh, 2026-11-27) → FAIL; a stale one → WARN.
    check_framework_libs "$repo_path" || repo_fail=1

    return $repo_fail
}

# check_framework_libs REPO_PATH — compare <repo>/AI/scripts/lib/<lib> with
# master for every lib in update_all.sh's FRAMEWORK_LIBS (the manifest's single
# line is parsed, never duplicated here). Skipped for the master repo itself.
check_framework_libs() {
    local repo_path="$1" line lib missing="" stale="" ua="$SCRIPT_DIR/update_all.sh"
    [ "$repo_path" != "$REPO_DIR" ] || return 0
    [ -d "$repo_path/AI/scripts" ] || return 0
    line="$(grep -E '^FRAMEWORK_LIBS=\(' "$ua" 2>/dev/null | head -1)"
    line="${line#FRAMEWORK_LIBS=(}"; line="${line%)}"
    [ -n "$line" ] || { warn "framework libs: FRAMEWORK_LIBS not found in update_all.sh"; return 0; }
    for lib in $line; do
        [ -f "$REPO_DIR/scripts/lib/$lib" ] || continue
        if [ ! -f "$repo_path/AI/scripts/lib/$lib" ]; then
            missing="$missing $lib"
        elif ! cmp -s "$REPO_DIR/scripts/lib/$lib" "$repo_path/AI/scripts/lib/$lib"; then
            stale="$stale $lib"
        fi
    done
    if [ -n "$missing" ]; then
        fail "framework libs missing in AI/scripts/lib/:$missing — run ./scripts/update_all.sh"
    fi
    if [ -n "$stale" ]; then
        warn "framework libs stale vs master in AI/scripts/lib/:$stale — run ./scripts/update_all.sh"
    fi
    if [ -z "$missing$stale" ]; then pass "framework libs present and current in AI/scripts/lib/"; fi
    [ -z "$missing" ]
}

# ─── Main ───

echo ""
echo -e "${CYAN}╔══════════════════════════════════════════════════╗${NC}"
echo -e "${CYAN}║  AI Management Framework — Health Check          ║${NC}"
echo -e "${CYAN}╚══════════════════════════════════════════════════╝${NC}"

# Multi-Org Auth check (non-fatal, runs before repo checks)
check_org_health

# Installed myai CLI capability (host-level, once — not per repo). Hook shims
# fall back to running hook scripts directly when the CLI lacks `hook`, so this
# is a WARN, never a FAIL (mail-2950239b).
check_myai_cli_cap() {
    [ -f "$REPO_DIR/scripts/lib/myai_cli_cap.sh" ] || return 0
    # shellcheck source=lib/myai_cli_cap.sh
    . "$REPO_DIR/scripts/lib/myai_cli_cap.sh"
    local st
    st="$(MYAI_CLI_CAP_BIN="${HEALTH_MYAI_BIN:-${MYAI_CLI_CAP_BIN:-}}" myai_cli_cap_status)"
    case "$st" in
        ok*) pass "myai CLI has \`hook\` (${st#ok })" ;;
        lacks*) warn "installed myai CLI lacks \`hook\` (${st#lacks }) — hook shims fall back to running hook scripts directly. Fix: $(myai_cli_cap_fix "$REPO_DIR")" ;;
        *) warn "myai CLI not on PATH — hook shims fall back to running hook scripts directly. Fix: $(myai_cli_cap_fix "$REPO_DIR")" ;;
    esac
}
echo -e "\n${YELLOW}── myai CLI ──${NC}"
check_myai_cli_cap

# Operator names (2026-11-27): the checkout's config/operator_defaults.conf must
# match the copy in the myai state home, or hooks run from the npm package fall
# back to neutral names and drop the AI-notes guard for AI_NOTES_GUARDED_OWNERS
# (AI_RULES §22). Fix: bash scripts/operator_defaults_converge.sh.
check_operator_defaults() {
    local cv="$SCRIPT_DIR/operator_defaults_converge.sh" out rc=0
    [ -f "$cv" ] || return 0
    out="$(bash "$cv" --check 2>&1 | tail -1)" || rc=$?
    case "$rc" in
        0) pass "${out#operator defaults: }" ;;
        20) warn "operator defaults: ${out#operator defaults: } (fix: bash scripts/operator_defaults_converge.sh)" ;;
        *) warn "operator defaults: check failed — $out" ;;
    esac
}
echo -e "\n${YELLOW}── Operator defaults ──${NC}"
check_operator_defaults

if [ -n "$1" ]; then
    # Check single target
    TOTAL_REPOS=1
    check_repo "$1"
    [ $? -eq 0 ] && ((REPOS_HEALTHY++))
else
    # Check all managed repos — resolver (DB-preferred) with seed-file fallback
    if ! declare -F repo_paths >/dev/null 2>&1 && [ ! -f "$TRACKING_FILE" ]; then
        echo -e "${RED}Error: no fleet roster (scripts/lib/repo_paths.sh and $TRACKING_FILE both missing).${NC}"
        exit 1
    fi

    # Check master repo (flat structure)
    echo -e "\n${YELLOW}── Master Template ──${NC}"
    ((TOTAL_REPOS++))
    check_master "$REPO_DIR"
    [ $? -eq 0 ] && ((REPOS_HEALTHY++))

    # Roster onboarding (2026-11-26): every managed_repos.txt repo carries AI/
    # + CLAUDE.md. One line per repo, ahead of the per-repo walk below.
    echo -e "\n${YELLOW}── Roster onboarded (AI/ + CLAUDE.md) ──${NC}"
    if [ -x "$SCRIPT_DIR/check_roster_onboarded.sh" ]; then
        while IFS= read -r _ro; do
            case "$_ro" in
                "PASS "*) pass "onboarded: ${_ro#PASS }" ;;
                "FAIL "*) fail "not onboarded: ${_ro#FAIL }" ;;
                "SKIP "*) echo -e "  · ${_ro#SKIP }" ;;
            esac
        done <<< "$(MANAGED_REPOS_FILE="${MANAGED_REPOS_FILE:-$TRACKING_FILE}" "$SCRIPT_DIR/check_roster_onboarded.sh" 2>/dev/null)"
    fi

    echo -e "\n${YELLOW}── Managed Repositories ──${NC}"
    while IFS= read -r repo_path || [ -n "$repo_path" ]; do
        [ -n "$repo_path" ] || continue
        ((TOTAL_REPOS++))
        if [ ! -d "$repo_path" ]; then
            echo ""
            echo -e "${CYAN}━━━ Checking: ${repo_path} ━━━${NC}"
            fail "Directory not found"
            continue
        fi
        check_repo "$repo_path"
        [ $? -eq 0 ] && ((REPOS_HEALTHY++))
    done < <(
        if declare -F repo_paths >/dev/null 2>&1; then
            repo_paths
        else
            # legacy seed-file parse (resolver lib missing)
            grep -vE '^\s*(#|$)' "$TRACKING_FILE" | sed "s|^~/|$HOME/|"
        fi
    )
fi

# ─── Summary ───

echo ""
echo -e "${CYAN}╔══════════════════════════════════════════════════╗${NC}"
echo -e "${CYAN}║  Summary                                         ║${NC}"
echo -e "${CYAN}╚══════════════════════════════════════════════════╝${NC}"
echo ""
echo -e "  Repositories checked: ${TOTAL_REPOS}"
echo -e "  ${GREEN}Passed:${NC}  $PASS"
echo -e "  ${YELLOW}Warnings:${NC} $WARN"
echo -e "  ${RED}Failed:${NC}  $FAIL"
echo ""
echo -e "  ${CYAN}Note:${NC} this checks file EXISTENCE only. For content-level drift"
echo -e "  (a repo's settings.json/hooks/config diverging from master after a manual"
echo -e "  edit), run ./scripts/check_config_drift.sh."
echo ""

if [ $FAIL -eq 0 ]; then
    echo -e "  ${GREEN}All checks passed!${NC}"
    exit 0
elif [ $FAIL -le 3 ]; then
    echo -e "  ${YELLOW}Minor issues found — run ./scripts/update_all.sh to fix most problems.${NC}"
    exit 1
else
    echo -e "  ${RED}Significant issues — review failures above and run ./scripts/update_all.sh${NC}"
    exit 2
fi
