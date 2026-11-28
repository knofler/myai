#!/usr/bin/env python3
"""eod_report.py: renderer behind scripts/eod_report.sh (read the header there).

Read-only and sequential: one `gh pr list` per repo, a few `git` reads per repo, and
paged tasks_list calls to the local gateway. Python 3.9-safe (macOS /usr/bin/python3).
"""
import json
import os
import subprocess
import sys
import urllib.request
from datetime import date, datetime, timedelta

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from operator_names import doorway_lane  # noqa: E402
LANES = tuple(dict.fromkeys(("tech", "personal", "agy", doorway_lane())))
ALWAYS = ("tech", "personal", "agy")
ACTIVE = ("working", "review", "blocked")
TASK_STATUSES = ("pending", "working", "review", "done", "blocked", "dead_letter")
NO_COLOR = bool(os.environ.get("NO_COLOR"))

DAY = date.fromisoformat(os.environ["EOD_DATE"])
HOST = os.environ.get("EOD_HOST", "").lower()
LOCAL_HOST = os.environ.get("EOD_LOCAL_HOST", "").lower()


def run(args, cwd=None):
    try:
        p = subprocess.run(args, cwd=cwd, stdout=subprocess.PIPE,
                           stderr=subprocess.DEVNULL, universal_newlines=True, timeout=60)
        return p.returncode, p.stdout
    except (OSError, subprocess.TimeoutExpired):
        return 1, ""


def local_day(ts):
    """ISO timestamp -> local date (None when absent/unparseable)."""
    if not ts:
        return None
    s = str(ts).strip().replace("Z", "+00:00")
    if "." in s:  # 3.9 fromisoformat wants 3 or 6 fractional digits
        head, rest = s.split(".", 1)
        frac = "".join(c for c in rest if c.isdigit())
        tz = rest[len(frac):]
        s = head + "." + (frac + "000000")[:6] + tz
    try:
        dt = datetime.fromisoformat(s)
    except ValueError:
        try:
            return date.fromisoformat(s[:10])
        except ValueError:
            return None
    if dt.tzinfo is not None:
        dt = dt.astimezone()
    return dt.date()


def c(code, text):
    return text if NO_COLOR else "\033[%sm%s\033[0m" % (code, text)


# ── roster ────────────────────────────────────────────────────────────────────
def roster():
    seen, out = set(), []
    for line in os.environ.get("EOD_ROSTER", "").splitlines():
        p = line.strip()
        if p and p not in seen and os.path.isdir(p):
            seen.add(p)
            out.append(p)
    return out


def toplevel(path):
    rc, out = run(["git", "-C", path, "rev-parse", "--show-toplevel"])
    return out.strip() if rc == 0 and out.strip() else None


def slug_of(top):
    rc, url = run(["git", "-C", top, "remote", "get-url", "origin"])
    url = url.strip()
    if rc != 0 or "github.com" not in url:
        return None
    tail = url.split("github.com", 1)[1].lstrip(":/")
    return tail[:-4] if tail.endswith(".git") else tail


# ── PRs ───────────────────────────────────────────────────────────────────────
def collect_prs(repos):
    f = os.environ.get("EOD_PRS_FILE")
    if f:
        rows = []
        with open(f) as fh:
            for line in fh:
                line = line.strip()
                if line:
                    rows.append(json.loads(line))
        return rows
    rows, seen = [], set()
    since = (DAY - timedelta(days=1)).isoformat()
    for path in repos:
        top = toplevel(path)
        if not top or top in seen:
            continue
        seen.add(top)
        slug = slug_of(top)
        if not slug:
            continue
        rc, out = run(["gh", "pr", "list", "-R", slug, "--state", "all",
                       "--search", "updated:>=%s" % since, "--limit", "100", "--json",
                       "number,headRefName,baseRefName,state,createdAt,mergedAt,mergeCommit"])
        if rc != 0:
            continue
        try:
            for pr in json.loads(out or "[]"):
                pr["repo"] = os.path.basename(top)
                pr["path"] = top
                rows.append(pr)
        except ValueError:
            continue
    return rows


def lane_of(head):
    """(lane, host) for a lane branch, (None, None) otherwise."""
    if not head or not head.startswith("lane/"):
        return None, None
    seg = head.split("/")[1].lower() if head.count("/") >= 1 else ""
    if not seg:
        return None, None
    if seg in LANES:
        return seg, LOCAL_HOST
    if "-" in seg:
        host, lane = seg.rsplit("-", 1)
        if lane in LANES:
            return lane, host
    return seg, LOCAL_HOST


