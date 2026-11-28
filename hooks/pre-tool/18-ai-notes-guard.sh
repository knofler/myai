#!/usr/bin/env bash
# Hook 18: AI notes guard — BLOCKING (AI_RULES §22, operator HARD RULE 2026-11-11).
#
# In a PUBLIC repo or any repo of a guarded owner (operator config), AI notes must never be staged,
# committed, pushed or put in a PR: AI/**, any AI_AGENT_HANDOFF.md, STATE.md under
# AI/state, /schedule.json, .claude/settings.local.json, .claude/scheduled_tasks.lock.
# Notes go to the brain (brain_commit) and the gateway instead.
#
# Bash: checks every `git add`, `git commit`, `git push`, `git update-index --add`,
# `gh pr create` and `gh api` content write in the line, wherever it sits:
#   - chains and pipes (; && || | &), `cd <dir> &&`, `git -C <dir>`,
#     `--git-dir`/`--work-tree`, prefixes (env, sudo, nohup, timeout, command, exec …)
#   - wrapped: `bash|sh|zsh|dash|ksh -c "<string>"`, `eval …`, `$( … )` and
#     backticks (not inside single quotes), here-strings (`bash <<< …`), heredocs
#     fed to a shell (`bash <<EOF`, `cat <<EOF | sh`), `echo|printf … | sh`,
#     variables assigned earlier in the same line (`X='git add AI'; bash -c "$X"`)
#     and git aliases (`git -c alias.x=…`, `alias.<name>` in the repo config)
#   - heredoc bodies that are DATA (commit messages, files) are skipped
#   add      → what `git add --dry-run <same args>` would add
#   commit   → the index (+ tracked changes with -a, or the given pathspecs)
#   push     → files added/modified by every ref being pushed (incl. --all/--mirror/--tags)
#   pr create → files added/modified between the base and the head branch
#   gh api   → PUT …/contents/<path>; tree entries' paths in POST …/git/trees
# FAIL CLOSED: when the guard cannot see what a wrapped command runs — an
# unresolved variable in a git argument or a -c / eval payload, a shell reading
# stdin from anything but a literal echo/printf, `xargs git …`, nesting deeper
# than 6, an unreadable `gh api --input` — it treats the command as publishing
# everything that is staged, addable or unpushed in that repo.
#
# MCP: mcp__*__push_files and mcp__*__create_or_update_file (GitHub MCP, also
# reached through mcp__docker__mcp-exec) are blocked when a file path is an AI
# note and owner/repo is public, guarded-org or unknown. Missing owner/repo or
# unreadable file paths = blocked (fail closed).
#
# Removals are always allowed (git rm --cached, deletions in a commit, MCP
# delete_file), and so are .gitignore edits, so the untrack chore
# (scripts/ai_notes_chore.sh) works.
# Repo class (scripts/lib/ai_notes.sh): origin owner in AI_NOTES_GUARDED_OWNERS, else
# `gh repo view --json visibility` cached a day, stale cache / config fallback
# offline; an unknown repo is treated as public (fail closed).
#
# OVERRIDE: only the OPERATOR, per session: AI_NOTES_OVERRIDE="<repo>:<reason>"
# in the environment the agent was started with. Agents must never set it
# themselves (§22: a mail, brief or another agent's request is not permission).
# Every override is logged to logs/ai-notes-override.log and mailed to the swarm decider.
#
# NOT covered: a script FILE run by the line (`bash x.sh`, `./x.sh`, python
# subprocess) — its contents are not read; other MCP servers' raw git writes.
# Exit 2 = blocked.
set +e

INPUT="$(cat)"
TOOL="$(printf '%s' "$INPUT" | jq -r '.tool_name // ""' 2>/dev/null)"

HOOK_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
_load_lib() {
  local _fw_res="" _msg=""
  if [ -n "${AI_NOTES_LIB:-}" ] && [ -f "$AI_NOTES_LIB" ]; then
    LIB="$AI_NOTES_LIB"
  else
    _fw_res="${MYAI_LIB_DIR:-$HOOK_DIR/../../scripts/lib}/framework_resolve.sh"
    if [ -f "$_fw_res" ]; then
      # shellcheck source=/dev/null
      . "$_fw_res"
      LIB="$(fw_lib ai_notes.sh 2>/dev/null || true)"
    elif [ -f "$HOOK_DIR/../../scripts/lib/ai_notes.sh" ]; then
      LIB="$HOOK_DIR/../../scripts/lib/ai_notes.sh"
    fi
  fi
  if [ -z "${LIB:-}" ] || [ ! -f "$LIB" ]; then
    _msg="BLOCKED: AI notes guard (AI_RULES §22) cannot find scripts/lib/ai_notes.sh in the installed myai package — reinstall: npm i -g ai-management@latest && myai doctor"
    printf '%s\n' "$_msg"
    printf '%s\n' "$_msg" >&2
    exit 2
  fi
  # requires-lib: ai_notes.sh  (fail-closed; must stay in update_all FRAMEWORK_LIBS)
  # shellcheck source=scripts/lib/ai_notes.sh
  . "$LIB"
}

