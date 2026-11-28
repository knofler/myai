#!/usr/bin/env python3
# org-statusline.sh — Claude Code statusline showing the ACTIVE org profile in colour.
#
# Multi-Org-Auth: each org runs in its own CLAUDE_CONFIG_DIR (~/.claude, or
# ~/.claude-<name> per named profile). Claude Code does NOT
# pass the config dir / account to the statusline, but it DOES pass
# `transcript_path`, which always lives UNDER the active config dir — so we
# resolve the profile from that (env-independent, reliable).
#
# Output (ONE line that fits — operator 2026-10-28: Claude Code draws its own
# "⏵⏵ bypass permissions" line underneath, so ours must stay one line):
#   "📁 app ⎇ test 🧠 myAI 660180e4 81 ↳ worker ● claude-dev› Acme Inc … · Opus 5.5 · ▕█░░░░▏12%"
#   " ⚑ MASTER  📁 app ⎇ test 🧠 myAI 660180e4 81 ● claude-lead› …"   (solid magenta badge)
#   Priority order, left to right: ⚑ MASTER (only the session holding
#   swarm-coordinator:<host>), repo ⎇ branch, the myAI badge, "↳ worker",
#   profile, account (≤12 chars), model (short), context. A narrow pane clips
#   from the RIGHT, so what matters is leftmost.
#   Measured against the terminal width ($COLUMNS, else /dev/tty): when the
#   line won't fit, the lowest-priority pieces go first (bar, account, model,
#   profile); only under 60 columns does it wrap to a second line.
#
# myAI badge is LIVENESS, not just the session-start file: a cached
# (60s) probe of the gateway's /health decides on/down, the local brain repo's
# HEAD gives the sha, and ~/.myai/statusline-badge.json (written at session
# start by hooks/session/23-brain-status.sh) adds the health score:
#   gateway up + brain sha known  → "🧠 myAI <sha8> <score>"
#   gateway up + no brain sha     → "🧠 myAI on · brain stale"
#   gateway down                  → "🧠 myAI down"
# agy_statusline.py loads this file as a module and reuses myai_badge().
#   Colour is by ROLE, never by name (v1 G6 P4): the swarm master's profile
#   (~/.myai/swarm/master.<host> lane=) -> bold orange; bare default -> bold
#   yellow; every other profile takes cyan, gold, violet, green … in the
#   master config's order= (then by name), so the colours stay stable.
#
# Registered as `statusLine` in each profile's settings.json by setup_org_dirs.sh.
# (Named .sh for repo convention; interpreter is python3 via the shebang.)
import sys, os, json

# ── Context-window usage bar (W5.1) ──────────────────────────────────────────
# Headroom (the third-party proxy) computes this by intercepting model traffic
# — rejected (plan/BRAIN_V2_CAPTURE_AND_OFFLOAD.md §3: new trust boundary while
# GHSA-ffgf-pmmg-cjj5 is open). We get the same number for free by reading the
# session transcript JSONL that Claude Code already writes locally — no proxy,
# no MITM. This is a LOCAL ESTIMATE (sum of the last assistant turn's real
# usage: input + cache_creation + cache_read + output tokens against the
# model's context window), not a value Claude Code hands the statusline.
#
# Claude 5-family models (Sonnet 5 / Opus 5 / Fable 5) run the 1M-token
# context beta; everything else defaults to the standard 200k window.
# Override with MYAI_CONTEXT_WINDOW_TOKENS if a model's window differs.
_CTX_TAIL_BYTES = 400_000  # last-turn usage lives near EOF; avoids reading huge transcripts

def _last_assistant_usage(transcript_path):
    try:
        size = os.path.getsize(transcript_path)
    except OSError:
        return None
    try:
        with open(transcript_path, "rb") as f:
            f.seek(max(0, size - _CTX_TAIL_BYTES))
            data = f.read()
    except OSError:
        return None
    for raw in reversed(data.split(b"\n")):
        if b'"type":"assistant"' not in raw:
            continue
        try:
            obj = json.loads(raw)
        except Exception:
            continue
        if obj.get("type") != "assistant":
            continue
        usage = ((obj.get("message") or {}).get("usage")) or {}
        if usage:
            return usage
    return None

def _model_context_window(model):
    override = os.environ.get("MYAI_CONTEXT_WINDOW_TOKENS", "")
    if override.isdigit():
        return int(override)
    combined = ((model or {}).get("id", "") + " " + (model or {}).get("display_name", "")).lower()
    for tag in ("sonnet-5", "opus-5", "fable-5", "sonnet 5", "opus 5", "fable 5"):
        if tag in combined:
            return 1_000_000
    return 200_000

