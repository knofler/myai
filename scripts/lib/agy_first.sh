#!/usr/bin/env bash
# agy_first.sh — route low-risk P2 work to the Antigravity CLI (agy) first
# (mail-cfbe9105, 2026-11-23: "route low-risk P2 work to agy").
#
# agy is a free overflow lane on hosts whose config/runner_lanes.txt row says
# agy=on. Docs, tests and small refactors at P2 do not need a Claude pool, so
# the runner offers them to agy first and keeps the normal chain behind it:
# an agy miss (declined, gave up, nothing to commit, push conflict) falls
# through to the next model exactly like every other external-CLI attempt.
#
# Sourced by scripts/cli_task_runner.sh. Pure: no network, no git. The
# runner adds the readiness check (external_cli_ready agy) on top.
#
# ENV:
#   AGY_FIRST              on|off — default follows the host lane (LANE_AGY).
#   AGY_FIRST_PRIORITIES   space list, default "P2".
#   AGY_FIRST_MODEL        model id put at the head of the chain, default "agy".

# Low-risk work: documentation, tests, small mechanical refactors.
AGY_FIRST_LOWRISK_RE='(^|[^a-z])(docs?|documentation|readme|changelog|runbook|comments?|jsdoc|typos?|tests?|unit[ -]tests?|test coverage|specs?|fixtures?|lint|shellcheck|rename|small refactor|refactor|tidy|cleanup|clean up|dead code|format(ting)?)([^a-z]|$)'
# Anything touching these stays on the normal chain, even if it also says "docs".
AGY_FIRST_RISKY_RE='(^|[^a-z])(security|auth|oauth|jwt|secrets?|tokens?|credentials?|permissions?|migrations?|schema|database|billing|payments?|deploy|production|prod|main branch|release|publish|delete|drop|hooks?|ci|workflows?|infra|docker|lease|budget)([^a-z]|$)'

# agy_first_enabled — rc 0 when the switch is on for this host.
agy_first_enabled() {
    [ "${AGY_FIRST:-${LANE_AGY:-off}}" = on ]
}

# agy_first_classify <title> <desc> — prints "lowrisk" or "risky" or "other".
agy_first_classify() {
    local text
    text="$(printf '%s %s' "${1:-}" "${2:-}" | tr '[:upper:]' '[:lower:]' | tr '\n' ' ')"
    if grep -Eq -- "$AGY_FIRST_RISKY_RE" <<<"$text"; then
        printf 'risky'
    elif grep -Eq -- "$AGY_FIRST_LOWRISK_RE" <<<"$text"; then
        printf 'lowrisk'
    else
        printf 'other'
    fi
}

# agy_first_eligible <priority> <title> <desc> <task-model> <job-class> <pinned>
# rc 0 when this task should try agy first; on rc 1 prints why not (one line,
# for the runner log). Does NOT check that agy is installed or enabled as a
# vendor — the runner asks external_cli_ready for that.
agy_first_eligible() {
    local prio="${1:-P2}" title="${2:-}" desc="${3:-}" tmodel="${4:-}" jclass="${5:-}" pinned="${6:-false}" p hit=no cls
    agy_first_enabled || { echo "off (AGY_FIRST=${AGY_FIRST:-${LANE_AGY:-off}})"; return 1; }
    [ "$pinned" = true ] && { echo "model pinned by the operator"; return 1; }
    [ -n "$tmodel" ] && { echo "task names its model ($tmodel)"; return 1; }
    [ -n "$jclass" ] && { echo "doorway job (jobClass=$jclass)"; return 1; }
    for p in ${AGY_FIRST_PRIORITIES:-P2}; do [ "$p" = "$prio" ] && hit=yes; done
    [ "$hit" = yes ] || { echo "priority $prio not in ${AGY_FIRST_PRIORITIES:-P2}"; return 1; }
    cls="$(agy_first_classify "$title" "$desc")"
    [ "$cls" = lowrisk ] || { echo "not low-risk ($cls)"; return 1; }
    return 0
}

# agy_first_chain <current-chain> — the chain with agy at its head (no dupes).
agy_first_chain() {
    local head m out
    head="${AGY_FIRST_MODEL:-agy}"
    out="$head"
    for m in ${1:-}; do [ "$m" = "$head" ] || out="$out $m"; done
    printf '%s' "$out"
}
