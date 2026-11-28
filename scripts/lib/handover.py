#!/usr/bin/env python3
"""handover.py — the verified wrap handover (brief HANDOVER_VERIFIED_2026-11-26).

One module behind scripts/handover.sh. A handover is BUILT FROM LIVE STATE, not
from memory: open PRs (test->main release PRs + lane/* PRs) on the managed repos,
unacked request / merge-go mail to this Mac's lanes, running + blocked tasks,
plus any free-text notes the agent adds. EVERY ref (owner/repo#N, mail-..., task-...)
is verified live: a merged/closed PR moves to CLOSED with its merge SHA, an acked
mail is dropped. The previous handover is superseded and its still-open refs are
carried forward.

Subcommands (all print to stdout; JSON where noted):
  build      --host H --other O --lane L [--notes FILE]          -> JSON {subject, body, ...}
  write      --handover JSON-FILE --root ROOT                     -> step lines; rc 0 ok, 3 queued (WARN)
  replay     --root ROOT                                          -> replays state/handover_queue/*.json
  reverify   --host H --other O [--no-ack]                        -> HANDOVER block; rc 0 / 1 attention / 3 gateway down
  gateway-check [--repo R]                                        -> GATEWAY_ACCESS=OK|WARN|RED ...; rc 0/1/3

Seams (tests): MYAI_LEASE_STUB=<exe> answers every gateway tool as `<exe> <tool> <args-json>`
(tools/list is asked as tool "__tools_list__"); `gh` is whatever is first on PATH;
HANDOVER_REPOS="owner/a owner/b" replaces the managed-repo scan; HANDOVER_NOW fixes the clock;
MYAI_BRAIN_DIR points the unpushed-brain check at a test repo.
"""
import json
import os
import re
import subprocess
import sys
import time
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from operator_names import doorway_lane  # noqa: E402

PR_RE = re.compile(r"\b([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)#(\d+)\b")
MAIL_RE = re.compile(r"\bmail-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b|\bmail-[0-9a-f]{8}\b")
TASK_RE = re.compile(r"\btask-[0-9a-f]{6,}\b")
OPEN_KINDS = ("request", "merge-go", "decision", "blocker")
LANES = tuple(dict.fromkeys(("personal", "coordinator", "tech", doorway_lane(), "agy", "ai_management")))
REQUIRED_TOOLS = ("mail_send", "handoff_write", "brain_commit", "memory_store", "mail_inbox")
SUBJECT_TAG = "WRAP HANDOVER"


def now_iso():
    return os.environ.get("HANDOVER_NOW") or time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


# ── gateway transport ─────────────────────────────────────────────────────────
class GatewayDown(Exception):
    pass


def _rpc(method, params):
    url = os.environ.get("MAIL_LIVE_URL") or "http://localhost:%s/mcp" % os.environ.get("MCP_PORT", "3100")
    data = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    req = urllib.request.Request(url, data=data, method="POST", headers={
        "content-type": "application/json",
        "accept": "application/json, text/event-stream",
        "x-gateway-local-token": os.environ.get("GATEWAY_LOCAL_TOKEN") or "myai-local-bridge-dev",
    })
    try:
        with urllib.request.urlopen(req, timeout=float(os.environ.get("HANDOVER_GW_TIMEOUT", "15"))) as r:
            raw = r.read().decode("utf-8", "replace")
    except Exception as e:  # unreachable, refused, non-2xx
        raise GatewayDown(str(e))
    if raw.lstrip().startswith("event:") or "\ndata:" in raw:  # SSE framing
        raw = "\n".join(l[5:].strip() for l in raw.splitlines() if l.startswith("data:"))
    try:
        return json.loads(raw)
    except Exception:
        raise GatewayDown("unparseable gateway response")


def call(tool, args):
    """Tool result (the inner JSON) or raise GatewayDown."""
    stub = os.environ.get("MYAI_LEASE_STUB")
    if stub:
        p = subprocess.run([stub, tool, json.dumps(args)], capture_output=True, text=True)
        if p.returncode != 0:
            raise GatewayDown("stub rc=%d" % p.returncode)
        try:
            return json.loads(p.stdout or "null")
        except Exception:
            raise GatewayDown("stub output unparseable")
    d = _rpc("tools/call", {"name": tool, "arguments": args})
    try:
        text = d["result"]["content"][0]["text"]
    except Exception:
        raise GatewayDown("no result for %s" % tool)
    try:
        return json.loads(text)
    except Exception:
        return {"text": text}