def _context_usage(data):
    """Return (used_tokens, max_tokens, pct) from the local transcript, or None."""
    tp = data.get("transcript_path") or ""
    if not tp or not os.path.isfile(tp):
        return None
    usage = _last_assistant_usage(tp)
    if not usage:
        return None
    used = (
        (usage.get("input_tokens") or 0)
        + (usage.get("cache_creation_input_tokens") or 0)
        + (usage.get("cache_read_input_tokens") or 0)
        + (usage.get("output_tokens") or 0)
    )
    max_tokens = _model_context_window(data.get("model"))
    if max_tokens <= 0:
        return None
    pct = max(0.0, min(100.0, used / max_tokens * 100))
    return used, max_tokens, pct

def _pct_color(p):
    if   p >= 95: return "\033[1;38;5;196m"   # red    — critical
    elif p >= 80: return "\033[1;38;5;208m"   # orange — high
    elif p >= 50: return "\033[1;38;5;220m"   # yellow — mid
    else:         return "\033[1;38;5;51m"    # cyan   — low

def _bar(p, width=10):
    filled = max(0, min(width, int(round(p / 100 * width))))
    return "█" * filled + "░" * (width - filled)

def persist_rate_limits(data, key):
    """Multi-Mac phase 2: Claude Code's statusLine payload carries the REAL quota
    (rate_limits.five_hour / seven_day: used_percentage + resets_at). Save it per
    account so scripts/usage_push.sh can ship it to the shared ledger — the
    ground truth the runner/balancer otherwise could only estimate. Atomic,
    silent, never raises (a statusline must never break)."""
    rl = data.get("rate_limits")
    if not isinstance(rl, dict) or key == "default" or not _NAME.match(key):
        return
    try:
        import time, socket
        # MYAI_HOME is the STATE dir; a framework checkout there (old portable
        # meaning) wrote usage-live/ into the AI repo root (2026-10-18).
        h = os.environ.get("MYAI_HOME") or ""
        if h and os.path.isfile(os.path.join(h, "scripts", "lib", "brain.sh")) \
                and os.path.isdir(os.path.join(h, "runtime")):
            h = ""
        d = os.path.join(h or os.path.expanduser("~/.myai"), "usage-live")
        os.makedirs(d, exist_ok=True)
        rec = {"account": key, "host": socket.gethostname().split(".")[0].lower(),
               "at": int(time.time()), "five_hour": rl.get("five_hour"), "seven_day": rl.get("seven_day")}
        tmp = os.path.join(d, ".%s.%d.tmp" % (key, os.getpid()))
        with open(tmp, "w") as fh:
            json.dump(rec, fh)
        os.replace(tmp, os.path.join(d, key + ".json"))
    except Exception:
        pass


import re
_NAME = re.compile(r"^[a-z0-9_-]+$")
_PROFILE_IN_PATH = re.compile(r"/\.claude-([a-z0-9_-]+)/")
# 256-colour codes (not basic ANSI) so the dark-daltonized palette can't remap
# two profiles into looking alike. Orange↔cyan is colour-blind-safe.
MASTER_COLOR, DEFAULT_COLOR = "1;38;5;208", "1;38;5;220"   # bold orange / yellow
WORKER_COLORS = ("1;38;5;45", "1;38;5;214", "1;38;5;141", "1;38;5;118")  # cyan, gold-orange, violet, green


def _master_config():
    """(master lane, order list) from ~/.myai/swarm/master.<host>, or ("", [])."""
    import socket
    d = os.environ.get("SWARM_DIR") or os.path.expanduser("~/.myai/swarm")
    host = socket.gethostname().split(".")[0].lower()
    lane, order = "", []
    try:
        with open(os.path.join(d, "master." + host)) as fh:
            for line in fh:
                k, _, v = line.strip().partition("=")
                if k == "lane":
                    lane = v
                elif k == "order":
                    order = v.split()
    except Exception:
        pass
    return lane, order


def profile_color(key, home):
    """The statusline colour for profile <key>, by role."""
    if key == "default":
        return DEFAULT_COLOR
    master, order = _master_config()
    if key == master:
        return MASTER_COLOR
    try:
        named = sorted(n[len(".claude-"):] for n in os.listdir(home)
                       if n.startswith(".claude-") and os.path.isdir(os.path.join(home, n)))
    except Exception:
        named = []
    ranked = [n for n in order if n != master and n != "default"]
    ranked += [n for n in named if n not in ranked and n != master]
    if key not in ranked:
        ranked.append(key)
    return WORKER_COLORS[ranked.index(key) % len(WORKER_COLORS)]


