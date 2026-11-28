#!/usr/bin/env bash
# vercel_git.sh — make a Vercel project deploy from GitHub with production = main.
#
# Why (incident 2026-11-24): the blueprint created Vercel projects with a CLI
# `vercel deploy` / `vercel link` and never checked the Git link or the GitHub
# default branch. Vercel copies the GitHub default branch into the project's
# production branch when the repo is first linked, so a repo whose default was
# `test` (plank) got productionBranch=test: merges to main landed as previews
# and prod had to be pushed by hand with `vercel deploy --prod`.
#
# Functions (bash-3.2 safe; host tools only: curl, python3, gh):
#   vercel_git_status <project.json>        prints "<type> <org>/<repo> <prodBranch>";
#                                            rc 0 linked+main, 1 unlinked, 2 wrong branch,
#                                            3 unknown (no token/network), 4 project 404 (stale .vercel)
#   vercel_git_ensure <dir> <owner/repo>    set GH default=main, link (or re-link) via the
#                                            Vercel API, re-check; rc 0 only when verified
#   vercel_linked_slugs                     prints every GitHub "owner/repo" (lowercase) that a
#                                            Vercel project in ANY scope (personal + each team)
#                                            is git-linked to; rc 0 only if every scope answered
#
# Token: $VERCEL_TOKEN, else the Vercel CLI auth.json. Never printed.

_vg_token() {
  if [[ -n "${VERCEL_TOKEN:-}" ]]; then printf '%s' "$VERCEL_TOKEN"; return 0; fi
  local f
  for f in "$HOME/Library/Application Support/com.vercel.cli/auth.json" \
           "${XDG_DATA_HOME:-$HOME/.local/share}/com.vercel.cli/auth.json"; do
    if [[ -f "$f" ]]; then
      python3 -c 'import json,sys;print(json.load(open(sys.argv[1])).get("token",""),end="")' "$f" 2>/dev/null && return 0
    fi
  done
  return 1
}

# _vg_ids <project.json> -> "projectId orgId"
_vg_ids() {
  python3 -c 'import json,sys;d=json.load(open(sys.argv[1]));print(d.get("projectId",""),d.get("orgId",""))' "$1" 2>/dev/null
}

# _vg_api <METHOD> <path> <orgId> [json-body]
_vg_api() {
  local method="$1" ep="$2" org="$3" body="${4:-}" tok q
  tok="$(_vg_token)" || return 1
  [[ -n "$tok" ]] || return 1
  q="teamId=$org"; [[ "$org" == team_* ]] || q=""
  local url="${VERCEL_API_BASE:-https://api.vercel.com}${ep}"
  [[ -n "$q" ]] && url="${url}?${q}"
  if [[ -n "$body" ]]; then
    curl -sS -m 15 -X "$method" -H "Authorization: Bearer $tok" -H "Content-Type: application/json" \
      --data "$body" "$url"
  else
    curl -sS -m 15 -X "$method" -H "Authorization: Bearer $tok" "$url"
  fi
}

vercel_git_status() {
  local pj="$1" ids pid org out
  [[ -f "$pj" ]] || { echo "none - -"; return 3; }
  ids="$(_vg_ids "$pj")"; pid="${ids%% *}"; org="${ids#* }"
  [[ -n "$pid" ]] || { echo "none - -"; return 3; }
  out="$(_vg_api GET "/v9/projects/$pid" "$org")" || { echo "unknown - -"; return 3; }
  printf '%s' "$out" | python3 -c '
import json,sys
try: d=json.load(sys.stdin)
except Exception: print("unknown - -"); sys.exit(3)
if "error" in d:
    if (d["error"] or {}).get("code")=="not_found": print("missing - -"); sys.exit(4)
    print("unknown - -"); sys.exit(3)
l=d.get("link") or {}
if not l.get("type"): print("none - -"); sys.exit(1)
pb=l.get("productionBranch") or "-"
print("%s %s/%s %s" % (l.get("type"), l.get("org") or l.get("projectNamespace") or "?", l.get("repo") or l.get("projectName") or "?", pb))
sys.exit(0 if pb=="main" else 2)'
}

vercel_git_ensure() {
  local slug="$2" pj="$1/.vercel/project.json" ids pid org st rc
  [[ -f "$pj" ]] || { echo "vercel_git: no $pj — run vercel link first" >&2; return 1; }
  [[ "$slug" == */* ]] || { echo "vercel_git: need <owner>/<repo>, got '$slug'" >&2; return 1; }
  ids="$(_vg_ids "$pj")"; pid="${ids%% *}"; org="${ids#* }"

  # 1. GitHub default branch = main (Vercel derives the production branch from it).
  if gh api "repos/$slug/branches/main" >/dev/null 2>&1; then
    local cur; cur="$(gh repo view "$slug" --json defaultBranchRef -q .defaultBranchRef.name 2>/dev/null)"
    if [[ "$cur" != "main" ]]; then
      if ! gh repo edit "$slug" --default-branch main >/dev/null 2>&1; then
        echo "vercel_git: could not set default branch on $slug" >&2; return 1
      fi
      echo "vercel_git: GitHub default branch $cur -> main"
    fi
  else
    echo "vercel_git: $slug has no main branch on GitHub — push main first" >&2; return 1
  fi

  # 2. Link, or re-link when the production branch is wrong.
  st="$(vercel_git_status "$pj")"; rc=$?
  if [[ $rc -eq 2 ]]; then
    echo "vercel_git: linked with wrong production branch ($st) — re-linking"
    _vg_api DELETE "/v9/projects/$pid/link" "$org" >/dev/null || return 1
    rc=1
  fi
  if [[ $rc -eq 1 ]]; then
    _vg_api POST "/v9/projects/$pid/link" "$org" "{\"type\":\"github\",\"repo\":\"$slug\"}" >/dev/null || return 1
  fi

  # 3. Verify — never report success on an unchecked link.
  st="$(vercel_git_status "$pj")"; rc=$?
  if [[ $rc -eq 0 ]]; then echo "vercel_git: OK $st"; return 0; fi
  echo "vercel_git: NOT verified ($st, rc $rc). Fix: Vercel → project → Settings → Git, connect $slug, production branch main" >&2
  return 1
}

vercel_linked_slugs() {
  local tok
  tok="$(_vg_token)" || return 1
  [[ -n "$tok" ]] || return 1
  VG_TOK="$tok" VG_BASE="${VERCEL_API_BASE:-https://api.vercel.com}" python3 -c '
import json, os, sys, urllib.request
tok, base = os.environ["VG_TOK"], os.environ["VG_BASE"]
def get(path):
    req = urllib.request.Request(base + path, headers={"Authorization": "Bearer " + tok})
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.load(r)
try:
    scopes = [""] + [t["id"] for t in get("/v2/teams").get("teams", [])]
    slugs = set()
    for team in scopes:
        until = ""
        while True:
            q = "/v9/projects?limit=100" + ("&teamId=" + team if team else "") + ("&until=" + str(until) if until else "")
            d = get(q)
            for p in d.get("projects", []):
                l = p.get("link") or {}
                o, r = l.get("org") or l.get("projectNamespace"), l.get("repo") or l.get("projectName")
                if l.get("type") and o and r:
                    slugs.add(("%s/%s" % (o, r)).lower())
            until = (d.get("pagination") or {}).get("next")
            if not until:
                break
except Exception:
    sys.exit(1)
for s in sorted(slugs):
    print(s)
'
}