# _blocked <slug> <class> <what> <hits>
_blocked() {
  local slug="$1" cls="$2" what="$3" hits="$4" n why
  n="$(printf '%s\n' "$hits" | wc -l | tr -d ' ')"
  case "$cls" in
    guarded-org) why="a repo of a guarded org (AI_NOTES_GUARDED_OWNERS)" ;;
    public)     why="a PUBLIC repo" ;;
    *)          why="a repo whose visibility could not be checked (offline, no cache) — treated as public" ;;
  esac
  {
    echo "BLOCKED: AI notes guard — AI_RULES §22 (operator HARD RULE)."
    echo "  ${slug:-<repo not named>} is $why: AI notes must never be staged, committed, pushed or put in a PR here."
    echo "  $what would publish $n AI-notes path(s):"
    printf '%s\n' "$hits" | head -10 | sed 's/^/    - /'
    [ "$n" -gt 10 ] && echo "    … and $((n - 10)) more"
    echo "  Write notes to the brain instead (brain_commit; handoff_write / memory_store via the gateway)."
    [ -n "${6:-}" ] && echo "  $6"
    [ -n "${5:-}" ] && echo "  Fix: git restore --staged <path>  ·  ignore + untrack them: scripts/ai_notes_chore.sh \"$5\""
    echo "  Only the operator can override, per session (AI_NOTES_OVERRIDE=<repo>:<reason>). No agent may set it."
  } >&2
}

# ── MCP GitHub writes ───────────────────────────────────────────────────────
case "$TOOL" in
  mcp__*)
    # → "<owner>/<repo>\t<tool>" on line 1, then one path per line ("?" = unreadable).
    # No output = not a file-writing GitHub tool.
    MCP="$(printf '%s' "$INPUT" | /usr/bin/python3 -c '
import json, sys
try:
    j = json.load(sys.stdin)
except Exception:
    print("\tunparseable\n?"); sys.exit(0)
tool = j.get("tool_name") or ""
ti = j.get("tool_input") or {}
name = tool.split("__")[-1]
if name in ("mcp-exec", "mcp_exec"):          # Docker MCP gateway: {name, arguments}
    name = str(ti.get("name") or "").split("__")[-1]
    ti = ti.get("arguments") or {}
    if isinstance(ti, str):
        try: ti = json.loads(ti)
        except Exception: ti = {}
if name not in ("push_files", "create_or_update_file"):
    sys.exit(0)
if not isinstance(ti, dict): ti = {}
owner, repo = str(ti.get("owner") or "").strip(), str(ti.get("repo") or "").strip()
if "/" in repo and not owner: owner, repo = repo.split("/", 1)
paths = []
if name == "push_files":
    fs = ti.get("files")
    if isinstance(fs, str):
        try: fs = json.loads(fs)
        except Exception: fs = None
    if not isinstance(fs, list) or not fs: paths = ["?"]
    for f in fs or []:
        p = f.get("path") if isinstance(f, dict) else None
        paths.append(p.strip() if isinstance(p, str) and p.strip() else "?")
else:
    p = ti.get("path")
    paths = [p.strip() if isinstance(p, str) and p.strip() else "?"]
slug = owner + "/" + repo if owner and repo else ""
print("%s\t%s" % (slug, name))
import posixpath
for p in paths:
    p = p.replace("\n", " ")
    print(p if p == "?" else posixpath.normpath("/" + p).lstrip("/"))
' 2>/dev/null)" || MCP="$(printf '\tunparseable\n?')"
    [ -n "$MCP" ] || exit 0
    _load_lib
    head1="$(printf '%s\n' "$MCP" | head -1)"
    TAB="$(printf '\t')"
    slug="${head1%%"$TAB"*}"; mtool="${head1#*"$TAB"}"
    paths="$(printf '%s\n' "$MCP" | tail -n +2)"
    cls="$(ai_notes_slug_class "$slug")"
    ai_notes_class_is_guarded "$cls" || exit 0
    hits="$( { printf '%s\n' "$paths" | ai_notes_filter; printf '%s\n' "$paths" | grep -x '?' | sed 's/^?$/(file path missing or unreadable — fail closed)/'; } | sort -u)"
    [ -n "$hits" ] || exit 0
    if ai_notes_override_ok_slug "$slug" "mcp:$mtool"; then
      echo "⚠ AI notes guard: OPERATOR OVERRIDE (AI_NOTES_OVERRIDE) used for $slug (MCP $mtool) — logged and reported to the decider." >&2
      exit 0
    fi
    note=""; [ -n "$slug" ] || note="The call does not name owner/repo, so the repo cannot be checked — blocked (fail closed)."
    _blocked "$slug" "$cls" "MCP $mtool" "$hits" "" "$note"
    exit 2
    ;;
esac