# ── myAI badge: gateway liveness + brain freshness (operator 2026-10-28) ──────
BADGE_FRESH_S = 3 * 3600          # the brain sha from session start counts as fresh this long
LIVE_CACHE_S = 60                 # probe the gateway at most once a minute
LIVE_DOWN_CACHE_S = 10            # …but re-check a DOWN result soon (a restart blip must not stick)
LIVE_TIMEOUT_S = 0.4              # never block the statusline longer than this
_HEALTH_URL_DEFAULT = "http://127.0.0.1:3100/health"


def _myai_dir():
    return os.environ.get("MYAI_STATUSLINE_DIR") or os.path.expanduser("~/.myai")


def gateway_live(now=None, probe=None, brain_head=None):
    """{"up", "why", "sha"} — the gateway's /health and the brain's current
    HEAD, cached in <myai>/statusline-live.json so a statusline that runs
    every few seconds probes at most once a minute while up, and every
    LIVE_DOWN_CACHE_S while down (a gateway restart resets the connection for
    a moment; that must not read "down" for a whole minute). Never raises."""
    import time
    now = time.time() if now is None else now
    path = os.path.join(_myai_dir(), "statusline-live.json")
    try:
        c = json.load(open(path))
        ttl = LIVE_CACHE_S if c.get("up") else LIVE_DOWN_CACHE_S
        if now - float(c.get("ts") or 0) < ttl:
            return {"up": bool(c.get("up")), "why": str(c.get("why") or ""), "sha": str(c.get("sha") or "")}
    except Exception:
        pass
    up, why = (probe or _probe_health)()
    sha = (brain_head or _brain_head)()
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        tmp = "%s.%d.tmp" % (path, os.getpid())
        with open(tmp, "w") as fh:
            json.dump({"ts": now, "up": up, "why": why, "sha": sha}, fh)
        os.replace(tmp, path)
    except Exception:
        pass
    return {"up": up, "why": why, "sha": sha}


def _probe_health():
    import urllib.request
    url = os.environ.get("MYAI_STATUSLINE_HEALTH_URL") or _HEALTH_URL_DEFAULT
    try:
        req = urllib.request.Request(url)
        tok = os.environ.get("GATEWAY_LOCAL_TOKEN")
        if tok:
            req.add_header("x-gateway-local-token", tok)
        with urllib.request.urlopen(req, timeout=LIVE_TIMEOUT_S) as r:
            return (200 <= r.status < 300), "http %d" % r.status
    except Exception as e:
        return False, type(e).__name__


def _brain_head():
    """The local brain repo's HEAD (8 chars), "" if it can't be read. The
    brain dir is <myai>/brain.path's target, else <myai>/brain."""
    import subprocess
    d = os.path.join(_myai_dir(), "brain")
    try:
        with open(os.path.join(_myai_dir(), "brain.path")) as fh:
            d = fh.read().strip() or d
    except Exception:
        pass
    try:
        out = subprocess.run(["git", "-C", d, "rev-parse", "--short=8", "HEAD"],
                             capture_output=True, text=True, timeout=LIVE_TIMEOUT_S)
        return out.stdout.strip() if out.returncode == 0 else ""
    except Exception:
        return ""


def myai_badge(now=None, probe=None, brain_head=None):
    """(state, text) — state is "on" | "stale" | "down"; text is uncoloured.
      down  — the gateway doesn't answer /health ("🧠 myAI down");
      on    — it answers and the brain's sha is known: live HEAD, else the
              session-start badge if under BADGE_FRESH_S ("🧠 myAI <sha8> <score>");
      stale — it answers but neither is available ("🧠 myAI on · brain stale").
    The health score comes from the session-start badge (it moves slowly)."""
    import time
    now = time.time() if now is None else now
    live = gateway_live(now, probe, brain_head)
    if not live["up"]:
        return "down", "🧠 myAI down"
    bj = {}
    try:
        bj = json.load(open(os.path.join(_myai_dir(), "statusline-badge.json")))
    except Exception:
        pass
    fresh = now - float(bj.get("ts") or 0) < BADGE_FRESH_S
    sha = live["sha"] or (str(bj.get("sha") or "") if fresh else "")
    if not sha:
        return "stale", "🧠 myAI on · brain stale"
    sc = bj.get("score")
    sc_s = (" " + str(int(sc))) if isinstance(sc, (int, float)) else ""
    return "on", "🧠 myAI " + sha[:8] + sc_s