def tools_list():
    stub = os.environ.get("MYAI_LEASE_STUB")
    if stub:
        res = call("__tools_list__", {})
        return [t.get("name") for t in (res or {}).get("tools") or []]
    d = _rpc("tools/list", {})
    try:
        return [t.get("name") for t in d["result"]["tools"]]
    except Exception:
        raise GatewayDown("tools/list answered without tools")


# ── gh (GraphQL in one or two round trips) ────────────────────────────────────
def gh_graphql(query):
    try:
        p = subprocess.run(["gh", "api", "graphql", "-f", "query=" + query],
                           capture_output=True, text=True, timeout=60)
    except Exception:
        return None
    if p.returncode != 0 and not p.stdout:
        return None
    try:
        return (json.loads(p.stdout) or {}).get("data") or {}
    except Exception:
        return None


def _split(full):
    owner, name = full.split("/", 1)
    return owner, name


def managed_repos(root):
    env = os.environ.get("HANDOVER_REPOS")
    if env is not None:
        return [r for r in env.split() if "/" in r]
    out, seen = [], set()
    path = os.path.join(root, "config", "managed_repos.txt")
    try:
        lines = open(path).read().splitlines()
    except Exception:
        lines = []
    # The AI repo itself is not on its own managed_repos.txt, yet its lane PRs and its
    # test-ahead-of-main need the operator's go too, so it always comes first.
    dirs = [root]
    for ln in lines:
        ln = ln.split("#", 1)[0].strip()
        if ln:
            dirs.append(os.path.expanduser(ln.split()[0]))
    for d in dirs:
        if not os.path.exists(os.path.join(d, ".git")):  # a worktree's .git is a file
            continue
        try:
            url = subprocess.run(["git", "-C", d, "remote", "get-url", "origin"],
                                 capture_output=True, text=True, timeout=5).stdout.strip()
        except Exception:
            continue
        m = re.search(r"github\.com[:/]([^/]+)/([^/]+?)(?:\.git)?$", url)
        if m:
            full = "%s/%s" % (m.group(1), m.group(2))
            if full.lower() not in seen:
                seen.add(full.lower())
                out.append(full)
                REPO_DIRS[full.lower()] = d
    return out


REPO_DIRS = {}  # "owner/repo" (lower) -> local checkout dir, filled by managed_repos()


def quiet_repo(full, root):
    """True when a repo asked the handover to stay quiet about promotions: its config/autoship.off,
    or its name on config/schedule_ignore.txt (the consent list). The AI repo itself always lists.
    HANDOVER_QUIET (space-separated names) adds entries — tests use it."""
    name = full.split("/", 1)[1].lower()
    d = REPO_DIRS.get(full.lower())
    if d and os.path.realpath(d) == os.path.realpath(root):
        return False
    names = {name}
    if d:
        names.add(os.path.basename(os.path.normpath(d)).lower())
        if os.path.exists(os.path.join(d, "config", "autoship.off")):
            return True
    quiet = set(x.lower() for x in os.environ.get("HANDOVER_QUIET", "").split())
    try:
        for ln in open(os.path.join(root, "config", "schedule_ignore.txt")).read().splitlines():
            ln = ln.split("#", 1)[0].strip()
            if ln:
                quiet.add(ln.lower())
    except Exception:
        pass
    return bool(names & quiet)


MERGE_PR_RE = re.compile(r"^Merge pull request #(\d+) from \S+?/(\S+)")
SQUASH_PR_RE = re.compile(r"\(#(\d+)\)\s*$")
SYNC_BRANCH_RE = re.compile(r"^Merge (?:remote-tracking )?branch '(?:origin/)?(?:main|test)'")