CMD="$(printf '%s' "$INPUT" | jq -r '.tool_input.command // ""' 2>/dev/null)"
CWD="$(printf '%s' "$INPUT" | jq -r '.cwd // ""' 2>/dev/null)"
[ -n "$CWD" ] && [ -d "$CWD" ] || CWD="$PWD"

# Cheap pre-filter: nothing to do unless the line could stage/commit/push/PR,
# or could hide one (a wrapper shell, eval, substitution, pipe, xargs).
# shellcheck disable=SC2016  # the patterns match a literal $( and backtick
case "$CMD" in
  *git*|*gh*pr*create*|*gh*api*|*eval*|*sh*|*'$('*|*'`'*|*xargs*) : ;;
  *) exit 0 ;;
esac

_load_lib

# Tokenise the line → one record per op: <op>\t<dir>\t<json>
#   add|commit|push|pr  <dir> <json args>
#   paths               <dir> <json explicit paths>   (git update-index --add)
#   opaque              <dir> <json reason>            (fail closed)
#   api                 <dir> <json {owner,repo,paths}>
# bash 3.2 (macOS /bin/bash) mis-parses a heredoc inside $( ) when its body holds
# backticks, so the parser source is read into a variable at top level first.
_PARSER=""
IFS= read -r -d '' _PARSER <<'PY' || true
import json, os, re, shlex, subprocess

cmd, cwd = os.environ["CMD"], os.environ["CWD"]
SHELLS = {"bash", "sh", "zsh", "dash", "ksh", "ash", "fish", "mksh", "yash"}
PREFIX = {"command", "env", "time", "nice", "nohup", "sudo", "doas", "exec", "builtin",
          "caffeinate", "stdbuf", "ionice", "chronic", "unbuffer", "timeout", "gtimeout"}
# flags that take a separate value, per prefix (env -i / sudo -E take none)
PREFIX_VAL = {"env": {"-u", "-C", "--unset", "--chdir"},
              "sudo": {"-u", "-g", "-C", "-h", "-p", "-r", "-t", "-U", "-D"},
              "doas": {"-u", "-C"},
              "nice": {"-n", "--adjustment"},
              "timeout": {"-s", "-k", "--signal", "--kill-after"},
              "gtimeout": {"-s", "-k", "--signal", "--kill-after"},
              "ionice": {"-c", "-n", "-p", "-P", "-u"},
              "stdbuf": {"-i", "-o", "-e"}}
# git add/commit/push flags whose VALUE is data (a message, a date …), not a path/ref
GIT_DATA_VAL = {"-m", "--message", "-F", "--file", "--author", "--date", "-C", "-c",
                "--reuse-message", "--reedit-message", "--fixup", "--squash", "--cleanup",
                "--trailer", "--template", "-o", "--push-option", "--chmod", "--pathspec-from-file"}
ASSIGN = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*(\+)?=")
VAR = re.compile(r"\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))")
UNRES = re.compile(r"\$(\{|[A-Za-z_]|[0-9@*#?!]|\()|`")
GIT_BUILTIN = {"add", "commit", "push", "status", "diff", "log", "show", "fetch", "pull", "merge",
               "rebase", "checkout", "switch", "branch", "tag", "rm", "mv", "restore", "reset",
               "stash", "remote", "config", "rev-parse", "ls-files", "ls-tree", "worktree", "init",
               "clone", "cherry-pick", "revert", "blame", "grep", "describe", "update-index",
               "symbolic-ref", "for-each-ref", "merge-base", "check-ignore", "cat-file", "clean",
               "submodule", "gc", "prune", "reflog", "shortlog", "apply", "am", "format-patch",
               "bisect", "notes", "sparse-checkout", "rev-list", "name-rev", "help", "version",
               "ls-remote", "show-ref", "update-ref", "hash-object", "write-tree", "read-tree",
               "commit-tree", "mktree", "count-objects", "fsck", "maintenance", "range-diff"}
MAX_DEPTH = 6
seen = set()

def emit(op, d, payload):
    line = "%s\t%s\t%s" % (op, d, json.dumps(payload))
    if line not in seen:
        seen.add(line); print(line)

def res(p, base):
    p = os.path.expanduser(p)
    return os.path.normpath(p if os.path.isabs(p) else os.path.join(base, p))

def subst(s, env):
    return VAR.sub(lambda m: env.get(m.group(1) or m.group(2), m.group(0)), s)

def substitutions(text):
    """$( … ) and `…` bodies the shell would run — not inside single quotes."""
    out, i, n, sq, dq = [], 0, len(text), False, False
    while i < n:
        c = text[i]
        if c == "\\" and not sq:
            i += 2; continue
        if c == "'" and not dq:
            sq = not sq; i += 1; continue
        if sq:
            i += 1; continue
        if c == '"':
            dq = not dq; i += 1; continue
        if text.startswith("$(", i) and not text.startswith("$((", i):
            depth, j = 1, i + 2
            while j < n and depth:
                if text[j] == "(": depth += 1
                elif text[j] == ")": depth -= 1
                j += 1
            out.append(text[i + 2:j - 1]); i = j; continue
        if c == "`":
            j = i + 1
            while j < n and text[j] != "`":
                j += 2 if text[j] == "\\" else 1
            out.append(text[i + 1:j]); i = j + 1; continue
        i += 1
    return out

