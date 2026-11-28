#!/usr/bin/env bash
# ship_lock.sh — the swarm ship lock (plan/SWARM_COORDINATOR_PLAN.md row 4,
# spec §4): while a swarm is ACTIVE on this Mac, only the coordinator SESSION
# merges. Workers open PRs (gh pr create is never locked — operator option 1)
# and mail the coordinator.
#
# Usage:
#   ship_lock.sh check
#     exit 0 (allow) when
#       • no swarm is active on this Mac (no ~/.myai/swarm/active.<host> marker —
#         written by `swarm master take`, removed by `swarm master stop`): the
#         normal single-session `ship it` is untouched, no gateway call is made;
#       • no VALID coordinator lease exists (`swarm-coordinator:<host>` —
#         active-active, each Mac's coordinator merges for its own agents — or
#         `swarm-coordinator:fleet` under `coordinator_mode fleet`; both are read
#         during a migration, a fleet lease from ANOTHER Mac never counts in
#         active-active — scripts/lib/keyed_lease.sh kl_coord_keys/kl_coord_get);
#       • THIS session holds it — holder "<host>/<lane>/<pid>" with <pid> the
#         claude/agy session pid (_lanes_self_pid); another session of the same
#         lane does NOT count;
#       • SHIP_LOCK_OFF=1 in the session's environment (the operator's go); or
#       • the gateway can't be reached (one-line warning — never brick shipping); or
#       • OWN PR INTO TEST (operator 2026-11-23, mail-8764d312): any lane
#         session (never the router) merges ONE named PR whose base is `test`
#         and whose head is its own lane branch; the decider may merge any PR
#         into test. No decider mail needed. main stays operator-only; or
#       • DECIDER-REQUESTED MERGE INTO TEST (operator 2026-11-20, option B): this
#         session is the HEAVY lane (config/swarm_roles.txt, e.g. tech), the
#         command merges ONE named PR whose base is `test`, and the heavy lane's
#         mailbox (<host>/<heavy>) holds a kind=request mail FROM the decider
#         (<host>/<decider>, e.g. personal) naming that PR (#N or …/pull/N), sent
#         within SHIP_LOCK_GO_MAX_AGE s (default 86400). The command text comes
#         in $SHIP_LOCK_CMD (hooks/pre-tool/01 passes it). A PR into `main`
#         still needs the operator's go — the decider's mail is not enough.
#     exit 1 (refuse) otherwise; the message names the coordinator and says
#       what to do instead.
#   ship_lock.sh is-merge   (command text on stdin)
#     exit 0 when the shell command MERGES a PR: `gh … pr … merge` as command
#     words (any spacing, inside chains with && ; || |), or `gh api` on
#     …/pulls/<n>/merge (or a GraphQL mergePullRequest). Quoted text is data,
#     not a command: `git commit -m "… gh pr merge …"` is not a merge.
#
# Enforced by hooks/pre-tool/01-block-push-main.sh (no .claude/settings.json
# change). Limits: like every hook rail it binds only sessions that run the
# hooks; a hand-run `gh` in a plain terminal, `bash -c "<string>"`, and the
# GitHub MCP server's merge tool (an MCP call, not Bash) are outside it.
# GitHub branch protection stays the real backstop.
#
# bash 3.2-safe; safe under `set -euo pipefail`. Source with SHIP_LOCK_LIB_ONLY=1;
# tests stub kl_call or set MYAI_LEASE_STUB (scripts/lib/keyed_lease.sh).
set -u

SL_HERE="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
# shellcheck source=/dev/null
. "$SL_HERE/lib/session_registry.sh"
# shellcheck source=/dev/null
. "$SL_HERE/lib/session_lanes.sh"
# shellcheck source=/dev/null
. "$SL_HERE/lib/keyed_lease.sh"
# shellcheck source=/dev/null
. "$SL_HERE/lib/swarm_host_roles.sh"

