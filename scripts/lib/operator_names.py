"""operator_names.py — Python twin of scripts/lib/operator_names.sh.

Operator-specific lane names stay out of shipped code. Lookup, first hit wins:
the environment, then $MYAI_OPERATOR_DEFAULTS (=none: no file), then
<framework root>/config/operator_defaults.conf, then
<myai state home>/operator_defaults.conf. The file is parsed, never executed.
"""
import os

_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def _files():
    env = os.environ.get("MYAI_OPERATOR_DEFAULTS", "")
    if env == "none":
        return []
    if env:
        return [env]
    home = os.environ.get("MYAI_HOME", "")
    if home and os.path.isfile(os.path.join(home, "scripts/lib/brain.sh")) and os.path.isdir(os.path.join(home, "runtime")):
        home = ""
    return [os.path.join(_ROOT, "config/operator_defaults.conf"),
            os.path.join(home or os.path.expanduser("~/.myai"), "operator_defaults.conf")]


def _file_get(path, key):
    val = None
    try:
        with open(path) as fh:
            for line in fh:
                line = line.rstrip("\n")
                if not line or line.startswith("#"):
                    continue
                k, sep, v = line.partition("=")
                if sep and k == key:
                    val = v.strip('"')
    except OSError:
        return None
    return val


def opn_get(key, default=""):
    if os.environ.get(key):
        return os.environ[key]
    for f in _files():
        v = _file_get(f, key)
        if v:
            return v
    return default


def doorway_lane():
    return opn_get("MYAI_DOORWAY_LANE", "doorway")


def decider_fallback():
    return opn_get("SWARM_DECIDER_LANE", doorway_lane())
