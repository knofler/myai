#!/usr/bin/env bash
# git_net.sh — network git that survives a blocked SSH port 22.
#
# WHY (2026-11-02): the office firewall blocks outbound TCP 22, so every
# `git push/fetch origin` against a git@github.com: remote timed out. The brain
# stopped syncing (30+ commits stranded on the host) on every lane at once.
#
# git_net <dir> <git args…> runs the command as usual; if it fails AND origin is
# a git@github.com: (or ssh://git@github.com/) URL, it retries ONCE still over
# SSH, through GitHub's port-443 endpoint: GIT_SSH_COMMAND gains
# `-o HostName=ssh.github.com -p 443` for that one command. Never HTTPS, never a
# url.insteadOf rewrite, nothing written to git or ssh config — operator rule:
# always SSH. (A Mac whose ~/.ssh/config already routes github.com through
# ssh.github.com:443 never needs the retry.) A stamp remembers "port 22 is
# blocked here" for GIT_NET_SSH_SKIP_SECS (default 600) so later calls go
# straight to 443 instead of waiting out the timeout.
#
# Wraps an optional runner (timeout/gtimeout) via GIT_NET_RUNNER: callers like
# _brain_net_git keep their own time limit. An existing GIT_SSH_COMMAND (e.g. a
# ConnectTimeout) is kept and extended.
# Sourced, never executed. bash 3.2-safe; safe under `set -euo pipefail`.

# shellcheck source=/dev/null
command -v myai_state_home >/dev/null 2>&1 \
  || { [ -f "$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)/myai_home.sh" ] && . "$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)/myai_home.sh"; } \
  || myai_state_home() { local h="${MYAI_HOME:-}"; { [ -n "$h" ] && [ -f "$h/scripts/lib/brain.sh" ] && [ -d "$h/runtime" ]; } && h=""; printf '%s\n' "${h:-$HOME/.myai}"; }
_git_net_stamp() { printf '%s/state/git-net-ssh-blocked' "$(myai_state_home)"; }

# _git_net_ssh_github <dir> → 0 when origin is an SSH github.com URL.
_git_net_ssh_github() {
  case "$(git -C "$1" remote get-url origin 2>/dev/null)" in
    git@github.com:*|ssh://git@github.com/*) return 0 ;;
  esac
  return 1
}

_git_net_ssh_recently_blocked() {
  local f now m
  f="$(_git_net_stamp)"
  [ -f "$f" ] || return 1
  now="$(date +%s)"
  m="$(stat -c %Y "$f" 2>/dev/null || stat -f %m "$f" 2>/dev/null || echo 0)"
  [ $((now - m)) -lt "${GIT_NET_SSH_SKIP_SECS:-600}" ]
}

# _git_net_443 <dir> <args…> → the same git command, SSH via ssh.github.com:443.
_git_net_443() {
  local d="$1"; shift
  GIT_SSH_COMMAND="${GIT_SSH_COMMAND:-ssh} -o HostName=ssh.github.com -p 443" \
    ${GIT_NET_RUNNER:-} git -C "$d" "$@"
}

# git_net <dir> <git args…> → rc of the (possibly retried) command.
git_net() {
  local d="$1" rc; shift
  if _git_net_ssh_github "$d" && _git_net_ssh_recently_blocked; then
    _git_net_443 "$d" "$@"
    return $?
  fi
  ${GIT_NET_RUNNER:-} git -C "$d" "$@"
  rc=$?
  [ "$rc" = 0 ] && return 0
  [ "${GIT_NET_SSH443_FALLBACK:-1}" = 1 ] || return "$rc"
  _git_net_ssh_github "$d" || return "$rc"
  if _git_net_443 "$d" "$@"; then
    mkdir -p "$(dirname "$(_git_net_stamp)")" 2>/dev/null
    : > "$(_git_net_stamp)" 2>/dev/null
    echo "git: SSH to github.com:22 failed — used SSH via ssh.github.com:443 for this call" >&2
    return 0
  fi
  return "$rc"
}