# ship_lock_pr_target <command> → "<N><TAB><owner/repo>" for the PR a merge
# command names; repo empty when the command does not say. Understands
#   gh pr merge 12 · gh pr merge -R o/r 12 · gh -R o/r pr merge 12
#   gh pr merge --repo=o/r 12 · gh pr merge https://github.com/o/r/pull/12
#   gh api [-X PUT] repos/o/r/pulls/12/merge
# Prints nothing when it names no PR (a bare `gh pr merge` on the branch).
ship_lock_pr_target() {
  printf '%s' "$1" | /usr/bin/python3 -c '
import re, shlex, sys
cmd = sys.stdin.read()
try:
    toks = shlex.split(cmd)
except ValueError:
    toks = cmd.split()
m = re.search(r"repos/([^/\s]+/[^/\s]+)/pulls/(\d+)/merge", cmd) or re.search(r"(?:^|\s)(?:/)?pulls/(\d+)/merge", cmd)
if m:
    if m.lastindex == 2:
        print("%s\t%s" % (m.group(2), m.group(1)), end="")
    else:
        print("%s\t" % m.group(1), end="")
    sys.exit(0)
VALUE = {"-R", "--repo", "-t", "--subject", "-b", "--body", "-F", "--body-file",
         "--match-head-commit", "-A", "--author-email"}
repo, num, after, cddir = "", "", False, ""
i = 0
while i < len(toks):
    t = toks[i]
    if t == "cd" and not num and i + 1 < len(toks) and (i == 0 or toks[i - 1] in (";", "&&", "||", "(")):
        cddir = toks[i + 1].rstrip(";"); i += 2; continue
    if t in ("-R", "--repo") and i + 1 < len(toks):
        repo = toks[i + 1]; i += 2; continue
    if t.startswith("--repo="):
        repo = t.split("=", 1)[1]; i += 1; continue
    if t in VALUE:
        i += 2; continue
    if t in (";", "&&", "||", "|"):
        if num:
            break
        after = False; i += 1; continue
    if after and not num and not t.startswith("-"):
        u = re.search(r"github\.com/([^/\s]+/[^/\s]+)/pull/(\d+)", t)
        if u:
            num = u.group(2); repo = repo or u.group(1)
        elif re.fullmatch(r"#?\d+", t):
            num = t.lstrip("#")
        else:
            after = False
    if t == "merge" and i > 0 and "pr" in toks[max(0, i - 4):i]:
        after = True
    i += 1
if num:
    print("%s\t%s\t%s" % (num, repo, "" if repo else cddir), end="")
' 2>/dev/null || true
}

# _sl_dir_repo <dir> → owner/repo from <dir>'s origin remote (empty on any
# failure). Used when a merge names no -R but runs after `cd <dir> &&`, so
# the PR is looked up in the repo the command targets — not the session's
# project dir (bug: a fleet repo PR resolved against the AI repo, 2026-11-24).
_sl_dir_repo() {
  local d="$1" url
  [ -n "$d" ] || return 0
  case "$d" in \~|\~/*) d="$HOME${d#\~}" ;; esac
  [ -d "$d" ] || return 0
  url="$(git -C "$d" remote get-url origin 2>/dev/null)" || return 0
  printf '%s' "$url" | sed -nE 's#^(git@[^:]+:|[a-z+]+://([^@/]+@)?[^/]+/)([^/]+/[^/]+)$#\3#p' | sed 's#\.git$##'
}

# _sl_target_repo <target-line> → the repo field, falling back to the cd dir.
_sl_target_repo() {
  local repo dir
  repo="$(printf '%s' "$1" | cut -s -f2)"
  if [ -z "$repo" ]; then dir="$(printf '%s' "$1" | cut -s -f3)"; repo="$(_sl_dir_repo "$dir")"; fi
  printf '%s' "$repo"
}

# ship_lock_pr_number <command> → just the PR number (see ship_lock_pr_target).
ship_lock_pr_number() { ship_lock_pr_target "$1" | cut -f1; }

# _sl_pr_field <n> <owner/repo|""> <field> → the PR's <field> on stdout, rc 0.
# A failed `gh pr view` (network blip, auth, rate limit, wrong repo) is
# retried once; if it still fails, rc 1 and stdout is gh's error. Callers must
# NOT read an empty value as a wrong base/head: a fleet repo PR (2026-11-26)
# was refused as "targets 'unknown'" when the lookup itself had failed.
_sl_pr_field() {
  local n="$1" repo="$2" field="$3" out err ef try rc
  ef="$(mktemp "${TMPDIR:-/tmp}/ship_lock_gh.XXXXXX")" || ef=/dev/null
  for try in 1 2; do
    rc=0
    if [ -n "$repo" ]; then
      out="$(gh pr view "$n" -R "$repo" --json "$field" -q ".$field" 2>"$ef")" || rc=$?
    else
      out="$(gh pr view "$n" --json "$field" -q ".$field" 2>"$ef")" || rc=$?
    fi
    if [ "$rc" -eq 0 ] && [ -n "$out" ]; then
      [ "$ef" = /dev/null ] || rm -f "$ef"
      printf '%s' "$out"; return 0
    fi
    [ "$try" = 1 ] && sleep "${SHIP_LOCK_GH_RETRY_SLEEP:-1}"
  done
  err="$(tr '\n' ' ' < "$ef" 2>/dev/null | sed 's/  */ /g; s/ $//' | cut -c1-200)"
  [ "$ef" = /dev/null ] || rm -f "$ef"
  printf '%s' "${err:-no output}"
  return 1
}