def test_ahead(repos):
    """[{repo, ahead, real, prs}] for repos whose test branch is ahead of main (one GraphQL batch per 40).
    prs = lane PR numbers read from the merge commits (main->test syncs skipped). real = commits ahead
    with sync merges excluded, or None when aheadBy > 100 (only the last 100 are fetched). None if gh is down."""
    found = []
    for i in range(0, len(repos), 40):
        chunk = repos[i:i + 40]
        parts = []
        for j, full in enumerate(chunk):
            o, n = _split(full)
            parts.append('t%d: repository(owner:%s, name:%s){ nameWithOwner ref(qualifiedName:"refs/heads/main"){ compare(headRef:"test"){ aheadBy commits(last:100){ nodes { messageHeadline } } } } }'
                         % (j, json.dumps(o), json.dumps(n)))
        data = gh_graphql("query { %s }" % " ".join(parts))
        if data is None:
            return None
        for j, full in enumerate(chunk):
            r = data.get("t%d" % j) or {}
            cmp_ = (r.get("ref") or {}).get("compare") or {}
            ahead = cmp_.get("aheadBy") or 0
            if ahead <= 0:
                continue
            nums, syncs = [], 0
            nodes = (cmp_.get("commits") or {}).get("nodes") or []
            for c in nodes:
                h = c.get("messageHeadline") or ""
                if SYNC_BRANCH_RE.match(h):
                    syncs += 1
                    continue
                m = MERGE_PR_RE.match(h)
                if m:
                    if m.group(2) in ("main", "test"):
                        syncs += 1
                        continue
                    num = m.group(1)
                else:
                    m = SQUASH_PR_RE.search(h)
                    if not m:
                        continue
                    num = m.group(1)
                if num not in nums:
                    nums.append(num)
            real = (ahead - syncs) if ahead <= len(nodes) else None
            found.append({"repo": r.get("nameWithOwner") or full, "ahead": ahead, "real": real, "prs": nums})
    return found


def open_prs(repos):
    """[{ref, repo, number, title, url, head, base}] for open test->main and lane/* PRs."""
    found = []
    for i in range(0, len(repos), 40):
        chunk = repos[i:i + 40]
        parts = []
        for j, full in enumerate(chunk):
            o, n = _split(full)
            parts.append('r%d: repository(owner:%s, name:%s){ nameWithOwner pullRequests(states:OPEN, first:40){ nodes { number title url headRefName baseRefName } } }'
                         % (j, json.dumps(o), json.dumps(n)))
        data = gh_graphql("query { %s }" % " ".join(parts))
        if data is None:
            return None
        for j, full in enumerate(chunk):
            r = data.get("r%d" % j) or {}
            for pr in ((r.get("pullRequests") or {}).get("nodes") or []):
                head, base = pr.get("headRefName") or "", pr.get("baseRefName") or ""
                if (head == "test" and base == "main") or head.startswith("lane/"):
                    found.append({"ref": "%s#%s" % (r.get("nameWithOwner") or full, pr["number"]),
                                  "title": " ".join((pr.get("title") or "").split()),
                                  "head": head, "base": base, "url": pr.get("url")})
    return found


def verify_prs(refs):
    """{ref_lower: {state, sha, title}}; state OPEN|MERGED|CLOSED|UNKNOWN."""
    out = {}
    refs = sorted(set(refs), key=str.lower)
    for i in range(0, len(refs), 40):
        chunk = refs[i:i + 40]
        parts = []
        for j, ref in enumerate(chunk):
            m = PR_RE.match(ref)
            o, n = _split(m.group(1))
            parts.append('p%d: repository(owner:%s, name:%s){ pullRequest(number:%s){ state title mergeCommit { oid } headRefName baseRefName } }'
                         % (j, json.dumps(o), json.dumps(n), m.group(2)))
        data = gh_graphql("query { %s }" % " ".join(parts))
        for j, ref in enumerate(chunk):
            pr = ((data or {}).get("p%d" % j) or {}).get("pullRequest")
            if not pr:
                out[ref.lower()] = {"state": "UNKNOWN", "sha": "", "title": ""}
            else:
                out[ref.lower()] = {"state": pr.get("state") or "UNKNOWN",
                                    "sha": ((pr.get("mergeCommit") or {}).get("oid") or "")[:8],
                                    "title": " ".join((pr.get("title") or "").split()),
                                    "head": pr.get("headRefName") or "", "base": pr.get("baseRefName") or ""}
    return out


# ── mail + tasks ─────────────────────────────────────────────────────────────
def lane_addrs(host_lc):
    return ["%s/%s" % (host_lc, l) for l in LANES]


def inbox(addrs, include_acked=True, limit=200):
    res = call("mail_inbox", {"to": addrs, "includeAcked": include_acked, "limit": limit})
    return (res or {}).get("messages") or []


def mid(m):
    return m.get("messageId") or m.get("id") or ""


def tasks_by_status(statuses, limit=100):
    out = []
    for st in statuses:
        res = call("tasks_list", {"status": st, "limit": limit})
        for t in (res or {}).get("tasks") or []:
            t = dict(t)
            t.setdefault("status", st)
            out.append(t)
    return out


def tid(t):
    v = t.get("taskId") or t.get("id") or t.get("_id") or ""
    v = str(v)
    return v if v.startswith("task-") else ("task-" + v[:8] if v else "")