def badge_colored(state, text):
    RESET, DIM = "\033[0m", "\033[2m"
    if state == "on":
        return "\033[38;5;208m" + text + RESET
    if state == "stale":
        head, _, tail = text.partition(" · ")
        return "\033[38;5;208m" + head + RESET + (DIM + " · " + tail + RESET if tail else "")
    return "\033[38;5;203m" + text + RESET     # down — soft red, visible but not alarming


def _decider_lane():
    """The decider lane (config/swarm_roles.txt `decider=`, converged into
    <swarm>/master.<host> as decider=); else SWARM_DECIDER_LANE / the doorway
    lane (operator_defaults.conf), else "doorway"."""
    import socket
    d = os.environ.get("SWARM_DIR") or os.path.expanduser("~/.myai/swarm")
    host = socket.gethostname().split(".")[0].lower()
    try:
        with open(os.path.join(d, "master." + host)) as fh:
            for line in fh:
                k, _, v = line.strip().partition("=")
                if k == "decider" and v:
                    return v
    except Exception:
        pass
    if os.environ.get("SWARM_DECIDER_LANE"):
        return os.environ["SWARM_DECIDER_LANE"]
    try:
        import sys as _s
        _s.path.insert(0, os.path.join(os.path.dirname(os.path.realpath(__file__)), "lib"))
        from operator_names import decider_fallback
        return decider_fallback()
    except Exception:
        return os.environ.get("MYAI_DOORWAY_LANE") or "doorway"


def swarm_role(lane=None):
    """"master" for a session of the DECIDER lane (the master shown to
    the operator, operator 2026-11-21); "worker" for any other session while a
    swarm is active on this host; else "". The swarm-coordinator lease holder
    (the myai-mail container — comms only) is never labelled master."""
    import socket
    d = os.environ.get("SWARM_DIR") or os.path.expanduser("~/.myai/swarm")
    host = socket.gethostname().split(".")[0].lower()
    if not os.path.exists(os.path.join(d, "active." + host)):
        return ""
    if lane and lane == _decider_lane():
        return "master"
    return "worker"


MASTER_BADGE = "\033[1;30;105m ⚑ MASTER \033[0m"   # bold black on bright magenta — magenta is used nowhere else


def swarm_badge(role):
    if role == "master":
        return MASTER_BADGE
    if role == "worker":
        return "\033[2m↳ worker\033[0m"
    return ""


# ── Layout: one line that fits ───────────────────────────────────────────────
WRAP_BELOW_COLS = 60
_ANSI = re.compile(r"\x1b\[[0-9;]*m")


def term_cols():
    """Terminal width: $COLUMNS, else the controlling tty, else 0 (unknown → no trimming)."""
    v = os.environ.get("COLUMNS", "")
    if v.isdigit() and int(v) > 0:
        return int(v)
    try:
        import fcntl, struct, termios
        with open("/dev/tty") as t:
            rows_cols = struct.unpack("hh", fcntl.ioctl(t, termios.TIOCGWINSZ, b"\0" * 4))
            return rows_cols[1]
    except Exception:
        return 0


def display_width(text):
    """Columns `text` occupies: ANSI stripped, wide/emoji chars count 2."""
    import unicodedata
    w = 0
    for ch in _ANSI.sub("", text):
        if unicodedata.combining(ch) or ch in "\ufe0f\u200d":
            continue
        cp = ord(ch)
        w += 2 if unicodedata.east_asian_width(ch) in ("W", "F") or 0x1F300 <= cp <= 0x1FAFF else 1
    return w


def fit_line(segments, cols):
    """segments: [(text, drop_rank, short)] in display order. drop_rank None =
    always kept; higher = shortened first, to `short` ("" = removed). Returns
    one line when it fits (or the width is unknown), else lowest-priority
    pieces shortened/removed; under WRAP_BELOW_COLS the kept pieces wrap onto a
    second line instead of being clipped (line 1 filled greedily)."""
    keep = [list(s) for s in segments if s[0]]
    join = lambda seq: " ".join(s[0] for s in seq if s[0])
    if cols <= 0:
        return join(keep)
    for rank in sorted({s[1] for s in keep if s[1] is not None}, reverse=True):
        if display_width(join(keep)) <= cols:
            break
        for s in keep:
            if s[1] == rank:
                s[0] = s[2]
    keep = [s for s in keep if s[0]]
    if cols < WRAP_BELOW_COLS and display_width(join(keep)) > cols:
        # Greedy: fill line 1 up to the width (at least one piece), the rest below.
        n = 1
        while n < len(keep) and display_width(join(keep[: n + 1])) <= cols:
            n += 1
        if n < len(keep):
            return join(keep[:n]) + "\n" + join(keep[n:])
    return join(keep)