# _sl_lookup_why <n> <repo> <what> <gh-error> → the refusal text for a failed lookup.
_sl_lookup_why() {
  local where="$2"
  [ -n "$where" ] || where="the current directory's repo"
  printf "could not read PR #%s's %s from %s (gh: %s) — a lookup failure, not a wrong target; retry the merge" \
    "$1" "$3" "$where" "$4"
}

# _sl_pr_base <n> [owner/repo] → the PR's base branch; -R is passed through
# when the merge command named a repo (stub: SHIP_LOCK_PR_BASE; the call is
# recorded in SHIP_LOCK_GH_LOG for tests). rc 1 + gh's error on a failed lookup.
_sl_pr_base() {
  if [ -n "${SHIP_LOCK_GH_LOG:-}" ]; then printf 'gh pr view %s%s\n' "$1" "${2:+ -R $2}" >> "$SHIP_LOCK_GH_LOG"; fi
  if [ -n "${SHIP_LOCK_PR_BASE:-}" ]; then printf '%s' "$SHIP_LOCK_PR_BASE"; return 0; fi
  _sl_pr_field "$1" "${2:-}" baseRefName
}

# _sl_pr_head <n> [owner/repo] → the PR's head branch (stub: SHIP_LOCK_PR_HEAD).
_sl_pr_head() {
  if [ -n "${SHIP_LOCK_PR_HEAD:-}" ]; then printf '%s' "$SHIP_LOCK_PR_HEAD"; return 0; fi
  _sl_pr_field "$1" "${2:-}" headRefName
}

# ship_lock_self_merge <holder> → 0 (allowed, one line on stderr) when a lane
# merges its OWN PR into test (operator mail-8764d312, 2026-11-23: "tech,
# personal and agy each merge their OWN green PRs into test with no doorway
# request; main stays operator-only"). OWN = the head branch is the lane's
# (lane/<host>-<lane>/… or lane/<lane>/…); the decider may merge any PR into
# test. Green is GitHub branch protection's job (required checks on test).
# The router lane (comms) never merges. 1 otherwise, SL_SELF_WHY set.
ship_lock_self_merge() {
  local me n target repo base head host
  SL_SELF_WHY=""
  me="$(session_profile)"
  [ -n "$me" ] || return 1
  shr_lane_blocked "$me" && return 1
  target="$(ship_lock_pr_target "${SHIP_LOCK_CMD:-}")"
  n="$(printf '%s' "$target" | cut -f1)"; repo="$(_sl_target_repo "$target")"
  if [ -z "$n" ]; then SL_SELF_WHY="name the PR number in the merge command (gh pr merge <N>)"; return 1; fi
  if ! base="$(_sl_pr_base "$n" "$repo")"; then
    SL_SELF_WHY="$(_sl_lookup_why "$n" "$repo" base "$base")"
    return 1
  fi
  if [ "$base" != test ]; then
    SL_SELF_WHY="PR #$n targets '${base:-unknown}', not test — a merge into main needs the operator's go"
    return 1
  fi
  if [ "$me" != "$(shr_decider_lane)" ]; then
    host="$(kl_host | tr '[:upper:]' '[:lower:]')"
    if ! head="$(_sl_pr_head "$n" "$repo")"; then
      SL_SELF_WHY="$(_sl_lookup_why "$n" "$repo" head "$head")"
      return 1
    fi
    case "$head" in
      "lane/$host-$me/"*|"lane/$me/"*) ;;
      *) SL_SELF_WHY="PR #$n head '${head:-unknown}' is not a $me lane branch — merge only your OWN PRs (lane/$host-$me/…)"; return 1 ;;
    esac
  fi
  echo "ship_lock: allowed — $me merges its own PR #$n into test (coordinator $1)" >&2
  return 0
}