# ── ref verification (shared by build + reverify) ────────────────────────────
class Verifier:
    def __init__(self, mail_addrs):
        self.mail_addrs = mail_addrs
        self._mail = None
        self._tasks = None
        self.gw_ok = True

    def mail_index(self):
        if self._mail is None:
            self._mail = {}
            try:
                for m in inbox(self.mail_addrs):
                    self._mail[mid(m)] = m
                    self._mail[mid(m)[:13]] = m  # short form mail-xxxxxxxx
            except GatewayDown:
                self.gw_ok = False
        return self._mail

    def task_index(self):
        if self._tasks is None:
            self._tasks = {}
            try:
                for t in tasks_by_status(("working", "review", "pending", "blocked", "paused", "done", "dead_letter"), 200):
                    k = tid(t)
                    if k:
                        self._tasks[k[:13]] = t
            except GatewayDown:
                self.gw_ok = False
        return self._tasks

    def verify(self, text):
        """Classify every ref in `text`: {ref: (verdict, detail)}; verdict open|closed|dropped|unverifiable."""
        res = {}
        prs = ["%s#%s" % m for m in PR_RE.findall(text)]
        if prs:
            pv = verify_prs(prs)
            for ref in prs:
                v = pv.get(ref.lower(), {"state": "UNKNOWN"})
                if v["state"] == "OPEN":
                    res[ref] = ("open", "OPEN")
                elif v["state"] == "MERGED":
                    res[ref] = ("closed", "MERGED %s" % v.get("sha", ""))
                elif v["state"] == "CLOSED":
                    res[ref] = ("closed", "CLOSED unmerged")
                else:
                    res[ref] = ("unverifiable", "gh could not read it")
        for ref in MAIL_RE.findall(text):
            m = self.mail_index().get(ref) or self.mail_index().get(ref[:13])
            if m is None:
                res[ref] = ("unverifiable", "not in this Mac's mailboxes" if self.gw_ok else "gateway down")
            elif m.get("acked"):
                res[ref] = ("dropped", "acked")
            else:
                res[ref] = ("open", "unacked")
        for ref in TASK_RE.findall(text):
            t = self.task_index().get(ref[:13])
            if t is None:
                res[ref] = ("unverifiable", "not in the task store" if self.gw_ok else "gateway down")
            elif t.get("status") in ("done", "dead_letter"):
                res[ref] = ("closed", t.get("status"))
            else:
                res[ref] = ("open", t.get("status") or "?")
        return res


def refs_in(line):
    return ["%s#%s" % r for r in PR_RE.findall(line)] + MAIL_RE.findall(line) + TASK_RE.findall(line)


def open_ref_lines(body):
    """Ref-carrying list lines from the OPERATOR GO + OPEN sections only (CLOSED is history)."""
    out, sec = [], ""
    for l in (body or "").splitlines():
        if l.startswith("## "):
            sec = l[3:].strip().upper()
            continue
        if sec in ("OPERATOR GO", "OPEN") and l.startswith("- ") and refs_in(l):
            out.append(l)
    return out


def classify_line(line, verdicts):
    """One free-text line -> (bucket, line). Every ref closed/dropped -> closed/dropped; any open -> open."""
    refs = refs_in(line)
    if not refs:
        return "open", line + "  _(free text, no ref to verify)_"
    vs = [verdicts.get(r, ("unverifiable", "?")) for r in refs]
    if any(v[0] == "open" for v in vs):
        return "open", line
    if all(v[0] == "dropped" for v in vs):
        return "dropped", line
    if all(v[0] in ("closed", "dropped") for v in vs):
        det = ", ".join("%s %s" % (r, verdicts[r][1]) for r in refs if verdicts.get(r, ("",))[0] == "closed")
        return "closed", "%s — %s" % (line, det)
    return "unverifiable", "%s — %s" % (line, "; ".join("%s: %s" % (r, verdicts.get(r, ("", "?"))[1]) for r in refs))


# ── build ────────────────────────────────────────────────────────────────────
def find_handovers(msgs, from_host_lc):
    hs = [m for m in msgs if SUBJECT_TAG in (m.get("subject") or "")
          and (m.get("from") or "").lower().startswith(from_host_lc + "/")]
    hs.sort(key=lambda m: m.get("createdAt") or "", reverse=True)
    return hs