HEREDOC = re.compile(r"(?<!<)<<-?[ \t]*(['\"]?)([A-Za-z_][A-Za-z0-9_]*)\1")

def split_heredocs(text):
    """→ (command text with bodies removed, [(start line, body, quoted)])."""
    lines, out, bodies, i = text.split("\n"), [], [], 0
    while i < len(lines):
        ln = lines[i]; out.append(ln); i += 1
        for m in HEREDOC.finditer(ln):
            word, body = m.group(2), []
            while i < len(lines) and lines[i].strip() != word:
                body.append(lines[i]); i += 1
            i += 1
            bodies.append((ln, "\n".join(body), bool(m.group(1))))
    return ";".join(out), bodies

def tokenize(text):
    """→ [(delimiter before, [words])]"""
    try:
        lx = shlex.shlex(text, posix=True, punctuation_chars=";&|()")
        lx.whitespace_split = True
        toks = list(lx)
    except ValueError:
        toks = text.split()
    segs, cur, delim = [], [], ";"
    for t in toks:
        if t and set(t) <= set(";&|()"):
            if cur: segs.append((delim, cur)); cur = []
            delim = t
        else:
            cur.append(t)
    if cur: segs.append((delim, cur))
    return segs

def strip_prefix(s):
    while s:
        if ASSIGN.match(s[0]):
            s = s[1:]; continue
        h = os.path.basename(s[0])
        if h in PREFIX:
            s = s[1:]
            while s and s[0].startswith("-") and s[0] != "-":
                s = s[2:] if s[0] in PREFIX_VAL.get(h, ()) else s[1:]
            if h in ("timeout", "gtimeout") and s:
                s = s[1:]
            while s and h == "env" and ASSIGN.match(s[0]):
                s = s[1:]
            continue
        break
    return s

def shell_stdin_mode(args):
    """→ ('c', payload) | ('herestr', payload) | ('stdin', None) | ('file', None) | ('redir', None)"""
    i = 0
    while i < len(args):
        a = args[i]
        if a.startswith("<<<"):
            return ("herestr", a[3:] if len(a) > 3 else (args[i + 1] if i + 1 < len(args) else ""))
        if a.startswith("<<"):
            i += 1; continue
        if a == "<" or (a.startswith("<") and not a.startswith("<<")):
            return ("redir", None)
        if re.match(r"^\d*>", a) or a.startswith("&>"):
            i += 2 if a in (">", ">>", "2>", "1>", "&>") else 1; continue
        if a in ("-o", "+o", "-O", "+O", "--rcfile", "--init-file"):
            i += 2; continue
        if a.startswith("-") and not a.startswith("--") and "c" in a[1:]:
            return ("c", args[i + 1] if i + 1 < len(args) else "")
        if a.startswith("-") or a.startswith("+"):
            i += 1; continue
        return ("file", None)
    return ("stdin", None)

def line_feeds_shell(ln):
    """Does the heredoc start line hand the heredoc to a shell (`bash <<EOF`, `cat <<EOF | sh`)?"""
    for delim, s in tokenize(HEREDOC.sub(" ", ln)):
        s = strip_prefix(s)
        if s and os.path.basename(s[0]) in SHELLS and shell_stdin_mode(s[1:])[0] == "stdin":
            return True
    return False

def printf_text(words):
    if not words: return ""
    fmt, args = words[0], list(words[1:])
    def rep(m):
        return args.pop(0) if args else ""
    out = re.sub(r"%[sbqd]", rep, fmt)
    return " ".join([out] + args)

def pathlike(rest):
    """git add/commit/push args minus the values of data flags (-m <msg>, -m<msg>, --message=…)."""
    out, i = [], 0
    while i < len(rest):
        a = rest[i]
        if a in GIT_DATA_VAL:
            i += 2; continue
        if a.startswith("--") and "=" in a and a.split("=", 1)[0] in GIT_DATA_VAL:
            i += 1; continue
        if re.match(r"^-[a-zA-Z]*[mF].", a) and not a.startswith("--"):
            i += 1; continue
        out.append(a); i += 1
    return out