def in_prod(pr):
    if (pr.get("baseRefName") or "") in ("main", "master"):
        return True
    oid = (pr.get("mergeCommit") or {}).get("oid") if isinstance(pr.get("mergeCommit"), dict) else None
    path = pr.get("path")
    if not oid or not path:
        return False
    for ref in ("origin/main", "origin/master"):
        if run(["git", "-C", path, "rev-parse", "-q", "--verify", ref])[0] == 0:
            return run(["git", "-C", path, "merge-base", "--is-ancestor", oid, ref])[0] == 0
    return False


# ── tasks ─────────────────────────────────────────────────────────────────────
def gateway_call(name, args):
    url = os.environ.get("GATEWAY_MCP", "http://localhost:3100/mcp")
    body = json.dumps({"jsonrpc": "2.0", "method": "tools/call", "id": 1,
                       "params": {"name": name, "arguments": args}}).encode()
    req = urllib.request.Request(url, data=body, headers={
        "content-type": "application/json",
        "accept": "application/json, text/event-stream",
        "x-gateway-local-token": os.environ.get("GW_TOKEN", "")})
    with urllib.request.urlopen(req, timeout=20) as r:
        raw = r.read().decode("utf-8", "replace")
    if raw.lstrip().startswith("event:") or "\ndata:" in raw:
        raw = "".join(l[5:] for l in raw.splitlines() if l.startswith("data:"))
    msg = json.loads(raw)
    return json.loads(msg["result"]["content"][0]["text"])


def collect_tasks():
    f = os.environ.get("EOD_TASKS_FILE")
    if f:
        with open(f) as fh:
            data = json.load(fh)
        return data.get("tasks", []) if isinstance(data, dict) else data
    if os.environ.get("EOD_NO_NET"):
        return []
    out = []
    for st in TASK_STATUSES:
        cursor = None
        for _ in range(6):  # page cap: 6 x 500 per status
            args = {"status": st, "limit": 500}
            if cursor:
                args["cursor"] = cursor
            try:
                data = gateway_call("tasks_list", args)
            except Exception:  # gateway down: report PRs only
                return out
            out.extend(data.get("tasks", []))
            cursor = data.get("nextCursor")
            if not cursor:
                break
    return out


# ── lanes ─────────────────────────────────────────────────────────────────────
def new_lane():
    return {"pa": 0, "pf": 0, "ta": 0, "tf": 0, "open": 0, "red": 0, "test_only": 0}


def build_lanes(prs, tasks):
    lanes = {k: new_lane() for k in ALWAYS}
    for pr in prs:
        created, merged = local_day(pr.get("createdAt")), local_day(pr.get("mergedAt"))
        if created != DAY and merged != DAY:
            continue
        lane, host = lane_of(pr.get("headRefName") or "")
        if lane is None:
            lane = pr.get("repo") or "?"
        elif HOST != "all" and host != HOST:
            continue
        L = lanes.setdefault(lane, new_lane())
        L["pa"] += 1
        state = (pr.get("state") or "").upper()
        if merged == DAY:
            L["pf"] += 1
            if not in_prod(pr):
                L["test_only"] += 1
        elif state == "OPEN":
            L["open"] += 1
    for t in tasks:
        st = t.get("status") or ""
        created = local_day(t.get("createdAt"))
        done = local_day(t.get("completedAt"))
        updated = local_day(t.get("updatedAt"))
        alloc = created == DAY or done == DAY or (st in ACTIVE and updated == DAY) \
            or (st == "dead_letter" and updated == DAY)
        if not alloc:
            continue
        L = lanes.setdefault(t.get("repo") or "?", new_lane())
        L["ta"] += 1
        if st == "done" and done == DAY:
            L["tf"] += 1
        if st in ("blocked", "dead_letter"):
            L["red"] += 1
        elif st != "done":  # pending / working / review: still in flight
            L["open"] += 1
    return lanes


def tag_of(L):
    if L["red"]:
        return "🟥"
    if L["pa"] + L["ta"] == 0:
        return "⬜"
    if L["open"]:
        return "🟨"
    if L["pf"] + L["tf"] == 0:
        return "🟨"
    return "🟦" if L["test_only"] else "🟩"


COLOR = {"🟩": "32", "🟨": "33", "🟦": "34", "🟥": "31", "⬜": "90"}


