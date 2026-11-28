#!/usr/bin/env bash
# plans_sync.sh — import every repo's plan files into the myAI app's Plans pages
# (operator 2026-10-28: "all the plans … in the vercel app … so i dont need to
# go through the code"). The gateway stores them in Atlas (`plan_docs`, tool
# plan_doc_sync); the hosted app reads them from there.
#
# What it reads, per repo (two levels deep, *.md and *.html, READMEs skipped):
#   - this repo (the master):   plan/
#   - every managed repo:       plan/ and AI/plan/   (config/managed_repos.txt)
# Private plans never leave the Mac: config/plans_sync_ignore.txt (patterns on
# the repo-relative path or the file name), `private: true` frontmatter, or
# <meta name="private" content="true">. A plan that turns private later is
# archived by the next sync (its file no longer counts).
# Kind comes from the path (…mock….html → mock, jam/ → jam, briefs/ → brief,
# *runbook*/*routine* → routine, else plan) — see runtime/src/plans/logic.ts.
#
# Two calls per repo: the manifest (path + hash), then — only for files the
# gateway says it needs — one call per body (the gateway's JSON limit is 1 MB).
# Idempotent; plans edited in the app are left alone; a deleted file archives
# its plan, never deletes it.
#
# Usage:
#   plans_sync.sh                 # this repo + every managed repo
#   plans_sync.sh --repo <dir>    # one repo (repeatable)
#   plans_sync.sh --dry-run       # list what would be sent, no gateway calls
#   plans_sync.sh --tick          # throttled (PLANS_SYNC_EVERY s, default 600),
#                                 # quiet: log to ~/.myai/logs/plans-sync.log —
#                                 # what mail_watch.sh and boot call
# Env: PLANS_SYNC=0 disables the tick. WORKSTREAM_GATEWAY_URL / MCP_PORT pick
# the gateway (default http://localhost:3100/mcp).
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"

repos=()
dry=0
tick=0
while [ $# -gt 0 ]; do
  case "$1" in
    --repo) repos+=("$2"); shift 2 ;;
    --dry-run) dry=1; shift ;;
    --tick) tick=1; shift ;;
    -h|--help) sed -n '2,27p' "$0"; exit 0 ;;
    *) echo "plans_sync: unknown option $1" >&2; exit 2 ;;
  esac
done

home="${MYAI_USER_DIR:-$HOME/.myai}"
if [ "$tick" = 1 ]; then
  [ "${PLANS_SYNC:-1}" = 1 ] || exit 0
  stamp="$home/state/plans-sync.$(hostname -s 2>/dev/null || echo host).stamp"
  now="$(date +%s)"
  last="$(cat "$stamp" 2>/dev/null || echo 0)"
  case "$last" in ''|*[!0-9]*) last=0 ;; esac
  [ $((now - last)) -ge "${PLANS_SYNC_EVERY:-600}" ] || exit 0
  mkdir -p "$home/state" "$home/logs" 2>/dev/null || true
  printf '%s\n' "$now" > "$stamp" 2>/dev/null || true
  exec >> "$home/logs/plans-sync.log" 2>&1
  printf '%s plans sync\n' "$(date '+%F %T')"
fi

if [ "${#repos[@]}" -eq 0 ]; then
  repos+=("$ROOT")
  if [ -f "$ROOT/config/managed_repos.txt" ]; then
    while IFS= read -r line; do
      line="${line%%#*}"
      line="$(printf '%s' "$line" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
      [ -n "$line" ] || continue
      line="${line/#\~/$HOME}"
      [ -d "$line" ] && repos+=("$line")
    done < "$ROOT/config/managed_repos.txt"
  fi
fi

if [ -z "${GATEWAY_LOCAL_TOKEN:-}" ] && [ -f "$HERE/lib/gateway.sh" ]; then
  # shellcheck source=/dev/null
  . "$HERE/lib/gateway.sh" >/dev/null 2>&1 || true
fi

export PS_DRY="$dry" PS_MASTER="$ROOT"
export PS_URL="${WORKSTREAM_GATEWAY_URL:-http://localhost:${MCP_PORT:-3100}/mcp}"
export PS_TOKEN="${GATEWAY_LOCAL_TOKEN:-myai-local-bridge-dev}"
export PS_LANE="${MYAI_LANE:-$(hostname -s 2>/dev/null | tr '[:upper:]' '[:lower:]')}"

python3 - "${repos[@]}" <<'PY'
import fnmatch, hashlib, json, os, re, subprocess, sys, urllib.request

DRY = os.environ.get("PS_DRY") == "1"
URL, TOKEN, LANE = os.environ["PS_URL"], os.environ["PS_TOKEN"], os.environ["PS_LANE"]
MASTER = os.path.realpath(os.environ["PS_MASTER"])
SKIP_DIRS = {"node_modules", ".git", "archive", ".next"}
IGNORE = []
try:
    for raw in open(os.path.join(MASTER, "config", "plans_sync_ignore.txt"), encoding="utf-8"):
        pat = raw.split("#", 1)[0].strip()
        if pat:
            IGNORE.append(pat)
except OSError:
    pass

def ignored(rel):
    name = os.path.basename(rel)
    return any(fnmatch.fnmatchcase(rel, p) or fnmatch.fnmatchcase(name, p) for p in IGNORE)