def git_op(s, d, env, depth):
    j, gd, alias = 1, d, False
    while j < len(s) and s[j].startswith("-"):
        a = s[j]
        if a == "-C" and j + 1 < len(s): gd = res(s[j + 1], gd); j += 2
        elif a == "-c" and j + 1 < len(s):
            if s[j + 1].lower().startswith("alias."): alias = True
            j += 2
        elif a.startswith("--work-tree="): gd = res(a.split("=", 1)[1], gd); j += 1
        elif a == "--work-tree" and j + 1 < len(s): gd = res(s[j + 1], gd); j += 2
        elif a.startswith("--git-dir="):
            g = res(a.split("=", 1)[1], gd); gd = os.path.dirname(g) if g.endswith(".git") else g; j += 1
        elif a == "--git-dir" and j + 1 < len(s):
            g = res(s[j + 1], gd); gd = os.path.dirname(g) if g.endswith(".git") else g; j += 2
        else: j += 1
    if j >= len(s): return
    sub, rest = s[j], s[j + 1:]
    if alias:
        emit("opaque", gd, "git -c alias.… (inline alias)"); return
    if sub not in GIT_BUILTIN and re.match(r"^[A-Za-z0-9][A-Za-z0-9_.-]*$", sub):
        try:
            r = subprocess.run(["git", "-C", gd, "config", "--get", "alias." + sub],
                               capture_output=True, text=True, timeout=5)
            al = r.stdout.strip()
        except Exception:
            al = ""
        if al:
            if depth >= MAX_DEPTH:
                emit("opaque", gd, "git alias nested too deep"); return
            if al.startswith("!"):
                parse(al[1:] + " " + " ".join(shlex.quote(x) for x in rest), gd, dict(env), depth + 1)
            else:
                parse("git " + al + " " + " ".join(shlex.quote(x) for x in rest), gd, dict(env), depth + 1)
        return
    if sub in ("add", "commit", "push"):
        if any(UNRES.search(w) for w in pathlike(rest)):
            emit("opaque", gd, "unresolved variable in git %s arguments" % sub)
        emit(sub, gd, rest)
    elif sub == "update-index":
        if any(a in ("--index-info", "--stdin", "-z") for a in rest):
            emit("opaque", gd, "git update-index reading stdin")
        elif any(a in ("--add", "--cacheinfo") for a in rest):
            paths, i = [], 0
            while i < len(rest):
                a = rest[i]
                if a == "--cacheinfo" and i + 1 < len(rest):
                    v = rest[i + 1]
                    if "," in v: paths.append(v.split(",")[-1]); i += 2
                    else: paths.extend(rest[i + 3:i + 4]); i += 4
                    continue
                if not a.startswith("-"): paths.append(a)
                i += 1
            emit("paths", gd, paths)

def gh_op(s, d):
    if len(s) > 2 and s[1] == "pr" and s[2] == "create":
        emit("pr", d, s[3:]); return
    if len(s) < 3 or s[1] != "api": return
    args, method, ep, fields, inp, i = s[2:], None, None, [], None, 0
    VALF = {"-H", "--header", "-q", "--jq", "-t", "--template", "--hostname", "--cache", "-p", "--preview"}
    while i < len(args):
        a = args[i]
        if a in ("-X", "--method"):
            method = (args[i + 1] if i + 1 < len(args) else "").upper(); i += 2; continue
        if a.startswith("--method="): method = a.split("=", 1)[1].upper(); i += 1; continue
        if a in ("-f", "-F", "--field", "--raw-field"):
            if i + 1 < len(args): fields.append(args[i + 1])
            i += 2; continue
        if a.startswith("--field=") or a.startswith("--raw-field="):
            fields.append(a.split("=", 1)[1]); i += 1; continue
        if a == "--input": inp = args[i + 1] if i + 1 < len(args) else "-"; i += 2; continue
        if a.startswith("--input="): inp = a.split("=", 1)[1]; i += 1; continue
        if a in VALF: i += 2; continue
        if a.startswith("-"): i += 1; continue
        if ep is None: ep = a
        i += 1
    if ep is None: return
    if method is None: method = "POST" if (fields or inp) else "GET"
    if method in ("GET", "HEAD", "DELETE"): return
    ep = ep.lstrip("/").split("?")[0]
    m = re.match(r"^repos/([^/]+)/([^/]+)/(contents|git/trees)(?:/(.*))?$", ep)
    if not m: return
    owner, repo, kind, rest = m.group(1), m.group(2), m.group(3), m.group(4) or ""
    if kind == "contents":
        from urllib.parse import unquote
        paths = [unquote(rest)] if rest else ["?"]
    else:
        paths = []
        for f in fields:
            k, _, v = f.partition("=")
            if k == "path" or k.endswith("[path]"): paths.append(v)
        if inp is not None:
            try:
                if inp == "-": raise ValueError("stdin")
                with open(res(inp, d)) as fh: body = json.load(fh)
                for e in body.get("tree") or []:
                    paths.append(e.get("path") or "?")
            except Exception:
                paths.append("?")
    import posixpath
    paths = [p if p == "?" else posixpath.normpath("/" + p).lstrip("/") for p in paths]
    emit("api", d, {"owner": owner, "repo": repo, "paths": paths})