def render_lanes(lanes):
    order = list(ALWAYS) + sorted(k for k in lanes if k not in ALWAYS
                                  and lanes[k]["pa"] + lanes[k]["ta"] > 0)
    w = max(len(k) for k in order)
    print(c("1", "EOD %s · host %s" % (DAY.isoformat(), HOST or "?")))
    for k in order:
        L = lanes[k]
        alloc, fin = L["pa"] + L["ta"], L["pf"] + L["tf"]
        tag = tag_of(L)
        n = int(round(10.0 * fin / alloc)) if alloc else 0
        bar = c(COLOR[tag], "█" * n) + c("90", "░" * (10 - n))
        print("%-*s %s %3d/%-3d PR %d/%d · task %d/%d  %s"
              % (w, k, bar, fin, alloc, L["pf"], L["pa"], L["tf"], L["ta"], tag))


# ── app table ─────────────────────────────────────────────────────────────────
def auth0_paths():
    out = set()
    f = os.environ.get("EOD_AUTH0_FILE", "")
    if not f or not os.path.isfile(f):
        return out
    with open(f) as fh:
        for line in fh:
            line = line.split("#", 1)[0].strip()
            cols = line.split()
            if len(cols) >= 2:
                out.add(os.path.realpath(os.path.expanduser(cols[1])))
    return out


def grep_files(top, ref, pattern, pathspecs):
    rc, out = run(["git", "-C", top, "grep", "-l", "-E", pattern, ref, "--"] + pathspecs)
    if rc != 0:
        return []
    pre = ref + ":"
    return [l[len(pre):] if l.startswith(pre) else l for l in out.splitlines() if l]


def app_row(path, auth_rows):
    top = toplevel(path)
    if not top:
        return ("⬜", "⬜", "⬜")
    ref = None
    for cand in ("origin/main", "origin/master"):
        if run(["git", "-C", top, "rev-parse", "-q", "--verify", cand])[0] == 0:
            ref = cand
            break
    if not ref:
        return ("⬜", "⬜", "⬜")
    rc, out = run(["git", "-C", top, "ls-tree", "-r", "--name-only", ref])
    files = out.splitlines() if rc == 0 else []
    code = ["*.ts", "*.tsx", "*.js", "*.jsx", "*.mjs"]

    # Auth0: roster row + an auth route or auth package
    row = os.path.realpath(path) in auth_rows or os.path.realpath(top) in auth_rows
    route = any(("/api/auth/" in "/" + f) for f in files) or bool(
        grep_files(top, ref, r'"(@auth0/[a-z-]+|next-auth|nextjs-auth0)"', ["*package.json"]))
    auth = "🟩" if row and route else ("🟨" if row or route else "⬜")

    # Brain: add-brain template + a call site outside lib/brain
    tmpl = any(f.endswith("lib/brain/complete.ts") for f in files)
    calls = [f for f in grep_files(top, ref, r"(brainComplete|parseBrain)\(", code)
             if "lib/brain/" not in f]
    brain = "🟩" if tmpl and calls else ("🟨" if tmpl or calls else "⬜")

    # SEO: metadata + sitemap + robots
    meta = bool(grep_files(top, ref, r"export (const metadata|(async )?function generateMetadata)", code))
    base = [f.rsplit("/", 1)[-1] for f in files]
    sitemap = any(b.split(".")[0] == "sitemap" and b.endswith((".ts", ".js", ".xml", ".tsx"))
                  for b in base)
    robots = any(b.split(".")[0] == "robots" and b.endswith((".ts", ".js", ".txt", ".tsx"))
                 for b in base)
    n = sum((meta, sitemap, robots))
    seo = "🟩" if n == 3 else ("🟨" if n else "⬜")
    return (auth, brain, seo)


def render_table(repos):
    auth_rows = auth0_paths()
    rows = [(os.path.basename(p.rstrip("/")),) + app_row(p, auth_rows) for p in repos]
    if not rows:
        print("(no apps in the roster)")
        return
    w = max(len("app"), max(len(r[0]) for r in rows))
    print()
    print("%-*s  Auth0  Brain  SEO" % (w, "app"))
    for name, a, b, s in rows:
        print("%-*s  %s     %s     %s" % (w, name, a, b, s))


def main():
    repos = roster()
    if os.environ.get("EOD_LANES", "1") == "1":
        # the AI root carries the lane PRs but is not on its own roster
        ai_root = os.environ.get("EOD_AI_ROOT", "")
        pr_repos = ([ai_root] if ai_root and os.path.isdir(ai_root) else []) + repos
        render_lanes(build_lanes(collect_prs(pr_repos), collect_tasks()))
    if os.environ.get("EOD_TABLE", "1") == "1":
        render_table(repos)
    return 0


if __name__ == "__main__":
    sys.exit(main())