# ship_lock_decider_go <n> → 0 when <host>/<heavy>'s mailbox (acked or not)
# holds a kind=request from <host>/<decider> naming PR <n>, young enough.
ship_lock_decider_go() {
  local n="$1" host res
  host="$(kl_host)"
  res="$(KL_TIMEOUT="${SHIP_LOCK_TIMEOUT:-3}" kl_call mail_inbox "$(printf '{"to":"%s/%s","includeAcked":true,"limit":100}' "$host" "$(shr_heavy_lane)")")" || return 1
  printf '%s' "$res" | N="$n" FROM="$host/$(shr_decider_lane)" MAXAGE="${SHIP_LOCK_GO_MAX_AGE:-86400}" /usr/bin/python3 -c '
import datetime, json, os, re, sys
try:
    msgs = json.loads(sys.stdin.read()).get("messages") or []
except Exception:
    sys.exit(1)
n, frm, maxage = os.environ["N"], os.environ["FROM"].lower(), int(os.environ["MAXAGE"])
rx = re.compile(r"(#|/pull/)" + re.escape(n) + r"\b")
now = datetime.datetime.now(datetime.timezone.utc)
for m in msgs:
    if str(m.get("from", "")).lower() != frm or m.get("kind") != "request":
        continue
    if not rx.search(str(m.get("subject", "")) + "\n" + str(m.get("body", ""))):
        continue
    # No / unparseable createdAt → not provably young enough → not a go.
    try:
        age = (now - datetime.datetime.fromisoformat(str(m.get("createdAt") or "").replace("Z", "+00:00"))).total_seconds()
    except Exception:
        continue
    if age > maxage:
        continue
    sys.exit(0)
sys.exit(1)
' 2>/dev/null
}

# ship_lock_heavy_merge <holder> → 0 (allowed, one line on stderr) when the
# heavy lane merges a decider-requested PR into test; 1 otherwise, with
# SL_HEAVY_WHY set to the reason when this WAS a heavy-lane attempt.
ship_lock_heavy_merge() {
  local n base target repo
  SL_HEAVY_WHY=""
  [ "$(session_profile)" = "$(shr_heavy_lane)" ] || return 1
  target="$(ship_lock_pr_target "${SHIP_LOCK_CMD:-}")"
  n="$(printf '%s' "$target" | cut -f1)"; repo="$(_sl_target_repo "$target")"
  if [ -z "$n" ]; then SL_HEAVY_WHY="name the PR number in the merge command (gh pr merge <N>) so the decider's request can be matched"; return 1; fi
  # The decider's mail first: one gateway read, and no `gh` call at all unless
  # the decider actually asked for this PR.
  if ! ship_lock_decider_go "$n"; then
    SL_HEAVY_WHY="no kind=request from $(kl_host)/$(shr_decider_lane) naming PR #$n in $(kl_host)/$(shr_heavy_lane)'s mailbox"
    return 1
  fi
  if ! base="$(_sl_pr_base "$n" "$repo")"; then
    SL_HEAVY_WHY="$(_sl_lookup_why "$n" "$repo" base "$base")"
    return 1
  fi
  if [ "$base" != test ]; then
    SL_HEAVY_WHY="PR #$n targets '${base:-unknown}', not test — a merge into main needs the operator's go (operator: SHIP_LOCK_OFF=1)"
    return 1
  fi
  echo "ship_lock: allowed — $(session_profile) merges PR #$n into test on $(shr_decider_lane)'s request (coordinator $1)" >&2
  return 0
}

ship_lock_check() {
  local key info holder epoch stale me pid lane
  if [ "${SHIP_LOCK_OFF:-0}" = 1 ]; then return 0; fi
  [ -f "$(kl_active_marker)" ] || return 0
  # This Mac's key first, then (during a migration) the other coordinator key:
  # the first VALID lease is the coordinator (kl_coord_keys, keyed_lease.sh).
  holder=""
  for key in $(kl_coord_keys); do
    if ! info="$(KL_TIMEOUT="${SHIP_LOCK_TIMEOUT:-3}" kl_coord_get "$key")"; then
      echo "ship_lock: gateway unreachable — coordinator lease not checked, allowing" >&2
      return 0
    fi
    case "$info" in present*) ;; *) continue ;; esac
    IFS="$(printf '\t')" read -r _ holder epoch stale _ <<EOF