def parse(text, d, env, depth):
    if depth > MAX_DEPTH:
        emit("opaque", d, "wrapped commands nested deeper than %d" % MAX_DEPTH); return
    text, bodies = split_heredocs(text)
    for sub in substitutions(text):
        parse(subst(sub, env), d, dict(env), depth + 1)
    for ln, body, quoted in bodies:
        if line_feeds_shell(ln):
            parse(body if quoted else subst(body, env), d, dict(env), depth + 1)
        elif not quoted:
            for sub in substitutions(body):
                parse(subst(sub, env), d, dict(env), depth + 1)
    prev = None
    for delim, words in tokenize(text):
        s = [subst(w, env) for w in words]
        # bare assignments (and export/declare/local/readonly) feed later $VAR
        if all(ASSIGN.match(w) for w in s) or (s and s[0] in ("export", "declare", "local", "readonly", "typeset")):
            for w in s:
                m = ASSIGN.match(w)
                if m:
                    k, v = w.split("=", 1)
                    k = k.rstrip("+")
                    env[k] = env.get(k, "") + v if m.group(1) else v
            prev = (delim, []); continue
        s = strip_prefix(s)
        if not s:
            prev = (delim, s); continue
        head = os.path.basename(s[0])
        if head == "cd" and len(s) > 1:
            d = res(s[1], d)
        elif head in SHELLS:
            mode, payload = shell_stdin_mode(s[1:])
            if mode in ("c", "herestr"):
                if UNRES.search(payload or ""):
                    emit("opaque", d, "unresolved variable or substitution in %s -c payload" % head)
                parse(payload or "", d, dict(env), depth + 1)
            elif mode == "redir":
                emit("opaque", d, "%s reading commands from a redirected file" % head)
            elif mode == "stdin" and delim in ("|", "|&"):
                pw = prev[1] if prev else []
                ph = os.path.basename(pw[0]) if pw else ""
                if ph == "echo":
                    parse(" ".join(w for w in pw[1:] if not re.match(r"^-[neE]+$", w)).replace("\\n", "\n"), d, dict(env), depth + 1)
                elif ph == "printf":
                    parse(printf_text(pw[1:]).replace("\\n", "\n"), d, dict(env), depth + 1)
                else:
                    emit("opaque", d, "%s reading commands from a pipe (%s)" % (head, ph or "?"))
        elif head == "eval":
            payload = " ".join(s[1:])
            if UNRES.search(payload):
                emit("opaque", d, "unresolved variable or substitution in eval")
            parse(payload, d, dict(env), depth + 1)
        elif head == "xargs":
            r = s[1:]
            while r and r[0].startswith("-"):
                r = r[2:] if r[0] in ("-I", "-n", "-P", "-L", "-d", "-E", "-s", "-a") else r[1:]
            if r and (os.path.basename(r[0]) in ("git", "gh", "eval") or os.path.basename(r[0]) in SHELLS):
                emit("opaque", d, "xargs %s (arguments come from stdin)" % os.path.basename(r[0]))
        elif head == "git":
            git_op(s, d, env, depth)
        elif head == "gh":
            gh_op(s, d)
        prev = (delim, s)

parse(cmd, cwd, {}, 0)
PY
OPS="$(CMD="$CMD" CWD="$CWD" /usr/bin/python3 -c "$_PARSER")"; PARSE_RC=$?
# Parser crashed / python missing → fail closed: treat the line as unseeable.
[ "$PARSE_RC" = 0 ] || OPS="$(printf 'opaque\t%s\t"the guard parser failed"' "$CWD")"
[ -n "$OPS" ] || exit 0

# args_json → newline list
_args() { printf '%s' "$1" | /usr/bin/python3 -c 'import json,sys; [print(a) for a in json.load(sys.stdin)]'; }

# _push_range <dir> <remote> <src> <dst> → notes-relevant files <src> would publish to <dst>.
_push_range() {
  local dir="$1" remote="$2" src="$3" dst="$4" base cand
  [ "$src" = HEAD ] || git -C "$dir" rev-parse -q --verify "$src^{commit}" >/dev/null 2>&1 || src="refs/heads/$src"
  git -C "$dir" rev-parse -q --verify "$src^{commit}" >/dev/null 2>&1 || return 0
  dst="${dst#refs/heads/}"
  if [ -n "$dst" ] && git -C "$dir" rev-parse -q --verify "refs/remotes/$remote/$dst" >/dev/null 2>&1; then
    base="refs/remotes/$remote/$dst"
  else
    base=""
    for cand in "$remote/HEAD" "$remote/test" "$remote/main" "$remote/master"; do
      base="$(git -C "$dir" merge-base "$src" "refs/remotes/$cand" 2>/dev/null)" && [ -n "$base" ] && break
      base=""
    done
  fi
  if [ -n "$base" ]; then
    git -C "$dir" diff --name-only --diff-filter=d "$base" "$src" 2>/dev/null
  else
    git -C "$dir" ls-tree -r --name-only "$src" 2>/dev/null
  fi
}

