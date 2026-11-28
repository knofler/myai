# Claude Code & Codex Hooks

> Automated hooks that fire during agent sessions, configured via thin `myai hook` shims in `.claude/settings.json` and `.codex/hooks.json` (**ADR-041**).

## Single-Source Execution Model (ADR-041)

Every repository runs its hooks and hook libraries **exclusively from the globally installed `ai-management` (`myai`) npm package** — zero per-repo `AI/` hook copies and zero fallback to a master checkout path (`AI_RULES.md` §24).

- **Dispatcher:** `myai hook [--timed] [--fail-closed|--fail-open] <name> [-- args...]` (`bin/myai.cjs`)
  - Resolves `<name>` strictly under `<pkg>/hooks/` (plus allowlisted aliases such as `notify-telegram`) with a path-traversal guard.
  - Exports `MYAI_PKG_ROOT`, `MYAI_PKG_VERSION`, `MYAI_HOOKS_DIR`, `MYAI_LIB_DIR`, `MYAI_SCRIPTS_DIR`, and `MYAI_CONFIG_DIR` to the child process while keeping `cwd` at the target repository.
  - `--timed` wraps execution in `hooks/hook_share/timing/timed_hook.sh`.
  - `--list` prints every hook shipped in the installed package; `--version-check <min>` validates the installed semver.
- **Library resolution inside hooks:** Hooks source `scripts/lib/framework_resolve.sh` (`fw_pkg_root`, `fw_lib`, `fw_script`, `fw_config`) to locate helper libraries, scripts, and default configs inside the installed package.
- **Fail-closed vs. fail-open tiers:**
  - **Tier 1 — Fail-CLOSED (`--fail-closed`, `exit 2`):** `pre-tool/01-block-push-main.sh`, `02-commit-msg-lint.sh`, `03-secret-scan.sh`, `04-protected-files.sh`, `05-no-local-npm.sh`, `16-block-workspace-gateway-deploy.sh`, `18-ai-notes-guard.sh`. Missing `myai` or a missing required library prints reinstall guidance (`npm i -g ai-management@latest && myai doctor`) to both stdout and stderr and blocks the tool (`exit 2`).
  - **Tier 2 — Fail-OPEN (`--fail-open`, `exit 0`):** All SessionStart, PostToolUse, UserPromptSubmit, Notification, Stop, PreCompact, and advisory PreToolUse hooks. Missing `myai` emits a one-line `WARN:` to stderr and exits `0`.
- **Health & diagnostics:** `myai doctor` and `scripts/health_check.sh` fail when any hook cannot resolve against the installed package or fails a headless PreToolUse dry-run probe. See `documentation/RUNBOOK.md` §14 for recovery.

## Directory Structure

```
hooks/
  session/     ← SessionStart: runs when a session begins (timed via --timed)
  pre-tool/    ← PreToolUse: runs before tool execution (exit 2 = BLOCK)
  post-tool/   ← PostToolUse: runs after tool succeeds
  stop/        ← Stop: runs when the agent finishes responding
  precompact/  ← PreCompact: runs before context compaction
  hook_share/  ← Shared timing/budget wrappers shipped in the package
```

## Hook Catalog

### Session Start (9 hooks)

| # | Script | Purpose | Timeout |
|---|--------|---------|---------|
| 1 | `01-machine-switch.sh` | Detect hostname change, warn about stale Docker | 5s |
| 2 | `02-dropbox-conflicts.sh` | Scan for Dropbox conflict files | 10s |
| 3 | `03-docker-health.sh` | Verify Docker daemon + containers healthy | 15s |
| 4 | `04-atlas-connectivity.sh` | Test MongoDB Atlas connection, show collection stats | 10s |
| 5 | `05-copilot-status.sh` | Check GitHub Copilot CLI extension | 5s |
| 6 | `06-aws-auth.sh` | Verify AWS CLI credentials (`sts get-caller-identity`) | 8s |
| 7 | `07-azure-auth.sh` | Verify Azure CLI login (`az account show`) | 8s |
| 8 | `11-yolo-status.sh` | Check YOLO mode state — show active/expired/inactive | 3s |
| 9 | `12-usage-guard-init.sh` | Initialize session usage metrics (time + action tracking) | 3s |

### Pre-Tool Use (10 hooks)

These run before Bash/Edit/Write tools. Exit code 2 = **BLOCK** the action.