def build(a):
    host_lc, other_lc = a.host.lower(), a.other.lower()
    root = a.root
    notes = ""
    if a.notes and os.path.exists(a.notes):
        notes = open(a.notes).read().strip()
    if notes.lower() in ("none", "-", "nothing"):
        notes = ""
    v = Verifier(lane_addrs(host_lc) + lane_addrs(other_lc))
    warns = []

    go, open_items, closed, unverifiable, drift = [], [], [], [], []
    seen = set()

    def add(bucket, key, line):
        if key and key.lower() in seen:
            return
        if key:
            seen.add(key.lower())
        bucket.append(line)

    # 1. open PRs on the managed repos
    repos = managed_repos(root)
    prs = open_prs(repos)
    gh_ok = prs is not None
    if not gh_ok:
        warns.append("gh unavailable — open PRs not collected")
        prs = []
    promo = set()
    for p in prs:
        if p["head"] == "test" and p["base"] == "main":
            promo.add(p["ref"].split("#", 1)[0].lower())
            add(go, p["ref"], "- %s release test→main \"%s\" — needs the operator's go" % (p["ref"], p["title"][:90]))
        else:
            add(open_items, p["ref"], "- %s %s → %s \"%s\"" % (p["ref"], p["head"], p["base"], p["title"][:90]))

    # 1b. test ahead of main with NO promotion PR — merged lane work waiting on the operator's go
    #     (the gap v1 missed: nothing is open, so nothing else would list it). No owner/repo#N here on
    #     purpose: the lane PRs are MERGED, and a ref would make the verifier file the line as closed.
    if gh_ok:
        ahead = test_ahead([r for r in repos if r.lower() not in promo and not quiet_repo(r, root)])
        if ahead is None:
            warns.append("gh unavailable — test-ahead-of-main not collected")
            ahead = []
        for t in ahead:
            n = ("%d commits ahead" % t["real"]) if t.get("real") is not None else (
                "%d commits incl. syncs" % t["ahead"])
            if t["prs"]:
                add(go, t["repo"] + "@test", "- %s: lane PRs %s merged to test, no promotion PR (%s) — needs the operator's go"
                    % (t["repo"], ",".join("#" + x for x in t["prs"]), n))
            elif not t.get("real") == 0:
                # no lane work: test drift (old direct commits) — FYI only, never an operator go
                drift.append("%s:%d" % (t["repo"], t["real"] if t.get("real") is not None else t["ahead"]))

    # 2. unacked request / merge-go mail to this Mac's lanes
    try:
        for m in inbox(lane_addrs(host_lc), include_acked=False):
            if (m.get("kind") or "") not in OPEN_KINDS or SUBJECT_TAG in (m.get("subject") or ""):
                continue
            subj = " ".join((m.get("subject") or "").split())[:100]
            line = "- %s %s → %s (%s): %s" % (mid(m), m.get("from"), m.get("to"), m.get("kind"), subj)
            if m.get("kind") == "merge-go" or "[OPERATOR]" in subj:
                add(go, mid(m), line)
            else:
                add(open_items, mid(m), line)
    except GatewayDown:
        v.gw_ok = False
        warns.append("gateway down — mail not collected")

    # 3. running + blocked tasks
    try:
        for t in tasks_by_status(("working", "blocked"), 50):
            k = tid(t)
            add(open_items, k, "- %s %s [%s] %s" % (k, t.get("repo") or "?", t.get("status"),
                                                    " ".join((t.get("title") or "").split())[:90]))
    except GatewayDown:
        v.gw_ok = False
        warns.append("gateway down — tasks not collected")

    # 4. the previous handover from this Mac: supersede it, carry its open refs
    prev_id, prev_open_lines = "", []
    try:
        prev = find_handovers(inbox(["%s/coordinator" % other_lc, "%s/personal" % other_lc]), host_lc)
        if prev:
            prev_id = mid(prev[0])
            prev_open_lines = open_ref_lines(prev[0].get("body"))
    except GatewayDown:
        v.gw_ok = False

    # 5. verify free text + the carried lines in one pass
    note_lines = [l if l.startswith("- ") else "- " + l for l in notes.splitlines() if l.strip()]
    verdicts = v.verify("\n".join(note_lines + prev_open_lines))
    for line in note_lines:
        bucket, text = classify_line(line, verdicts)
        refs = refs_in(line)
        key = refs[0] if refs else None
        if bucket == "open":
            add(open_items, key, text)
        elif bucket == "closed":
            add(closed, key, text)
        elif bucket == "unverifiable":
            add(unverifiable, key, text)
    for line in prev_open_lines:
        bucket, text = classify_line(line, verdicts)
        refs = refs_in(line)
        key = refs[0] if refs else None
        if key and key.lower() in seen:
            continue
        if bucket == "closed":
            add(closed, key, text)
        elif bucket == "open":
            add(open_items, key, "%s  _(carried from %s)_" % (text, prev_id[:13]))
        elif bucket == "unverifiable":
            add(unverifiable, key, text)

    ts = now_iso()
    role = a.role or ""
    subject = "%s from %s%s%s — open items are yours now" % (
        SUBJECT_TAG, a.host, " (%s)" % role if role else "", " · %s" % a.lane if a.lane else "")
    body = ["%s v2 · %s%s · %s" % (SUBJECT_TAG, a.host, " (%s)" % role if role else "", a.lane or "default"),
            "verified_at %s" % ts,
            "supersedes %s" % (prev_id or "none"), ""]
    for title, items in (("OPERATOR GO", go), ("OPEN", open_items),
                         ("CLOSED SINCE LAST HANDOVER", closed), ("UNVERIFIABLE", unverifiable)):
        if title == "UNVERIFIABLE" and not items:
            continue
        body.append("## %s" % title)
        body.extend(items or ["- none"])
        body.append("")
    if drift:
        body.append("## TEST DRIFT (no lane work; FYI)")
        body.append("- " + ", ".join(drift))
        body.append("")
    if warns:
        body.append("## WARN")
        body.extend("- " + w for w in warns)
        body.append("")
    date = ts[:10]
    out = {"subject": subject, "body": "\n".join(body).rstrip() + "\n", "verified_at": ts,
           "supersedes": prev_id, "host": a.host, "other": a.other, "lane": a.lane,
           "to": "%s/coordinator" % other_lc, "from": "%s/%s" % (host_lc, (a.lane or "default").lower()),
           "slug": "handover-%s-%s" % (host_lc, date), "counts": {
               "go": len(go), "open": len(open_items), "closed": len(closed), "unverifiable": len(unverifiable), "drift": len(drift)},
           "warns": warns}
    print(json.dumps(out))
    return 0