PRIVATE_HTML = re.compile(r"<meta\s+name=[\"']private[\"']\s+content=[\"'](?:true|yes)[\"']", re.I)
FRONTMATTER = re.compile(r"\A---\r?\n(.*?)\r?\n---\r?\n", re.S)

def is_private(rel, text):
    if rel.lower().endswith((".html", ".htm")):
        return bool(PRIVATE_HTML.search(text))
    fm = FRONTMATTER.match(text)
    return bool(fm and re.search(r"^private\s*:\s*[\"']?(?:true|yes)[\"']?\s*$", fm.group(1), re.I | re.M))

def call(name, args, timeout=30):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": args}}).encode()
    req = urllib.request.Request(URL, data=body, headers={
        "content-type": "application/json", "accept": "application/json, text/event-stream", "x-gateway-local-token": TOKEN})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        raw = r.read().decode()
    for line in raw.splitlines():  # SSE or plain JSON
        line = line[6:] if line.startswith("data: ") else line
        if line.startswith("{"):
            msg = json.loads(line)
            if "error" in msg:
                raise RuntimeError(msg["error"].get("message", "gateway error"))
            res = msg.get("result", {})
            text = (res.get("content") or [{}])[0].get("text", "")
            if res.get("isError"):
                raise RuntimeError(text[:300])
            try:
                return json.loads(text)
            except ValueError:
                raise RuntimeError(text[:300])
    raise RuntimeError("empty gateway reply")

def repo_name(d):
    try:
        url = subprocess.run(["git", "-C", d, "remote", "get-url", "origin"], capture_output=True, text=True, timeout=5).stdout.strip()
    except Exception:
        url = ""
    if url:
        return url.rstrip("/").removesuffix(".git").replace(":", "/").split("/")[-1]
    return os.path.basename(d.rstrip("/"))

def plan_files(d):
    roots = ["plan"] if os.path.realpath(d) == MASTER else ["plan", "AI/plan"]
    out = []
    for root in roots:
        base = os.path.join(d, root)
        if not os.path.isdir(base):
            continue
        for cur, dirs, files in os.walk(base):
            depth = os.path.relpath(cur, base).count(os.sep) + (0 if cur == base else 1)
            dirs[:] = [x for x in dirs if x not in SKIP_DIRS and not x.startswith(".")] if depth < 1 else []
            for f in sorted(files):
                if f.lower() == "readme.md" or not f.lower().endswith((".md", ".html", ".htm")):
                    continue
                full = os.path.join(cur, f)
                out.append((os.path.relpath(full, d), full))
    return out

def sha16(data):
    return hashlib.sha256(data).hexdigest()[:16]

if not DRY:
    try:
        call("plan_doc_list", {"limit": 1}, timeout=3)
    except Exception as e:
        print(f"plans_sync: gateway unreachable ({e}); nothing sent")
        sys.exit(0)

total = {"repos": 0, "created": 0, "updated": 0, "unchanged": 0, "skipped": 0, "archived": 0, "linked": 0, "private": 0, "failed": 0}
for d in dict.fromkeys(sys.argv[1:]):
    files = plan_files(d)
    if not files:
        continue
    repo = repo_name(d)
    total["repos"] += 1
    blobs = {}
    manifest = []
    private = 0
    for rel, full in files:
        if ignored(rel):
            private += 1
            continue
        try:
            data = open(full, "rb").read()
        except OSError:
            continue
        text = data.decode("utf-8", "replace")
        if is_private(rel, text):
            private += 1
            continue
        blobs[rel] = text
        manifest.append({"path": rel, "hash": sha16(text.encode("utf-8"))})
    total["private"] += private
    if DRY:
        print(f"{repo}: {len(manifest)} file(s){f', {private} private skipped' if private else ''}")
        for m in manifest:
            print(f"  {m['path']}  {m['hash']}")
        continue
    try:
        res = call("plan_doc_sync", {"repo": repo, "files": manifest, "complete": True, "lane": LANE})
    except Exception as e:
        print(f"{repo}: manifest failed — {e}")
        total["failed"] += 1
        continue
    agg = {k: list(res.get(k, [])) for k in ("created", "updated", "skipped", "archived", "linked")}
    agg["unchanged"] = res.get("unchanged", 0)
    for path in res.get("need", []):
        h = next((m["hash"] for m in manifest if m["path"] == path), None)
        try:
            r = call("plan_doc_sync", {"repo": repo, "files": [{"path": path, "hash": h, "body": blobs[path]}], "lane": LANE}, timeout=60)
            for k in ("created", "updated", "skipped", "linked"):
                agg[k] += r.get(k, [])
        except Exception as e:
            print(f"{repo}: {path} failed — {e}")
            total["failed"] += 1
    line = ", ".join(f"{len(agg[k])} {k}" for k in ("created", "updated", "archived", "linked", "skipped") if agg[k])
    unchanged = (f", {agg['unchanged']} unchanged" if agg["unchanged"] else "") + (f", {private} private skipped" if private else "")
    print(f"{repo}: {len(manifest)} file(s) — {line or 'no changes'}{unchanged}")
    for k in ("created", "updated", "skipped", "archived", "linked"):
        total[k] += len(agg[k])
    total["unchanged"] += agg["unchanged"]

if not DRY:
    print("plans_sync: " + ", ".join(f"{v} {k}" for k, v in total.items()))
PY