| # | Script | Purpose | Blocks? | Timeout |
|---|--------|---------|---------|---------|
| 1 | `01-block-push-main.sh` | Prevent direct `git push` to main/master | Yes | 3s |
| 2 | `02-commit-msg-lint.sh` | Warn on non-conventional commit messages | Warn | 3s |
| 3 | `03-secret-scan.sh` | Block commits with API keys, passwords, PEM keys | Yes | 5s |
| 4 | `04-protected-files.sh` | Block deletion of STATE.md, CLAUDE.md, etc. | Yes | 3s |
| 5 | `05-no-local-npm.sh` | Block bare npm/npx/node — must use Docker | Yes | 3s |
| 6 | `06-terraform-plan-guard.sh` | Warn if `terraform apply` without prior plan | Warn | 3s |
| 7 | `07-terraform-state-lock.sh` | Warn if terraform state is locked | Warn | 3s |
| 8 | `08-iac-validate.sh` | Validate CFN/Bicep/CDK templates before deploy | Yes | 10s |
| 9 | `09-cloud-cost-guard.sh` | Warn about expensive AWS/Azure resource creation | Warn | 3s |
| 10 | `10-usage-guard.sh` | Track session capacity — warn 80/90%, block at 95% | Yes (95%) | 3s |
| 18 | `18-ai-notes-guard.sh` | **HARD RULE (AI_RULES §22).** Block `git add`/`commit`/`push` and `gh pr create` that would publish AI notes (`AI/**`, `AI_AGENT_HANDOFF.md`, `AI/state/STATE.md`, `/schedule.json`, `.claude/settings.local.json`, `.claude/scheduled_tasks.lock`) in a public or guarded-org repo. This includes wrapped commands (`bash -c`, `sh -c`, `eval`, `$( … )`, pipes or heredocs into a shell, `xargs`, git aliases), `git update-index --add`, every pushed ref, `gh api` content writes, and MCP `push_files`/`create_or_update_file` (matcher `mcp__.*__(push_files\|create_or_update_file)\|mcp__docker__mcp-exec`). It fails closed when a wrapped command can't be seen. Removals and `.gitignore` edits are allowed. Override: operator only, `AI_NOTES_OVERRIDE=<repo>:<reason>`, logged + mailed | Yes | 15s |

### Post-Tool Use (5 hooks)

| # | Script | Purpose | Trigger | Timeout |
|---|--------|---------|---------|---------|
| 1 | `01-tsc-on-commit.sh` | Run TypeScript check after git commit | `git commit` | 60s |
| 2 | `02-vercel-status.sh` | Check Vercel deployment after push | `git push` | 10s |
| 3 | `03-render-health.sh` | Check Render service health after push | `git push` | 10s |
| 4 | `04-gh-actions-status.sh` | Check GitHub Actions CI status after push | `git push` | 10s |
| 5 | `05-framework-sync-reminder.sh` | Remind to run update_all.sh after framework edits | Edit/Write | 3s |

### Stop (1 hook)

| # | Script | Purpose | Timeout |
|---|--------|---------|---------|
| 1 | `01-state-save-reminder.sh` | Remind to update STATE.md if stale (>30min) | 5s |

## How Hooks Work

- **SessionStart**: All 9 session hooks run on every new session
- **PreToolUse**: Hooks receive JSON on stdin with `tool_name` and `tool_input`
  - Exit 0 = allow, Exit 2 = block the action
- **PostToolUse**: Same stdin format, runs after tool succeeds
- **Stop**: Fires when Claude finishes a response

## Adding New Hooks

1. Create the script in the appropriate `hooks/` subdirectory (`chmod +x hooks/<category>/<script>.sh`).
2. Source framework libraries exclusively via `scripts/lib/framework_resolve.sh` (`fw_lib`, `fw_script`, `fw_config`) — never fall back to `AI/scripts/lib/`.
3. If the hook hard-requires a library, declare `# requires-lib: <file>` and verify `bash scripts/update_all.sh --check-hook-libs` passes (confirming the library ships in `package.json` `"files"`).
4. Register a `myai hook` shim (`--fail-closed` for safety rails, `--fail-open` for advisory hooks) in `.claude/settings.json` (and `.codex/hooks.json` if applicable).
5. Verify with `scripts/tests/test_myai_hook_shim.sh`, `scripts/tests/test_health_hook_resolution.sh`, and `myai doctor`.

## Cloud/IaC Coverage

| Platform | Hooks |
|----------|-------|
| **AWS** | Auth check, CloudFormation validate, CDK synth guard, cost warning |
| **Azure** | Auth check, Bicep validate, cost warning |
| **Terraform** | Plan guard, state lock check, cost estimate |
| **Pulumi** | Preview check before `pulumi up --yes` |
| **Vercel** | Deployment status after push |
| **Render** | Service health after push |
| **MongoDB Atlas** | Connectivity + collection stats |
| **GitHub Actions** | CI workflow status after push |
| **GitHub Copilot** | Extension status check |