# ── write (+ queue on gateway-down) ──────────────────────────────────────────
def _steps(h, repo):
    content = "%s\n\n%s" % (h["subject"], h["body"])
    return [
        ("mail_send", {"to": h["to"], "from": h["from"], "kind": "request", "subject": h["subject"], "body": h["body"]}),
        ("handoff_write", {"repo": repo, "content": content, "summary": h["subject"][:160],
                           "author": h["from"], "machine": h["host"]}),
        ("brain_commit", {"kind": "handoff", "repo": repo, "slug": h["slug"], "topic": "handover", "content": content}),
        ("memory_store", {"content": content, "repo": repo, "source": "handoff", "tags": ["handover", h["host"].lower()]}),
    ]


def queue_dir(root):
    return os.path.join(root, "state", "handover_queue")


def _run_steps(steps, h):
    """Run steps in order; returns (done_names, pending_steps, mail_id)."""
    done, mail_id = [], ""
    for i, (tool, args) in enumerate(steps):
        try:
            res = call(tool, args) or {}
        except GatewayDown:
            return done, steps[i:], mail_id
        if isinstance(res, dict) and res.get("error"):
            print("  🟧 %s refused: %s" % (tool, str(res.get("error"))[:160]))
            done.append(tool + "(refused)")
            continue
        if tool == "mail_send":
            mail_id = ((res.get("message") or {}).get("messageId") or res.get("messageId") or "")
        print("  🟩 %s%s" % (tool, " " + mail_id if mail_id and tool == "mail_send" else ""))
        done.append(tool)
    return done, [], mail_id


def search_hits(res):
    """memory_search hits from either response shape: a bare list, or a dict
    holding results/matches/chunks. Anything else → no hits."""
    if isinstance(res, list):
        return res
    if isinstance(res, dict):
        hits = res.get("results") or res.get("matches") or res.get("chunks") or []
        return hits if isinstance(hits, list) else []
    return []


def rag_confirm(h, repo):
    """memory_reindex (repo-scoped) then memory_search must return the atom.
    Advisory only: it never raises, so a surprise here can't hide a handover
    whose writes already succeeded."""
    try:
        call("memory_reindex", {"scope": "master"})
        res = call("memory_search", {"query": "handover %s" % h["host"], "tags": ["handover"], "limit": 10})
    except GatewayDown:
        return "WARN", "gateway down during reindex/search"
    except Exception as e:  # noqa: BLE001 — advisory check must not flip the send result
        return "WARN", "RAG check failed (%s: %s)" % (type(e).__name__, str(e)[:120])
    try:
        blob = json.dumps(search_hits(res))
    except (TypeError, ValueError) as e:
        return "WARN", "RAG check could not read memory_search (%s)" % type(e).__name__
    if h["verified_at"] in blob or h["slug"] in blob:
        return "OK", "memory_search returns the atom"
    return "WARN", "memory_search did not return %s yet (index lag?)" % h["slug"]


