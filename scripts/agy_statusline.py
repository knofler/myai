#!/usr/bin/env python3
# agy_statusline.py — Antigravity's bottom status line, matching the Claude
# sessions' (~/.claude-org-statusline.sh): repo first, lane, model, context,
# myAI badge — ONE line that fits, like the Claude statusline: repo ⎇ branch,
# myAI badge, swarm glyph first; lane, model, context, cost, title after, the
# lowest-priority dropped first when the pane is narrow. The badge (cached
# gateway /health probe + brain HEAD) and the layout (fit_line) are
# org-statusline.sh's, loaded from next to this file so the two can't drift. agy pipes a JSON payload on stdin to a custom `statusLine`
# command (see `agy changelog`: conversation_title, cost, ...); installed by
# `scripts/agy_session.sh statusline` with stack_with_default so agy's own
# line still renders underneath.
#
# agy's payload schema is not documented, so every field is read defensively
# (string or {display_name|name|id} object) and the last payload is saved to
# ~/.myai/agy-statusline-last.json for inspection. Never raises: a broken
# status line must not break the session.
import importlib.machinery
import importlib.util
import json
import os
import subprocess
import sys


def _org_statusline():
    """org-statusline.sh (python despite the name) as a module, or None."""
    try:
        path = os.path.join(os.path.dirname(os.path.realpath(__file__)), "org-statusline.sh")
        loader = importlib.machinery.SourceFileLoader("org_statusline", path)
        spec = importlib.util.spec_from_loader("org_statusline", loader)
        mod = importlib.util.module_from_spec(spec)
        loader.exec_module(mod)
        return mod
    except Exception:
        return None


def _name(v):
    if isinstance(v, dict):
        return v.get("display_name") or v.get("displayName") or v.get("name") or v.get("id") or ""
    return v if isinstance(v, str) else ""


def _first(d, *keys):
    for k in keys:
        cur = d
        for part in k.split("."):
            cur = cur.get(part) if isinstance(cur, dict) else None
        if cur not in (None, "", {}):
            return cur
    return None


def _state_home():
    h = os.environ.get("MYAI_HOME") or ""
    if h and os.path.isfile(os.path.join(h, "scripts", "lib", "brain.sh")) \
            and os.path.isdir(os.path.join(h, "runtime")):
        h = ""
    return h or os.path.expanduser("~/.myai")


def _persist_quota(state_dir, data, host):
    """Write normalized Gemini + 3P quota readings (gemini-5h, gemini-weekly,
    3p-5h, 3p-weekly) to <state_dir>/agy-quota-live.json. Atomic, never raises."""
    q = data.get("quota")
    if not isinstance(q, dict):
        return
    pools = {}
    for key in ("gemini-5h", "gemini-weekly", "3p-5h", "3p-weekly"):
        w = q.get(key)
        if not isinstance(w, dict):
            continue
        rem = w.get("remaining_fraction")
        if not isinstance(rem, (int, float)):
            continue
        entry = {
            "remaining_fraction": rem,
            "used_pct": round(max(0.0, min(1.0, 1.0 - rem)) * 100.0, 1),
        }
        rt = w.get("reset_time")
        if isinstance(rt, str) and rt and not rt.startswith("1970-01-01"):
            entry["reset_time"] = rt
        pools[key] = entry
    if not pools:
        return
    try:
        import time
        os.makedirs(state_dir, exist_ok=True)
        payload = {"host": host, "at": int(time.time()), "pools": pools}
        dst = os.path.join(state_dir, "agy-quota-live.json")
        tmp = os.path.join(state_dir, ".agy-quota-live.%d.tmp" % os.getpid())
        with open(tmp, "w") as f:
            json.dump(payload, f)
        os.replace(tmp, dst)
    except Exception:
        pass


def main():
    raw = sys.stdin.read() if not sys.stdin.isatty() else ""
    try:
        data = json.loads(raw) if raw.strip() else {}
    except Exception:
        data = {}
    state_dir = _state_home()
    try:
        os.makedirs(state_dir, exist_ok=True)
        p = os.path.join(state_dir, "agy-statusline-last.json")
        tmp = os.path.join(state_dir, ".agy-statusline-last.%d.tmp" % os.getpid())
        with open(tmp, "w") as f:
            f.write(raw)
        os.replace(tmp, p)
    except Exception:
        pass
    if not isinstance(data, dict):
        data = {}
    host = (os.uname().nodename.split(".")[0] or "").lower()
    _persist_quota(state_dir, data, host)

    cwd = _first(data, "workspace.current_dir", "workspace.project_dir", "cwd", "workspace_dir") or os.getcwd()
    if not isinstance(cwd, str):
        cwd = os.getcwd()
    repo, branch = "", ""
    try:
        top = subprocess.run(["git", "-C", cwd, "rev-parse", "--show-toplevel"],
                             capture_output=True, text=True, timeout=2).stdout.strip()
        repo = os.path.basename(top) if top else ""
        branch = subprocess.run(["git", "-C", cwd, "branch", "--show-current"],
                                capture_output=True, text=True, timeout=2).stdout.strip()
    except Exception:
        pass
    repo = repo or os.path.basename(cwd.rstrip("/"))

    model = _name(_first(data, "model", "model_name", "modelName", "session.model"))
    title = _first(data, "conversation_title", "conversationTitle")
    cost = _first(data, "cost", "cost.total_cost_usd", "session.cost")
    pct = _first(data, "context_window.used_percentage", "context.used_percentage", "context_percent")

    RESET, DIM, BOLD = "\033[0m", "\033[2m", "\033[1m"
    BLUE, ORANGE, WHITE = "\033[38;5;39m", "\033[1;38;5;208m", "\033[1;38;5;255m"
    sep = DIM + "·" + RESET
    org = _org_statusline()

    head = BLUE + BOLD + "📁 " + repo + RESET
    if branch:
        head += " " + DIM + "⎇ " + (org.clip(branch, 24) if org else branch) + RESET
    host = (os.uname().nodename.split(".")[0] or "").lower()
    segs = []                       # (text, drop rank — higher goes first, shortened form)
    role = org.swarm_role("agy") if org is not None else ""
    if role == "master":
        segs.append((org.swarm_badge(role), None, ""))  # ⚑ MASTER first: unmissable
    segs.append((head, None, ""))
    if org is not None:
        segs.append((org.badge_colored(*org.myai_badge()), None, ""))
        if role == "worker":
            segs.append((org.swarm_badge(role), 5, ""))
    segs.append((ORANGE + "● Antigravity›" + RESET, 1, ""))
    segs.append((DIM + (host + "/agy" if host else "agy") + RESET, 3, ""))
    if model:
        segs.append((sep + " " + WHITE + (org.short_model(str(model)) if org else str(model)) + RESET, 2, ""))
    if pct is not None:
        try:
            segs.append((sep + " " + str(int(round(float(pct)))) + "%", None, ""))
        except Exception:
            pass
    if isinstance(cost, (int, float)):
        segs.append((sep + " " + DIM + "$%.2f" % cost + RESET, 4, ""))
    if isinstance(title, str) and title:
        segs.append((sep + " " + DIM + (title[:40] + "…" if len(title) > 40 else title) + RESET, 5, ""))
    if org is not None:
        out = org.fit_line(segs, org.term_cols())
    else:
        out = " ".join(t for t, _, _ in segs if t)
    sys.stdout.write(out)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.stdout.write("● Antigravity")