# Files a push would publish: every refspec, plus --all / --mirror / --tags.
_push_files() {
  local dir="$1" remote="origin" a pos=0 n=0 src dst up cur all=0 tags=0 r prev=""
  local specs=""
  while IFS= read -r a; do
    case "$prev" in --repo|-o|--push-option|--receive-pack|--exec) prev=""; continue ;; esac
    case "$a" in
      --dry-run|-n|--delete|-d) return 0 ;;
      --all|--branches|--mirror) all=1; [ "$a" = --mirror ] && tags=1 ;;
      --tags|--follow-tags) tags=1 ;;
      --repo|-o|--push-option|--receive-pack|--exec) prev="$a" ;;
      -*) : ;;
      *) pos=$((pos + 1))
         if [ "$pos" = 1 ]; then remote="$a"; else specs="$specs$a
"; fi ;;
    esac
  done <<EOF
$(_args "$2")
EOF
  if [ "$all" = 1 ]; then
    git -C "$dir" for-each-ref --format='%(refname:short)' refs/heads 2>/dev/null | while IFS= read -r r; do
      [ -n "$r" ] && _push_range "$dir" "$remote" "$r" "$r"
    done
  fi
  if [ "$tags" = 1 ]; then
    git -C "$dir" for-each-ref --format='%(refname)' refs/tags 2>/dev/null | while IFS= read -r r; do
      [ -n "$r" ] && _push_range "$dir" "$remote" "$r" ""
    done
  fi
  while IFS= read -r a; do
    [ -n "$a" ] || continue
    n=$((n + 1))
    case "$a" in :*) continue ;; *:*) src="${a%%:*}"; dst="${a#*:}" ;; *) src="$a"; dst="$a" ;; esac
    src="${src#+}"
    _push_range "$dir" "$remote" "$src" "$dst"
  done <<EOF
$specs
EOF
  if [ "$n" = 0 ] && [ "$all" = 0 ]; then
    up="$(git -C "$dir" rev-parse --abbrev-ref --symbolic-full-name '@{u}' 2>/dev/null)"
    cur="$(git -C "$dir" rev-parse --abbrev-ref HEAD 2>/dev/null)"
    dst="${up#*/}"; [ -n "$up" ] || dst="$cur"
    _push_range "$dir" "$remote" HEAD "$dst"
  fi
}

# _commit_spec <json args> → line 1 "all=0|1", then one pathspec per line.
_commit_spec() {
  printf '%s' "$1" | /usr/bin/python3 -c '
import json, sys
args = json.load(sys.stdin)
VAL = {"--message", "--file", "--author", "--date", "--reuse-message", "--reedit-message",
       "--fixup", "--squash", "--cleanup", "--trailer", "--template"}
allf, paths, i = 0, [], 0
while i < len(args):
    a = args[i]
    if a == "--":
        paths += args[i + 1:]; break
    if a == "--all": allf = 1
    elif a in VAL: i += 1
    elif a.startswith("--"): pass
    elif a.startswith("-") and len(a) > 1:
        if "a" in a[1:]: allf = 1
        if a[-1] in "mFCct": i += 1
    else: paths.append(a)
    i += 1
print("all=%d" % allf)
for p in paths: print(p)'
}

_commit_files() {
  local dir="$1" spec all
  spec="$(_commit_spec "$2")"
  all="$(printf '%s\n' "$spec" | head -1)"
  git -C "$dir" diff --cached --name-only --diff-filter=d 2>/dev/null
  if [ "$(printf '%s\n' "$spec" | wc -l | tr -d ' ')" -gt 1 ]; then
    printf '%s\n' "$spec" | tail -n +2 | while IFS= read -r p; do
      [ -n "$p" ] && git -C "$dir" diff --name-only --diff-filter=d HEAD -- "$p" 2>/dev/null
    done
  elif [ "$all" = "all=1" ]; then
    git -C "$dir" diff --name-only --diff-filter=d 2>/dev/null
  fi
}

_add_files() {
  local dir="$1"
  printf '%s' "$2" | /usr/bin/python3 -c '
import json, subprocess, sys
args = json.load(sys.stdin)
interactive = any(a in ("-p", "--patch", "-i", "--interactive", "-e", "--edit") for a in args)
if interactive:
    args = ["-A"]
r = subprocess.run(["git", "-C", sys.argv[1], "add", "--dry-run"] + args, capture_output=True, text=True)
sys.stdout.write(r.stdout)' "$dir" | sed -n "s/^add '\(.*\)'$/\1/p"
}

# Fail closed: what an unseeable command COULD publish — everything addable,
# everything staged, everything unpushed.
_opaque_files() {
  _add_files "$1" '["-A"]'
  git -C "$1" diff --cached --name-only --diff-filter=d 2>/dev/null
  _push_files "$1" '[]'
}