def write(a):
    h = json.load(open(a.handover))
    repo = a.repo
    steps = _steps(h, repo)
    done, pending, mail_id = _run_steps(steps, h)
    if pending:
        os.makedirs(queue_dir(a.root), exist_ok=True)
        path = os.path.join(queue_dir(a.root), "%s.json" % time.strftime("%Y%m%dT%H%M%SZ", time.gmtime()))
        json.dump({"handover": h, "repo": repo, "pending": [[t, x] for t, x in pending], "queuedAt": now_iso()},
                  open(path, "w"), indent=1)
        print("  🟧 gateway down — %d step(s) queued: %s" % (len(pending), os.path.relpath(path, a.root)))
        print("HANDOVER_WRITE=QUEUED %s%s" % (mail_id + " " if mail_id else "", os.path.relpath(path, a.root)))
        return 3
    st, det = rag_confirm(h, repo)
    print("  %s RAG: %s" % ("🟩" if st == "OK" else "🟧", det))
    print("HANDOVER_WRITE=%s %s" % ("OK" if st == "OK" else "WARN", mail_id))
    return 0 if st == "OK" else 1


def replay(a):
    d = queue_dir(a.root)
    files = sorted(f for f in os.listdir(d) if f.endswith(".json")) if os.path.isdir(d) else []
    if not files:
        print("HANDOVER_REPLAY=NONE")
        return 0
    left = 0
    for f in files:
        p = os.path.join(d, f)
        q = json.load(open(p))
        print("replay %s (%d step(s))" % (f, len(q["pending"])))
        done, pending, _ = _run_steps([(t, x) for t, x in q["pending"]], q["handover"])
        if pending:
            q["pending"] = [[t, x] for t, x in pending]
            json.dump(q, open(p, "w"), indent=1)
            left += 1
        else:
            os.remove(p)
            if "brain_commit" in done or "memory_store" in done:
                st, det = rag_confirm(q["handover"], q.get("repo") or "ai_management")
                print("  %s RAG: %s" % ("🟩" if st == "OK" else "🟧", det))
    print("HANDOVER_REPLAY=%s %d/%d replayed" % ("OK" if not left else "WARN", len(files) - left, len(files)))
    return 0 if not left else 3


# ── reverify (boot) ──────────────────────────────────────────────────────────
def reverify(a):
    host_lc, other_lc = a.host.lower(), a.other.lower()
    ts = now_iso()
    lines = ["## HANDOVER (re-verified %s)" % ts, ""]
    try:
        msgs = inbox(["%s/coordinator" % host_lc, "%s/personal" % host_lc])
    except GatewayDown:
        msgs = None
    source = "mail"
    chain = []
    if msgs is not None:
        hs = find_handovers(msgs, other_lc)
        by_id = {mid(m): m for m in hs}
        if hs:
            cur = hs[0]
            while cur is not None and len(chain) < 10:
                chain.append(cur)
                sm = re.search(r"^supersedes (mail-\S+)", cur.get("body") or "", re.M)
                cur = by_id.get(sm.group(1)) if sm else None
    if not chain:
        # fallback: the brain/RAG atom
        try:
            res = call("memory_search", {"query": "handover %s" % other_lc, "tags": ["handover"], "limit": 5})
            hits = [h for h in search_hits(res) if isinstance(h, dict)
                    and SUBJECT_TAG in json.dumps(h) and other_lc in json.dumps(h).lower()]
            if hits:
                body = hits[0].get("content") or hits[0].get("text") or ""
                chain = [{"messageId": "(brain atom)", "body": body, "acked": True, "createdAt": ""}]
                source = "brain atom"
        except GatewayDown:
            pass
    if msgs is None and not chain:
        lines += ["- 🟥 gateway down — handover not fetched", ""]
        print("\n".join(lines))
        print("HANDOVER_SUMMARY=gateway down — not re-verified")
        return 3
    if not chain:
        lines += ["- no WRAP HANDOVER from %s yet" % a.other, ""]
        print("\n".join(lines))
        print("HANDOVER_SUMMARY=none from %s" % a.other)
        return 0
    newest = chain[0]
    body = newest.get("body") or ""
    vat = re.search(r"^verified_at (\S+)", body, re.M)
    lines.append("- from %s · %s (wrap verified_at %s, via %s) · chain %d" % (
        a.other, mid(newest), vat.group(1) if vat else "?", source, len(chain)))
    ref_lines = []
    for m in chain:
        ref_lines.extend(open_ref_lines(m.get("body")))
    # dedupe by first ref, newest wins
    uniq, seen = [], set()
    for l in ref_lines:
        k = refs_in(l)[0].lower()
        if k in seen:
            continue
        seen.add(k)
        uniq.append(l)
    v = Verifier(lane_addrs(host_lc) + lane_addrs(other_lc))
    verdicts = v.verify("\n".join(uniq))
    still, closed, unver = [], [], []
    for l in uniq:
        b, t = classify_line(l, verdicts)
        if b == "open":
            still.append(t)
        elif b in ("closed", "dropped"):
            closed.append(t if b == "closed" else t + " — acked")
        else:
            unver.append(t)
    for title, items in (("Still open", still), ("Closed since wrap", closed), ("Unverifiable", unver)):
        lines.append("")
        lines.append("**%s (%d)**" % (title, len(items)))
        lines.extend(items or ["- none"])
    acked = 0
    if not a.no_ack:
        for m in chain:
            if not m.get("acked") and mid(m).startswith("mail-"):
                try:
                    call("mail_ack", {"id": mid(m), "ackedBy": "%s/boot" % host_lc})
                    acked += 1
                except GatewayDown:
                    pass
    lines.append("")
    lines.append("_acked %d handover mail(s)_" % acked)
    print("\n".join(lines))
    print("HANDOVER_SUMMARY=%d still open · %d closed since wrap · %d unverifiable (from %s, %s)" % (
        len(still), len(closed), len(unver), a.other, mid(newest)[:13]))
    return 1 if unver else 0