$info
EOF
    if [ "$stale" = true ]; then holder=""; continue; fi
    break
  done
  [ -n "$holder" ] || return 0
  pid="$(_lanes_self_pid)"
  me="$(kl_host)/$(session_profile)/${pid:-<no-session>}"
  if [ -n "$pid" ] && [ "$holder" = "$me" ]; then return 0; fi
  if ship_lock_heavy_merge "$holder"; then return 0; fi
  if ship_lock_self_merge "$holder"; then return 0; fi
  lane="$(kl_holder_lane "$holder")"
  if [ "$lane" = "$(session_profile)" ]; then
    echo "ship_lock: BLOCKED — another $lane session is coordinator ($holder, epoch $epoch); this session is $me." >&2
  else
    echo "ship_lock: BLOCKED — coordinator is $lane ($holder, epoch $epoch) on ${holder%%/*}." >&2
  fi
  echo "  Only the coordinator session merges. Open the PR (gh pr create is allowed) and mail it instead:" >&2
  echo "    ./scripts/tell.sh --kind merge-go $lane \"ready to merge: <PR url> — <summary>\"" >&2
  echo "  (who coordinates: ./scripts/swarm_master.sh who · operator override: start the session with SHIP_LOCK_OFF=1)" >&2
  if [ -n "${SL_HEAVY_WHY:-}" ]; then echo "  heavy-lane merge into test not allowed: $SL_HEAVY_WHY" >&2; fi
  if [ -n "${SL_SELF_WHY:-}" ]; then echo "  own-PR merge into test not allowed: $SL_SELF_WHY" >&2; fi
  return 1
}

# ship_lock_is_merge — stdin = a shell command line. 0 = it merges a PR.
ship_lock_is_merge() {
  /usr/bin/python3 -c '
import re, shlex, sys

cmd = sys.stdin.read()
API_MERGE = re.compile(r"(^|/)pulls/[^/\s]+/merge/?$")
FALLBACK = re.compile(r"\bgh\s+(-\S+\s+)*pr\s+(-\S+\s+)*merge\b|pulls/[^/\s]+/merge|mergePullRequest")
PUNCT = set(";&|()<>\n")
WRAPPERS = {"env", "command", "exec", "time", "nohup", "sudo", "builtin", "noglob"}
VALUE_FLAGS = {"-R", "--repo", "-X", "--method", "-H", "--header", "-f", "--raw-field",
               "-F", "--field", "-q", "--jq", "-t", "--template", "--hostname", "--input",
               "-p", "--preview", "--cache"}

try:
    lex = shlex.shlex(cmd, posix=True, punctuation_chars=";&|()<>\n")
    lex.whitespace = " \t\r"
    lex.whitespace_split = True
    tokens = list(lex)
except ValueError:
    sys.exit(0 if FALLBACK.search(cmd) else 1)

segments, cur = [], []
for t in tokens:
    if t and set(t) <= PUNCT:
        segments.append(cur); cur = []
    else:
        cur.append(t)
segments.append(cur)

def is_merge(words):
    i = 0
    while i < len(words) and (re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", words[i]) or words[i] in WRAPPERS):
        i += 1
    words = words[i:]
    if not words or words[0].rsplit("/", 1)[-1] != "gh":
        return False
    pos, j, rest = [], 1, words[1:]
    while j < len(words):
        w = words[j]
        if w in VALUE_FLAGS:
            j += 2; continue
        if not w.startswith("-"):
            pos.append(w)
        j += 1
    if len(pos) >= 2 and pos[0] == "pr" and pos[1] == "merge":
        return True
    if pos and pos[0] == "api":
        return any(API_MERGE.search(w) or "mergePullRequest" in w for w in rest)
    return False

sys.exit(0 if any(is_merge(s) for s in segments) else 1)
'
}

[ -n "${SHIP_LOCK_LIB_ONLY:-}" ] && return 0

case "${1:-check}" in
  check) ship_lock_check ;;
  is-merge) ship_lock_is_merge ;;
  *) echo "usage: ship_lock.sh check | is-merge (command on stdin)" >&2; exit 2 ;;
esac
