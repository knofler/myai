# ADR-041 — Execute All Repo Hooks and Libraries Exclusively from the Installed `myai` Package

- **Status:** Accepted (operator ruling 2026-11-24; swarm `swarm-7f65143f`, step 1 / `task-bb2e95ba`)
- **Date:** 2026-11-24
- **Author:** Antigravity (swarm step 1; unlocks steps 2–5)
- **Relates:**
  - `architecture/ADR-009`–`ADR-040` (prior ADRs live in `architecture/`; this ADR lives in `documentation/adr/` per the swarm step 1 brief and ships inside the `ai-management` npm package via `package.json` `"documentation/"`)
  - `documentation/AI_RULES.md` §22 (AI notes guard — Hook 18)
  - `templates/settings.kernel.json` (2026-08-31 non-PATH module-resolution lesson for greenfield kernel repos)
  - `scripts/update_all.sh`, `scripts/health_check.sh`, `bin/myai.cjs`, `scripts/myai_upgrade.sh`
  - PR #784 (`59b59bf5` — Hook 18 bash 3.2 compatibility under macOS `/bin/bash`)
  - Incident 2026-11-24: Hook 18 blocked `skyscrawl` and `plank` (`AI/scripts/lib/ai_notes.sh` missing from synced copies); an operator repo commit `bf5479c` (volatile runtime files committed by sync)

---

## 1. Context

Managed repositories historically received copies of framework hooks, helper libraries (`FRAMEWORK_LIBS`), scripts, and config files into a per-repo `AI/` directory via `scripts/update_all.sh`, and wired `.claude/settings.json` to invoke `$CLAUDE_PROJECT_DIR/AI/hooks/...` (or `./hooks/...` in the master repo).

That copy-distribution model has now caused repeated fleet-wide breakages:

1. **Hook/library skew (incident 2026-11-24 — `skyscrawl` & `plank`):** `hooks/pre-tool/18-ai-notes-guard.sh` (a fail-closed PreToolUse guard, exit 2) was synced into managed repos while its dependency `scripts/lib/ai_notes.sh` was omitted from `FRAMEWORK_LIBS` in `scripts/update_all.sh`. Every `git`/`gh` tool call in `skyscrawl` and `plank` hard-failed with `BLOCKED: AI notes guard cannot find scripts/lib/ai_notes.sh`. The same class of bug previously broke `local-ci.sh` when `ci_check_map.sh` was omitted (`task-29df1165`).
2. **Volatile runtime pollution (operator repo commit `bf5479c`, `mail-8cdbe8ae`):** Syncing `AI/` trees into target repos also leaked volatile runtime files (`AI/state/.hook-timing.log*`, `AI/state/.session-metrics`, `AI/state/.telegram-active-host`) into repo commits.
3. **Relative-path & drift hazards:** Copying N copies of ~75 hook scripts + ~30 libs across ~35 repos turns every bug fix (such as PR #784's bash-3.2 fix) into a 35-repo fan-out, and leaves stale copies on offline Macs or un-synced repos.

**Operator ruling (2026-11-24):**
> Every repo runs its hooks and libraries from the **installed `myai` (`ai-management`) npm package** — **zero** per-repo `AI/` framework copy and **zero** fallback to a master checkout path (e.g. `$HOME/<sync-folder>/AI`). State and notes live in the brain and gateway, not per-repo `AI/` copies.

---

## 2. Decision

### 2.1 Single Source of Truth: `myai hook <name>` Shim in `bin/myai.cjs`

All framework hooks and their supporting libraries live **exclusively** inside the installed `ai-management` npm package (`PKG_ROOT = path.resolve(__dirname, '..')` in `bin/myai.cjs`). Managed repos — and the master repo itself — invoke hooks through a single CLI entrypoint:

```text
myai hook [--timed] [--fail-closed|--fail-open] <name> [-- <hook-arg>...]
myai hook --list
myai hook --version-check <min-semver>
```

#### Concrete design of `bin/myai.cjs` hook dispatch

1. **Zero-overhead fast path (before `commander`):**
   - At the very top of `bin/myai.cjs`, before requiring `commander` or building the help table, check `if (process.argv[2] === 'hook')`.
   - Handle `hook` directly with Node built-ins only (`fs`, `path`, `child_process`) to avoid ~25–40 ms of CLI-parser overhead on every `PreToolUse` / `PostToolUse` / `SessionStart` call (preserving the 20 s `SessionStart` timing budget in `config/session-limits.json`).

2. **Hook name resolution & path-traversal guard:**
   - `<name>` is a relative hook identifier without leading `/` and with optional `.sh` suffix, e.g.:
     - `pre-tool/01-block-push-main` → `<PKG_ROOT>/hooks/pre-tool/01-block-push-main.sh`
     - `pre-tool/18-ai-notes-guard` → `<PKG_ROOT>/hooks/pre-tool/18-ai-notes-guard.sh`
     - `session/00-project-identity` → `<PKG_ROOT>/hooks/session/00-project-identity.sh`
     - `post-tool/07-brain-observe` → `<PKG_ROOT>/hooks/post-tool/07-brain-observe.sh`
     - `stop/05-brain-autoatom` → `<PKG_ROOT>/hooks/stop/05-brain-autoatom.sh`
     - `precompact/01-chat-slice` → `<PKG_ROOT>/hooks/precompact/01-chat-slice.sh`
     - `mail-live` → `<PKG_ROOT>/hooks/mail-live.sh`
     - `swarm-worker-role` → `<PKG_ROOT>/hooks/swarm-worker-role.sh`
     - `workstream-capture` → `<PKG_ROOT>/hooks/workstream-capture.sh`
   - Reject any `<name>` containing `..`, `\0`, backslashes, or resolving outside `path.resolve(PKG_ROOT, 'hooks') + path.sep`.
   - Maintain a small static `HOOK_ALIASES` map inside `bin/myai.cjs` so renamed hooks remain callable for at least one minor release without breaking un-migrated `.claude/settings.json` files.

3. **Timed wrapper (`--timed`):**
   - Replaces `./hooks/hook_share/timing/timed_hook.sh <hook-path>` in `SessionStart` hooks.
   - When `--timed` is passed, `myai hook` execs `bash <PKG_ROOT>/hooks/hook_share/timing/timed_hook.sh <resolved-hook-path> [hook-args...]`, eliminating nested path anchoring inside settings files.

4. **Environment exported to the hook process:**
   - `MYAI_PKG_ROOT=<PKG_ROOT>` — absolute path to the installed `ai-management` package
   - `MYAI_PKG_VERSION=<version>` — from `<PKG_ROOT>/package.json`
   - `MYAI_HOOKS_DIR=<PKG_ROOT>/hooks`
   - `MYAI_LIB_DIR=<PKG_ROOT>/scripts/lib`
   - `MYAI_SCRIPTS_DIR=<PKG_ROOT>/scripts`
   - `MYAI_CONFIG_DIR=<PKG_ROOT>/config`
   - **`cwd` and `CLAUDE_PROJECT_DIR` are preserved unchanged** (`cwd: process.cwd()`), so git commands, repo classification, and file guards always inspect the target repository, never the package directory.
   - **`stdio: 'inherit'` and verbatim exit code passthrough:** Claude Code's hook JSON stdin flows unmodified to the bash hook; stdout/stderr and exit code (`0` allow/warn, `2` block) return verbatim. If `spawnSync` returns `status === null` (signal/ENOENT), follow the requested tier (`2` for `--fail-closed`, `0` with loud warning for `--fail-open`).

5. **Shell runtime compatibility:**
   - `bin/myai.cjs` spawns `bash` (`/bin/bash` on macOS = GNU Bash 3.2; `bash` on Linux). Every hook and every sourced file in `scripts/lib/` MUST remain strictly bash-3.2-safe (no associative arrays, no `mapfile`, no `${var,,}`, `bash -n` + `shellcheck` gated in CI; per PR #784).

6. **Package completeness (`package.json` `"files"`):**
   - `package.json` already ships `bin/`, `hooks/`, `scripts/`, `templates/`, and `documentation/`, but currently ships only 4 files from `config/`.
   - Step 2 MUST add every framework-owned config file read by packaged hooks (e.g. `config/session-limits.json`, `config/leak_patterns.txt`, `config/context_caps.conf`, `config/mail_routes.txt`, `config/swarm_roles.txt`, `config/license_allowlist.txt`) to `package.json` `"files"`, while keeping operator-private files (`config/operator_*`, `config/managed_repos.txt`, `config/repo_remotes.txt`, etc.) excluded and enforced by `scripts/publish_guard.sh`.

---

### 2.2 Hook Library & Config Resolution (`scripts/lib/framework_resolve.sh`)

To eliminate ad-hoc `../../scripts/lib` vs `../../AI/scripts/lib` search loops across hooks, step 2 introduces one tiny bash-3.2-safe library `scripts/lib/framework_resolve.sh`:

- `fw_pkg_root` → resolves the package root in strictly two steps:
  1. `"$MYAI_PKG_ROOT"` (exported by `myai hook`, or explicit `MYAI_TEST_PKG_ROOT` in hermetic unit tests)
  2. Package-relative from the calling script's own location (`BASH_SOURCE[0]` inside `<PKG_ROOT>/scripts/lib/` → `../..`), so unit tests sourcing or running a packaged hook directly work identically without a `myai` binary.
- `fw_lib <name>` → echoes `"$(fw_pkg_root)/scripts/lib/$name"` and returns `0` iff `-f` exists; returns `1` otherwise.
- `fw_script <name>` → echoes `"$(fw_pkg_root)/scripts/$name"` and returns `0` iff `-f` exists.
- `fw_config <name>` → echoes `"$(fw_pkg_root)/config/$name"` and returns `0` iff `-f` exists.

**Explicitly banned resolution paths (zero exceptions):**
- `$CLAUDE_PROJECT_DIR/AI/scripts/lib/*` or `./AI/scripts/lib/*`
- `$CLAUDE_PROJECT_DIR/AI/hooks/*` or `./AI/hooks/*`
- Any hardcoded master-checkout path (e.g. `$HOME/<sync-folder>/AI`)

Per-machine user state and user config (`~/.myai/...`, `~/.claude-<profile>/...`) remain outside the package and are resolved via `MYAI_HOME` / `scripts/lib/myai_home.sh` as today.

---

### 2.3 `.claude/settings.json` (and `.codex/hooks.json`) Shim Format

Per the 2026-08-31 lesson recorded in `templates/settings.kernel.json`, Claude Code's hook subshell does **not** reliably inherit `~/.local/bin` or `/opt/homebrew/bin` in `PATH`. A bare `myai hook ...` command would intermittently fail with exit 127 when `myai` is installed under `~/.local/bin`.

Every framework hook entry in `.claude/settings.json` therefore uses one of two canonical PATH-safe one-liners — **zero** `$CLAUDE_PROJECT_DIR/hooks/...` or `AI/hooks/...` paths:

**Tier 1 — Fail-CLOSED (safety/governance hooks):**
```sh
PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"; command -v myai >/dev/null 2>&1 || { m="BLOCKED: myai CLI not found — safety hook pre-tool/18-ai-notes-guard cannot run. Install/repair: npm i -g ai-management"; echo "$m"; echo "$m" >&2; exit 2; }; exec myai hook --fail-closed pre-tool/18-ai-notes-guard
```

**Tier 2 — Fail-OPEN (advisory/session/observability hooks):**
```sh
PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"; command -v myai >/dev/null 2>&1 || { echo "WARN: myai CLI not found — advisory hook session/00-project-identity skipped (install: npm i -g ai-management)" >&2; exit 0; }; exec myai hook --fail-open --timed session/00-project-identity
```

- Notice why Tier 1 prints the diagnostic to **both stdout and stderr**: per the 2026-08-31 `settings.kernel.json` incident, Claude Code sometimes hides stderr-only hook errors behind `"No stderr output"`. Emitting to both guarantees the operator and agent immediately see the exact reinstall command.
- `.codex/hooks.json` (where present) adopts the identical `myai hook` command shape.
- Repo-specific custom hooks (if a repository defines its own non-framework hook under its own repo path) are untouched by `json_merge.py`; only myAI framework entries are managed.

---

### 2.4 Failure Mode Policy (Missing / Broken / Outdated `myai`)

| Tier | Hooks | Missing `myai` on PATH | Hook/lib missing inside package | Exit code | Rationale |
|------|-------|------------------------|----------------------------------|-----------|-----------|
| **Tier 1: Fail-CLOSED** | `pre-tool/01-block-push-main`<br>`pre-tool/02-commit-msg-lint`<br>`pre-tool/03-secret-scan`<br>`pre-tool/04-protected-files`<br>`pre-tool/05-no-local-npm`<br>`pre-tool/16-block-workspace-gateway-deploy`<br>`pre-tool/18-ai-notes-guard` | Block tool call; print `BLOCKED: myai CLI not found — safety hook <name> cannot run. Install/repair: npm i -g ai-management` to stdout + stderr | Block tool call; print `BLOCKED: myai <ver> missing hook/lib for <name> — repair: npm i -g ai-management@latest && myai doctor` to stdout + stderr | **`2`** | Safety rails (no push to `main`, no secrets, no host npm, no AI notes in public/guarded-org repos, no workspace gateway deploy) must **never** fail open silently on a broken install. |
| **Tier 2: Fail-OPEN** | `pre-tool/06..10, 15, 17`<br>All `session/*`, `post-tool/*`, `stop/*`, `precompact/*`<br>`mail-live`, `swarm-worker-role`, `workstream-capture` | Print one `WARN: myai CLI not found — advisory hook <name> skipped (install: npm i -g ai-management)` line to stderr | Print one `WARN: myai <ver> missing advisory hook <name> (upgrade: npm i -g ai-management@latest)` line to stderr | **`0`** | Advisory banners, telemetry, timing, and reminders must never brick a session or prevent the operator from running read-only commands or repairing the install. |

**Why not fail-closed on *all* hooks?** If `SessionStart` or `PostToolUse` hooks failed closed, a missing `myai` binary would lock the session on startup before the operator could diagnose it; meanwhile `PreToolUse` safety hooks (`01–05`, `16`, `18`) only gate mutating commands (`Bash`, `Edit`, `Write`, GitHub MCP writes), so read-only inspection and `npm i -g ai-management` remain clear to diagnose and repair.

---

### 2.5 Versioning & Upgrade Contract

1. **Single source of version:** `<PKG_ROOT>/package.json` (`ai-management` semver, currently `0.10.1`). `myai hook` ships in **`0.11.0`** (minor bump — new CLI subcommand).
2. **Minimum-version stamp in settings:** Each shim-converged `.claude/settings.json` carries two metadata keys (ignored by Claude Code, checked by `myai doctor` and `SessionStart`):
   ```json
   "$myai_hooks_schema": 1,
   "$myai_min_version": "0.11.0"
   ```
3. **Version-mismatch detection:**
   - `SessionStart` (or `myai hook --version-check <min>`) compares `MYAI_PKG_VERSION` against `$myai_min_version` once per session. If installed `myai` is older, it emits a loud `WARN` naming both versions and the exact upgrade command (`npm i -g ai-management@latest`).
   - If a repo's settings reference a hook name added in a newer `ai-management` version that the local install lacks, Tier 1 fails closed (`exit 2`) naming both versions and the upgrade command; Tier 2 warns and exits `0`.
4. **Hook-name stability:**
   - Hook names in `.claude/settings.json` are a public contract once shimmed.
   - Adding a hook: minor bump; existing repos adopt it when `myai upgrade --shims` / `update_all.sh` runs.
   - Renaming or retiring a hook: keep an alias or no-op deprecation stub in `bin/myai.cjs` for at least one minor release so older `.claude/settings.json` files never break on `npm i -g ai-management@latest`.
5. **One upgrade updates every repo on the Mac:**
   - Running `npm i -g ai-management@latest` (or `myai upgrade`) on each Mac immediately brings every repo on that Mac onto the exact same hook + library revision — zero 35-repo fan-out needed for hook or lib bug fixes.
6. **Developing `ai-management` itself:**
   - Contributors working inside the `ai_management` repo use `npm link` (pointing global `myai` at their dev checkout) or explicit `MYAI_TEST_PKG_ROOT` in unit tests. `bin/myai.cjs` **never** auto-discovers `CLAUDE_PROJECT_DIR/AI/` or any hardcoded master path.

---

### 2.6 Transition of `scripts/update_all.sh` to Shim-Only (Step 3)

`scripts/update_all.sh` transitions from a file-copier to a thin shim-convergence orchestrator (backed by `myai upgrade --shims` so standalone external users share the exact same logic):

1. **Stop copying framework code:**
   - Remove all `cp` loops that copy `hooks/*`, `FRAMEWORK_LIBS` (`scripts/lib/*`), `scripts/*`, and framework configs into `<repo>/AI/`.
   - Remove the `FRAMEWORK_LIBS` propagation array completely once all repos run shims.
2. **Install shims only:**
   - Converge `<repo>/.claude/settings.json` (via `json_merge.py`, preserving repo-custom permissions and repo-custom hooks) so every framework hook entry uses the canonical `myai hook` one-liner (§2.3) and stamps `$myai_hooks_schema` / `$myai_min_version`.
   - Converge `<repo>/.codex/hooks.json` identically when present.
   - Replace `templates/settings.kernel.json`'s verbose inline `$MYAI_ROOT` shell snippet with the identical `myai hook --fail-closed` one-liner so greenfield (`myai init`) and existing repos share **one** settings template.
3. **Volatile runtime `.gitignore` hygiene (from operator repo commit `bf5479c` / `mail-8cdbe8ae`):**
   - Idempotently ensure every managed repo's `.gitignore` ignores volatile runtime files that hooks or legacy scripts may touch:
     - `AI/state/.hook-timing.log*`
     - `AI/state/.session-metrics`
     - `AI/state/.telegram-active-host`
4. **Safe stale-copy cleanup (lossless):**
   - Maintain a manifest of sha256 hashes of framework-owned files previously copied into `<repo>/AI/hooks/` and `<repo>/AI/scripts/lib/` by older `update_all.sh` runs.
   - Delete a legacy copied file **ONLY** when its sha256 matches a known master revision (byte-identical to a framework copy).
   - Any locally modified file in `<repo>/AI/hooks/` or `<repo>/AI/scripts/lib/` is **never deleted** — it is left untouched and printed as `WARN: modified legacy copy kept (<path>)`.
   - Empty `AI/hooks/` and `AI/scripts/lib/` directories are pruned (`rmdir`) once all identical copies inside them are removed.
5. **Dry-run & scoped rollout gate:**
   - `update_all.sh --dry-run` reports exact shim updates, `.gitignore` additions, identical copies to prune, and modified copies to keep, without writing.
   - Supports `TRACKING_FILE` scoping so pilot repos (`skyscrawl`, `plank`) can be converted and verified before fleet-wide execution.

---

### 2.7 Phased Rollout Plan

| Phase | Swarm Step | Deliverable & Gate |
|-------|------------|--------------------|
| **Phase 0** *(done)* | Pre-swarm hotfix | `ai_notes.sh` added to `FRAMEWORK_LIBS` + PR #784 bash-3.2 fix — stops immediate `skyscrawl`/`plank` breakage. |
| **Phase 1** *(this ADR)* | Step 1 (`task-bb2e95ba`) | Merge ADR-041 into `test`; unlocks steps 2–5. |
| **Phase 2** | Step 2 (`task-9b27e4b8`) | Implement `myai hook` fast-path in `bin/myai.cjs`, `scripts/lib/framework_resolve.sh`, ship missing hook configs in `package.json`, switch all hooks to resolve libs/configs strictly from `$MYAI_PKG_ROOT`, add `/bin/bash` (3.2) unit tests + `shellcheck`, update `templates/settings.kernel.json`. Install/link `ai-management@0.11.0` on **both Macs** (office and home) before Phase 3. |
| **Phase 3** | Step 3 (`task-6a2e4877`) | Convert `update_all.sh` to shim-only + volatile `.gitignore` + byte-identical stale-copy cleanup (delegated to `myai upgrade --shims`). Run `--dry-run` across `config/managed_repos.txt`, then apply via `TRACKING_FILE` to **`skyscrawl` + `plank`** first, verify zero hook-18 errors, then roll out to the rest of the fleet. |
| **Phase 4** | Step 4 (`task-4b28f1aa`) | Upgrade `scripts/health_check.sh` and `myai doctor` with static shim checks + headless PreToolUse dry-run probes (§2.8). Verify on `skyscrawl` and `plank`. |
| **Phase 5** | Step 5 (`task-3480ec42`) | Update `documentation/AI_RULES.md`, `documentation/RUNBOOK.md` (new mode for missing `myai` / unresolvable hook with copy-pasteable fix), and `hooks/README.md`. |

---

### 2.8 Verification: How `health_check.sh` and `myai doctor` Prove It (Step 4)

A repo passes the one-source-hooks gate **only** when all four checks pass (headless, zero network/LLM calls):

1. **Package & minimal-PATH check (`myai doctor` + `health_check.sh`):**
   - Run with minimal non-interactive `PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"` (simulating Claude Code's hook subshell).
   - Verify `command -v myai` resolves, `myai hook --list` exits `0`, and `MYAI_PKG_VERSION >= $myai_min_version` from `.claude/settings.json`.
   - Verify every `<name>` referenced in `.claude/settings.json` (and `.codex/hooks.json` if present) exists in `<PKG_ROOT>/hooks/`.
2. **Static settings audit (upgrade of `check_hook_paths` in `scripts/health_check.sh`):**
   - **FAIL** if any framework hook command still references `./hooks/`, `AI/hooks/`, `$CLAUDE_PROJECT_DIR/AI/hooks/`, `$CLAUDE_PROJECT_DIR/hooks/`, or any hardcoded master-checkout path.
   - **FAIL** if any Tier 1 safety hook (`01–05`, `16`, `18`) lacks `--fail-closed` or its `exit 2` missing-CLI guard.
   - **PASS** when all framework entries use the canonical PATH-safe `myai hook` shim.
3. **Live headless dry-run probe per managed repo (`health_check.sh` + `myai doctor`):**
   - For each managed repo (and explicitly verified on `skyscrawl` and `plank`), `cd` into the repo and invoke every configured `PreToolUse` hook (`01–05`, `16`, `18`) through `myai hook` under `/bin/bash` with a benign synthetic stdin payload:
     ```json
     {"tool_name":"Bash","tool_input":{"command":"git status"}}
     ```
   - **FAIL** if any hook exits non-zero, prints `cannot find`, `No such file`, `command not found`, or any bash-3.2 syntax error.
   - **Negative test (unit suite + `myai doctor --strict`):** invoke a Tier 1 shim with `PATH=/usr/bin:/bin` (no `myai`) and assert exit `2` + reinstall command on stdout & stderr; invoke a Tier 2 shim the same way and assert exit `0` + `WARN:` on stderr.
4. **Legacy copy & `.gitignore` check:**
   - **WARN** (upgrading to **FAIL** after Phase 3 fleet rollout completes) if `<repo>/AI/hooks/` or `<repo>/AI/scripts/lib/` still contains framework copies.
   - **FAIL** if `AI/state/.hook-timing.log*`, `AI/state/.session-metrics`, or `AI/state/.telegram-active-host` are tracked by git in any managed repo.

---

## 3. Alternatives Considered

| Option | Verdict | Why rejected / chosen |
|--------|---------|------------------------|
| **A. Keep per-repo `AI/` copies + expand `FRAMEWORK_LIBS`** | Rejected | Fragile manual list (`ci_check_map.sh`, `ai_notes.sh` both broke the fleet); requires 35-repo fan-out for every bug fix; violates operator 2026-11-24 ruling. |
| **B. Package first, fall back to master `AI/` checkout** | Rejected | Violates operator 2026-11-24 ruling ("no master-checkout path"); breaks on standalone external installs and creates subtle split-brain when master `test` differs from installed `myai`. |
| **C. Inline `$(myai root)` shell boilerplate in every `.claude/settings.json` entry** (like current `templates/settings.kernel.json`) | Rejected | Duplicates ~450 chars of fragile resolution shell code across ~60 hook entries per repo; hard to evolve versioning, `--timed`, or aliases. |
| **D. `myai hook <name>` fast-path shim in `bin/myai.cjs` + `framework_resolve.sh` inside package** | **Chosen** | Single source of truth inside the installed `ai-management` package; compact, uniform `.claude/settings.json` entries; strict fail-closed/fail-open tiers; works identically for internal fleet and external npm users; one `npm i -g ai-management@latest` updates every repo on a machine. |

---

## 4. Consequences & Risks

- **Positive:**
  - Permanently eliminates hook/library sync skew (the `skyscrawl`/`plank` failure class).
  - Eliminates per-repo `AI/hooks/` and `AI/scripts/lib/` copies and stops volatile runtime file leaks.
  - Unifies greenfield (`templates/settings.kernel.json`) and managed repos onto one hook invocation mechanism.
  - One `npm i -g ai-management@latest` updates every repo on a Mac instantaneously.
- **Risks & Mitigations:**
  - **Node startup latency per hook (~15–25 ms):** mitigated by fast-pathing `argv[2] === 'hook'` before `commander` in `bin/myai.cjs`. Measured in step 2 against the 20 s `SessionStart` budget.
  - **Stale global `myai` on one of the two Macs (office vs home):** mitigated by `$myai_min_version` check at `SessionStart`/`myai doctor`, and `morning_boot.sh` / `new_mac_setup.sh` verifying the installed `ai-management` version.
  - **Containerized / CI environments without global `myai`:** CI runners that run Claude sessions already install `ai-management`; non-agent CI jobs do not trigger Claude Code hooks.
  - **Missing config files in npm tarball:** mitigated by explicitly adding framework configs to `package.json` `"files"` in step 2 and verifying `npm pack --dry-run` + `scripts/publish_guard.sh` in CI.

---

## 5. Acceptance Criteria for Downstream Swarm Steps

- **Step 2 (`task-9b27e4b8`):** `myai hook` fast-path + `--timed` + `--fail-closed`/`--fail-open` + `--list` + `--version-check` implemented in `bin/myai.cjs`; `scripts/lib/framework_resolve.sh` implemented; all hooks switched with zero `AI/` or master-checkout fallback paths; `package.json` `"files"` updated; `/bin/bash` (3.2) unit tests + `shellcheck` green.
- **Step 3 (`task-6a2e4877`):** `update_all.sh` stops copying hooks/libs, installs `myai hook` shims, adds volatile runtime `.gitignore` entries, and safely prunes byte-identical legacy copies; verified dry-run fleet-wide and applied to `skyscrawl` + `plank` first.
- **Step 4 (`task-4b28f1aa`):** `health_check.sh` and `myai doctor` enforce all four verification gates (§2.8) and pass cleanly on `skyscrawl` and `plank`.
- **Step 5 (`task-3480ec42`):** `documentation/AI_RULES.md`, `documentation/RUNBOOK.md`, and `hooks/README.md` updated to document the installed-package one-source model and missing-`myai` repair runbook mode.