# ── gateway access check ─────────────────────────────────────────────────────
def gateway_check(a):
    try:
        names = set(tools_list())
    except GatewayDown as e:
        print("GATEWAY_ACCESS=RED gateway unreachable (%s)" % str(e)[:120])
        return 3
    missing = [t for t in REQUIRED_TOOLS if t not in names]
    if missing:
        print("GATEWAY_ACCESS=RED tools/list is missing: %s" % ", ".join(missing))
        return 3
    try:
        res = call("handoff_read", {"repo": a.repo})
        if not isinstance(res, dict) or res.get("error") or not any(k in res for k in ("handoffs", "content", "handoff", "latest", "history", "total")):
            raise GatewayDown("unexpected handoff_read answer")
    except GatewayDown as e:
        print("GATEWAY_ACCESS=RED handoff_read round trip failed (%s)" % str(e)[:120])
        return 3
    bdir = os.environ.get("MYAI_BRAIN_DIR") or os.path.expanduser("~/.myai/brain")
    ahead = 0
    if os.path.isdir(os.path.join(bdir, ".git")):
        try:
            ahead = int(subprocess.run(["git", "-C", bdir, "rev-list", "--count", "origin/main..HEAD"],
                                       capture_output=True, text=True, timeout=10).stdout.strip() or 0)
        except Exception:
            ahead = 0
    if ahead > 0:
        print("GATEWAY_ACCESS=WARN %d tools ok, handoff_read ok — brain has %d committed-but-unpushed commit(s); fix: scripts/boot_sync.sh --no-gateway" % (len(REQUIRED_TOOLS), ahead))
        return 1
    print("GATEWAY_ACCESS=OK mail_send, handoff_write, brain_commit, memory_store, mail_inbox exposed; handoff_read round trip ok")
    return 0


def main(argv):
    import argparse
    ap = argparse.ArgumentParser(prog="handover.py")
    sub = ap.add_subparsers(dest="cmd")
    b = sub.add_parser("build")
    for s in (b,):
        s.add_argument("--host", required=True)
        s.add_argument("--other", required=True)
        s.add_argument("--lane", default="")
        s.add_argument("--role", default="")
        s.add_argument("--notes", default="")
        s.add_argument("--root", default=".")
    w = sub.add_parser("write")
    w.add_argument("--handover", required=True)
    w.add_argument("--root", default=".")
    w.add_argument("--repo", default="ai_management")
    r = sub.add_parser("replay")
    r.add_argument("--root", default=".")
    rv = sub.add_parser("reverify")
    rv.add_argument("--host", required=True)
    rv.add_argument("--other", required=True)
    rv.add_argument("--no-ack", action="store_true")
    g = sub.add_parser("gateway-check")
    g.add_argument("--repo", default="ai_management")
    a = ap.parse_args(argv)
    fn = {"build": build, "write": write, "replay": replay, "reverify": reverify, "gateway-check": gateway_check}.get(a.cmd)
    if not fn:
        ap.print_help()
        return 2
    return fn(a)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
