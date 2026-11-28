#!/usr/bin/env python3
"""hook_shim.py — build / rewrite the ADR-041 `myai hook` shim commands.

Why (mail-703ff0de, 2026-11-25): #790/#792 pointed every hook at
`exec myai hook ...`, but no published ai-management CLI (0.9.0, 0.10.1) has
the `hook` subcommand. On every Mac with the npm CLI each hook printed
"unknown command 'hook'" and the safety rails did not run.

Each shim now:
  1. uses `myai hook` only when the installed CLI file carries the capability
     marker `myai-cap:hook` (a grep of the resolved CLI file, ~ms, no node start);
  2. otherwise runs the hook script directly, first from the project
     ($CLAUDE_PROJECT_DIR/hooks, .../AI/hooks), then from the installed package
     (<pkg>/hooks) — old packages still ship hooks/;
  3. only if no copy exists: fail-open = one WARN line + exit 0,
     fail-closed = BLOCKED on stdout+stderr + exit 2 (unchanged).

Usage:
  hook_shim.py --write <settings.json> [...]   rewrite shim commands in place
  hook_shim.py --check <settings.json> [...]   exit 1 if any shim is stale
  hook_shim.py --print <mode> <name> [args...] print one command (tests)

Pure stdlib; never invokes node.
"""
import json
import re
import shlex
import sys

CAP_MARKER = "myai-cap:hook"
PATH_PREFIX = 'PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"'
REINSTALL = "npm i -g ai-management@latest"

# Hook names that do not live under hooks/ (mirrors HOOK_ALIASES in bin/myai.cjs).
ALIASES = {
    "notify-telegram": "scripts/notify-telegram.sh",
    "notify-telegram.sh": "scripts/notify-telegram.sh",
}

# Old (#790) and new shim forms both carry `exec myai hook <flags> <name> [-- args]`.
SHIM_RE = re.compile(
    r"exec myai hook ((?:--(?:fail-open|fail-closed|timed) )*)([^\s;]+)((?: -- [^;]*)?);"
)


def build(mode, timed, name, args=()):
    if mode not in ("open", "closed"):
        raise ValueError("mode must be open|closed")
    rel = ALIASES.get(name, "hooks/" + name)
    flags = "--fail-%s%s" % (mode, " --timed" if timed else "")
    argstr = (" -- " + " ".join(shlex.quote(a) for a in args)) if args else ""
    direct_args = (" " + " ".join(shlex.quote(a) for a in args)) if args else ""
    if mode == "open":
        tail = (
            "printf 'WARN: myai CLI lacks `hook` and no copy of %s found — skipped (run: %s)\\n' >&2; exit 0"
            % (name, REINSTALL)
        )
    else:
        tail = (
            'msg="BLOCKED: myai CLI lacks `hook` and no copy of safety hook %s found. '
            'Reinstall: %s && myai doctor"; printf \'%%s\\n\' "$msg"; printf \'%%s\\n\' "$msg" >&2; exit 2'
            % (name, REINSTALL)
        )
    return (
        "%s; m=$(command -v myai 2>/dev/null); r=; "
        '[ -n "$m" ] && r=$(readlink -f "$m" 2>/dev/null || printf \'%%s\' "$m"); '
        '[ -n "$r" ] && grep -q %s "$r" 2>/dev/null && exec myai hook %s %s%s; '
        'd="${CLAUDE_PROJECT_DIR:-$PWD}"; '
        'for f in "$d/%s" "$d/AI/%s" "${r:+${r%%/bin/*}/%s}"; do '
        '[ -n "$f" ] && [ -f "$f" ] && exec bash "$f"%s; done; %s'
        % (PATH_PREFIX, CAP_MARKER, flags, name, argstr, rel, rel, rel, direct_args, tail)
    )


def parse(cmd):
    m = SHIM_RE.search(cmd)
    if not m:
        return None
    flags = m.group(1).split()
    mode = "closed" if "--fail-closed" in flags else "open"
    timed = "--timed" in flags
    name = m.group(2)
    rest = (m.group(3) or "").strip()
    args = shlex.split(rest[2:].strip()) if rest.startswith("--") else []
    return mode, timed, name, args


def rewrite(path, write):
    with open(path) as fh:
        d = json.load(fh)
    stale = 0
    for groups in (d.get("hooks") or {}).values():
        for g in groups:
            for h in g.get("hooks", []):
                cmd = h.get("command", "")
                p = parse(cmd)
                if not p:
                    continue
                new = build(*p)
                if new != cmd:
                    stale += 1
                    h["command"] = new
    if write and stale:
        with open(path, "w") as fh:
            json.dump(d, fh, indent=2, ensure_ascii=False)
            fh.write("\n")
    return stale


def main(argv):
    if len(argv) >= 3 and argv[0] == "--print":
        mode, name, args = argv[1], argv[2], argv[3:]
        timed = mode.endswith("+timed")
        print(build(mode.split("+")[0], timed, name, args))
        return 0
    if len(argv) < 2 or argv[0] not in ("--write", "--check"):
        sys.stderr.write(__doc__)
        return 2
    total = 0
    for p in argv[1:]:
        n = rewrite(p, argv[0] == "--write")
        total += n
        print("%s: %d shim(s) %s" % (p, n, "rewritten" if argv[0] == "--write" else "stale"))
    return 1 if (argv[0] == "--check" and total) else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