def short_model(name):
    """"Claude Opus 5.5 (1M context)" → "Opus 5.5"."""
    name = re.sub(r"\s*\(.*?\)", "", name or "").strip()
    return name[len("Claude "):] if name.startswith("Claude ") else name


def clip(text, n):
    return text if len(text) <= n else text[: n - 1] + "…"


def _git_branch(cwd):
    import subprocess
    try:
        return subprocess.run(["git", "-C", cwd, "branch", "--show-current"],
                              capture_output=True, text=True, timeout=1).stdout.strip()
    except Exception:
        return ""


def main():
    try:
        data = json.load(sys.stdin)
    except Exception:
        data = {}

    tp = (data.get("transcript_path") or "")
    home = os.path.expanduser("~")

    # Resolve the active profile from the transcript path (preferred), then
    # fall back to CLAUDE_CONFIG_DIR, then the bare default.
    m = _PROFILE_IN_PATH.search(tp)
    if m:
        key = m.group(1)
    elif "/.claude/" in tp:
        key = "default"
    else:
        base = os.path.basename(os.environ.get("CLAUDE_CONFIG_DIR", "").rstrip("/"))
        key = base[len(".claude-"):] if base.startswith(".claude-") else "default"
        if not _NAME.match(key):
            key = "default"

    persist_rate_limits(data, key)
    if key == "default":
        cfgdir, label = home + "/.claude", "claude"
    else:
        cfgdir, label = home + "/.claude-" + key, "claude-" + key
    color = profile_color(key, home)

    # Pull the real org/account name from the profile's own .claude.json.
    org = ""
    try:
        cj = json.load(open(os.path.join(cfgdir, ".claude.json")))
        oa = cj.get("oauthAccount") or {}
        org = oa.get("organizationName") or oa.get("emailAddress") or ""
    except Exception:
        pass

    model = (data.get("model") or {}).get("display_name", "")

    # Prefer our own local JSONL computation (W5.1); fall back to whatever
    # Claude Code itself hands the statusline, if anything, when the
    # transcript isn't readable (e.g. brand-new session, no turns yet).
    ctx = _context_usage(data)
    if ctx is not None:
        _used, _max, pct = ctx
    else:
        pct = (data.get("context_window") or {}).get("used_percentage")

    # Repo / dir name — so you never scroll to find which repo a session is in.
    # Prefer the git repo name; fall back through workspace/cwd to the script's
    # own cwd (Claude Code runs the statusline from the project root), so the
    # dir ALWAYS shows even on older payloads that omit workspace.repo.
    ws = data.get("workspace") or {}
    base = ws.get("current_dir") or ws.get("project_dir") or data.get("cwd") or os.getcwd()
    repo = (ws.get("repo") or {}).get("name") or ""
    if not repo:
        repo = os.path.basename((base or "").rstrip("/"))
    branch = _git_branch(base) if base else ""

    RESET, DIM, BOLD = "\033[0m", "\033[2m", "\033[1m"
    BLUE = "\033[38;5;39m"        # repo — colour-blind-safe, distinct from profile
    MODEL = "\033[1;38;5;255m"    # model — bold bright-white so it reads clearly
    c = "\033[" + color + "m"

    sep = DIM + "·" + RESET
    head = ""
    if repo:                      # repo/folder FIRST — leftmost never gets clipped
        head = BLUE + BOLD + "📁 " + repo + RESET + ((" " + DIM + "⎇ " + clip(branch, 24) + RESET) if branch else "")
    role = swarm_role(key)
    segs = [                      # (text, drop rank — higher goes first, shortened form)
        (swarm_badge(role) if role == "master" else "", None, ""),   # ⚑ MASTER first: unmissable
        (head, None, ""),
        (badge_colored(*myai_badge()), None, ""),       # myAI badge early: never clipped
        (swarm_badge(role) if role == "worker" else "", 5, ""),
        (c + "● " + label + "›" + RESET, 1, ""),
        ((DIM + clip(org, 12) + RESET + " " + sep) if org else "", 3, ""),
        ((MODEL + short_model(model) + RESET) if model else "", 2, ""),
    ]
    if pct is not None:           # context: "· ▕██░░░▏12%", the bar dropped first
        try:
            p = int(round(float(pct)))
            pc = _pct_color(p)
            segs.append((sep + " " + pc + "▕" + _bar(p, 5) + "▏" + str(p) + "%" + RESET, 4, sep + " " + pc + str(p) + "%" + RESET))
        except Exception:
            pass
    out = fit_line(segs, term_cols())

    sys.stdout.write(out)

if __name__ == "__main__":
    main()
