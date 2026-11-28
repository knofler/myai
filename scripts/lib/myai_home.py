"""myai_home.py — Python twin of scripts/lib/myai_home.sh (keep them in step).

MYAI_HOME is the per-user STATE dir (~/.myai). A MYAI_HOME that is a framework
checkout (scripts/lib/brain.sh + runtime/) — the old portable-compose meaning,
still exported by some shells — is ignored. Dependency-free.
"""
import os


def is_framework(d):
    return bool(d) and os.path.isfile(os.path.join(d, "scripts", "lib", "brain.sh")) \
        and os.path.isdir(os.path.join(d, "runtime"))


def state_home(environ=None):
    e = os.environ if environ is None else environ
    h = e.get("MYAI_HOME", "") or ""
    if is_framework(h):
        h = ""
    return h or os.path.join(e.get("HOME") or os.path.expanduser("~"), ".myai")