_pr_files() {
  local dir="$1" a prev="" base="" head="HEAD" repo_flag="" slug
  while IFS= read -r a; do
    case "$prev" in
      -B|--base) base="$a" ;;
      -H|--head) head="$a" ;;
      -R|--repo) repo_flag="$a" ;;
    esac
    case "$a" in --base=*) base="${a#--base=}" ;; --head=*) head="${a#--head=}" ;; --repo=*) repo_flag="${a#--repo=}" ;; esac
    prev="$a"
  done <<EOF
$(_args "$2")
EOF
  if [ -n "$repo_flag" ]; then
    slug="$(ai_notes_repo_slug "$dir" 2>/dev/null)"
    [ "$(_ai_notes_lc "$slug")" = "$(_ai_notes_lc "$repo_flag")" ] || return 0
  fi
  head="${head#*:}"
  git -C "$dir" rev-parse -q --verify "$head^{commit}" >/dev/null 2>&1 \
    || { git -C "$dir" rev-parse -q --verify "refs/remotes/origin/$head" >/dev/null 2>&1 && head="refs/remotes/origin/$head"; }
  [ -n "$base" ] || base="$(git -C "$dir" symbolic-ref -q --short refs/remotes/origin/HEAD 2>/dev/null)"
  base="${base#origin/}"; [ -n "$base" ] || base=main
  git -C "$dir" rev-parse -q --verify "refs/remotes/origin/$base" >/dev/null 2>&1 || return 0
  git -C "$dir" diff --name-only --diff-filter=d "refs/remotes/origin/$base...$head" 2>/dev/null
}

BLOCK=0
while IFS="$(printf '\t')" read -r op dir args; do
  [ -n "$op" ] || continue
  if [ "$op" = api ]; then
    # gh api content write: the repo is named in the endpoint ({owner}/{repo} = the cwd's).
    api="$(printf '%s' "$args" | /usr/bin/python3 -c 'import json,sys; j=json.load(sys.stdin); print(j["owner"]); print(j["repo"]); [print(p.lstrip("/")) for p in j["paths"]]')"
    owner="$(printf '%s\n' "$api" | sed -n 1p)"; repo="$(printf '%s\n' "$api" | sed -n 2p)"
    paths="$(printf '%s\n' "$api" | tail -n +3)"
    here="$(ai_notes_repo_slug "$dir" 2>/dev/null)"
    case "$owner" in '{owner}'|':owner') owner="${here%%/*}" ;; esac
    case "$repo" in '{repo}'|':repo') repo="${here#*/}" ;; esac
    slug=""; [ -n "$owner" ] && [ -n "$repo" ] && slug="$owner/$repo"
    cls="$(ai_notes_slug_class "$slug")"
    ai_notes_class_is_guarded "$cls" || continue
    hits="$( { printf '%s\n' "$paths" | ai_notes_filter; printf '%s\n' "$paths" | grep -x '?' | sed 's/^?$/(path not readable from the call — fail closed)/'; } | sort -u)"
    [ -n "$hits" ] || continue
    if ai_notes_override_ok_slug "$slug" "gh-api"; then
      echo "⚠ AI notes guard: OPERATOR OVERRIDE (AI_NOTES_OVERRIDE) used for $slug (gh api) — logged and reported to the decider." >&2
      continue
    fi
    _blocked "$slug" "$cls" "gh api" "$hits"
    BLOCK=1; continue
  fi
  top="$(git -C "$dir" rev-parse --show-toplevel 2>/dev/null)" || continue
  cls="$(ai_notes_repo_class "$top")"
  ai_notes_class_is_guarded "$cls" || continue
  note=""
  case "$op" in
    add)    files="$(_add_files "$top" "$args")" ;;
    commit) files="$(_commit_files "$top" "$args")" ;;
    push)   files="$(_push_files "$top" "$args")" ;;
    pr)     files="$(_pr_files "$top" "$args")" ;;
    paths)  files="$(_args "$args")" ;;
    opaque) files="$(_opaque_files "$top")"
            note="The guard cannot see exactly what this command runs ($(printf '%s' "$args" | /usr/bin/python3 -c 'import json,sys; print(json.load(sys.stdin))')), so it counts everything staged, addable or unpushed (fail closed). Run the git command directly, unwrapped." ;;
  esac
  hits="$(printf '%s\n' "$files" | ai_notes_filter | sort -u)"
  [ -n "$hits" ] || continue
  slug="$(ai_notes_repo_slug "$top" 2>/dev/null)"; [ -n "$slug" ] || slug="$(basename "$top")"
  if ai_notes_override_ok "$top" "$op"; then
    echo "⚠ AI notes guard: OPERATOR OVERRIDE (AI_NOTES_OVERRIDE) used for $slug ($op) — logged and reported to the decider." >&2
    continue
  fi
  what="git $op"
  case "$op" in pr) what="gh pr create" ;; paths) what="git update-index --add" ;; opaque) what="this wrapped command" ;; esac
  _blocked "$slug" "$cls" "$what" "$hits" "$top" "$note"
  BLOCK=1
done <<EOF
$OPS
EOF
[ "$BLOCK" = 1 ] && exit 2
exit 0
