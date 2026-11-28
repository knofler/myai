import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { resolve } from 'node:path';
import { getConfig } from '../shared/config.js';
import { searchVectors, storeVector, getVectorCount, recallSession } from '../memory/vector-store.js';
import { indexMasterRepo, indexAllRepos, indexBrainNamespace } from '../memory/indexer.js';
import { createChildLogger } from '../shared/logger.js';
import { recordUsage, summarizeUsage } from '../shared/usage-store.js';
import { randomUUID } from 'node:crypto';
import { loadAgents, loadSkills } from '../agents/loader.js';
import { createTask, updateTask, listTasksPage, nextTask, countTasks, claimTask, failTask, reapStaleLeases } from '../tasks/task-store.js';
import { bulkTaskOperations, BulkValidationError, MAX_BULK_OPS } from '../tasks/bulk-operations.js';
import type { BulkTaskOperation } from '../tasks/bulk-operations.js';
import { saveArtifact, listArtifacts } from '../tasks/artifact-store.js';
import { recordJobHistory, searchJobHistory, JOB_HISTORY_STATUSES } from '../tasks/job-history-store.js';
import type { JobHistoryStatus } from '../shared/db.js';
import { runInlineCycle, inlineQuotaUsage, INLINE_OPERATIONS } from '../tasks/inline-executor.js';
import { acquireLease, heartbeatLease, releaseLease, listLeases, listLeaseHistory } from '../tasks/runner-lease-store.js';
import { acquireKeyedLease, heartbeatKeyedLease, releaseKeyedLease, listKeyedLeases, KeyedLeaseValidationError } from '../tasks/keyed-lease-store.js';
import { recordAccountUsage, getAccountUsageStatus, AccountUsageValidationError } from '../tasks/account-usage-store.js';
import { getBacklogCursor, setBacklogCursor, getConfirmedTitles, addConfirmedTitles } from '../tasks/runner-backlog-cursor-store.js';
import { recordHeartbeat, getRunnerLiveness } from '../tasks/runner-heartbeat-store.js';
import { getWorkerLaneStatus } from '../tasks/worker-lane-status.js';
import { enterFleetMaintenance, exitFleetMaintenance, getFleetMaintenanceStatus } from '../tasks/fleet-maintenance-store.js';
import { listRepoPaths, listReposUnified, listTenantRoster, getRepoStatus, prioritizeRepos, scanDirectory } from '../repos/repo-registry.js';
import { upsertRepo } from '../repos/repo-store.js';
import {
  buildCodeGraph, computePrImpact, resolveChangedFiles, triagePrs,
  getNeighbors, shortestPath, resolveGraphNode, ALL_EDGE_TYPES,
} from '../repos/code-graph.js';
import type { PrTriageInput, EdgeType } from '../repos/code-graph.js';
import { getBanditStats } from '../repos/bandit-stats.js';
import { getRouterTrainReadiness } from '../repos/router-train-readiness.js';
import { upsertRepoCard, listRepoCards } from '../repos/app-card-store.js';
import type { RepoCardLevel } from '../repos/app-card-store.js';
import { createNewApp } from '../repos/new-app.js';
import {
  listConnectors,
  upsertConnector,
  setConnectorEnabled,
  removeConnector,
  seedDefaultConnectors,
  buildMcpConfig,
} from '../repos/connector-store.js';
import type { ConnectorTransport } from '../repos/connector-bundle.js';
import { setPlan, listPlanPage } from '../repos/plan-store.js';
import type { PlanDayInput } from '../repos/plan-store.js';
import { writeHandoff, listLatestHandoffs } from '../repos/handoff-store.js';
import { brainHeadline, readHandoffReconciled, toStamp, waitForFreshSecond } from '../repos/handoff-reconcile.js';
import { exportSession, importSession, recallSessionContext } from '../core/session-manager.js';
import type { SessionExport } from '../core/session-manager.js';
import { buildBootBundle } from './context-bundle.js';
import {
  startFleetRun, updateFleetRepo, finishFleetRun, getFleetRun, latestFleetRun, listFleetRuns,
} from '../repos/fleet-run-store.js';
import type { FleetRepoInput, FleetRepoPatch, FleetRepoActionStatus } from '../repos/fleet-run-store.js';
import { complete as llmComplete, isConfigured as isLlmConfigured, getAllProviderHealth, getProviderHealth, resetProvider, enterMaintenance, exitMaintenance, assertKnownProvider, getRecentDroppedHops, getRecentRoutingDecisions } from '../llm/provider.js';
import {
  createSchedule,
  updateSchedule,
  getSchedule,
  listSchedules,
  recordRunResult,
  deleteSchedule,
} from '../scheduler/schedule-store.js';
import { computeNextRun, isValidCronExpr } from '../scheduler/scheduler.js';
import { seedDefaultSchedules } from '../scheduler/seed-schedules.js';
import {
  createRecurringTask, updateRecurringTask, getRecurringTask, listRecurringTasks, deleteRecurringTask,
} from '../tasks/recurring-task-store.js';
import type { RecurringOverlapPolicy } from '../shared/db.js';
import { runRecurringTaskSweep, fireRecurringTask } from '../scheduler/recurring-task-sweep.js';
import { runMorningSweep } from '../scheduler/morning-sweep.js';
import { runEveningSweep } from '../scheduler/evening-sweep.js';
import { runRetentionPurge } from '../core/data-retention.js';
import { runMrrSnapshotSweep } from '../analytics/mrr-snapshot-job.js';
import { runErasureSweep } from '../core/account-erasure.js';
import { runCancellationPurgeSweep, suspendTenant, reactivateTenant } from '../core/tenant-lifecycle.js';
import { runDispatchCycle } from '../scheduler/dispatch-worker.js';
import { getBudgetStatus, getBudgetBreakdown, getCostAttribution } from '../llm/budget-stats.js';
import { getBudgetCapSuggestions } from '../llm/budget-advisor.js';
import { recordBudgetUsage } from '../llm/budget-guard.js';
import { route as routeLlm, getRoutingConfig } from '../llm/router.js';
// Work-type routing enum (13 rows of plan/MULTI_PROVIDER_ORCHESTRATION.md §3) is
// inlined literally into the inputSchema enum fields below — scripts/build_docs.mjs
// evaluates TOOL_DEFINITIONS in an empty VM, so tool defs must be pure literals
// (no const references). Keep in sync with router.ts's WorkType union.
import { isConnected, getDbFailoverState } from '../shared/db.js';
import type { ArtifactKind, IVector, ScheduleKind, ScheduleStatus, TaskPriority, TaskSource, TaskStatus, TrashKind } from '../shared/db.js';
import { sendNotification, getNotificationHistory } from '../notifications/notifier.js';
import { sendMail, inboxFor, ackMail } from '../notifications/mailbox-store.js';
import { planSwarm, approveSwarm, stopSwarm, getSwarm, listSwarms, updateSwarmBudget } from '../tasks/swarm-store.js';
import type { SwarmChildInput } from '../tasks/swarm-store.js';
import { buildSwarmLive } from '../swarm/live-aggregate.js';
import { runSwarmAction } from '../swarm/operator-actions.js';
import { delegateWork, claimMailAsTask, completeMailTask } from '../tasks/delegate-store.js';
import type { DelegateInput } from '../tasks/delegate-store.js';
import { runHealthCheck, getLatestHealthCheckResult, getHealthAlertStatus } from '../monitoring/health-alerter.js';
import { recordContextServed, getContinuityStats, getUserSavings, estimateLegacyBootTokens } from '../monitoring/continuity-metrics.js';
import { recordActivation, getActivationFunnel, getActivationRollup, getSelfServeConversion, getHostedBrainConversion } from '../monitoring/activation-funnel.js';
import { getFunnelDropoff } from '../analytics/activation-cohorts.js';
import { recordToolLatency, getPerfStats } from '../monitoring/perf-metrics.js';
import { getSloAlertStatus, evaluateBreaches } from '../monitoring/slo-alerter.js';
import { getSyntheticCanaryStatus, getLatestCanaryResult, getCanaryHistory } from '../monitoring/synthetic-canary.js';
import { recordSpan, getSpans, getTraceIds, type SpanService, type SpanStatus } from '../tracing/tracer.js';
import { recordLog, getLogs, type LogService, type LogLevel } from '../monitoring/log-store.js';
import { performance } from 'node:perf_hooks';
import { type ToolContext, SYSTEM_CONTEXT, AuthError, stripTenantFromArgs } from '../core/tenant-context.js';
import { assertDeclaredCapability, assertToolCapability, assertToolVisibility, assertCapability, ctxHasCapability } from '../core/rbac.js';
import { verdictFor, tenantRepos, EntitlementError } from '../core/entitlements.js';
import { loadEntitlementSnapshot } from '../core/entitlement-service.js';
import { auditActorFromCtx } from '../core/audit-log.js';
import { getWorkstream, listWorkstreams, touchWorkstream, upsertWorkstream } from '../workstreams/store.js';
import { captureToolCall } from '../workstreams/capture.js';
import type { CaptureEvent, UpsertInput, WorkstreamStage } from '../workstreams/logic.js';
import { isOperatorKind, notifyOperator, OPERATOR_KINDS } from '../notifications/operator.js';
import { getPlanDoc, listPlanDocs, syncPlanFiles, upsertPlanDoc, type PlanDocInput, type SyncInput } from '../plans/store.js';
import type { PlanKind } from '../plans/logic.js';
import { trashTask, restoreTask, trashPlanDays, restorePlan, listTrash } from '../core/trash-bin.js';
import {
  brainBlame, brainExplore, brainInit, brainStatus, brainCheckout, brainDiff, brainLog, brainPop, brainRevert, brainStash,
  ideaBranch, isBrainRepo, observeAppend, pinAtom, resolveBrainDir, sessionMerge, sessionStart, unpinAtom, writeAtom,
  brainRemoteUrl, brainTransport, delegatedNote,
} from '../core/brain.js';
import type { AtomKind, BrainSection } from '../core/brain.js';
import { brainDelta, brainEnvFor, brainLookup, brainMainSha, brainManifest, distillAfterMergeWithDedup, headlineFor, reconcileMain, writeLastAnchor } from '../core/distill.js';
import { computeBrainHealth } from '../core/brain-health.js';
import { recordRecallEvent } from '../core/recall-telemetry.js';
import { computeRecallAnalytics } from '../core/recall-analytics.js';
import { brainEntity, brainTimeline } from '../core/entity.js';
import type { EntityKind } from '../core/entity.js';
import { brainCommunities } from '../core/community.js';
import { hostedBrainInfo, provisionHostedBrain, rotateHostedToken } from '../core/hosted-brain.js';
import { getStarterPack, listStarterPacks, publishStarterPack, seedBrainFromPack, seededStarterPacks, type StarterPackInput } from '../core/brain-templates.js';
import { federatedBrainSearch } from '../core/brain-search.js';
import {
  grantNamespaceAccess, listNamespaceGrants, readSharedNamespace, revokeNamespaceAccess, writeSharedNamespaceAtom,
} from '../core/namespace-share.js';
import type { NamespaceGrantLevel } from '../core/namespace-share.js';
import { publishSubmission } from '../marketplace/publish.js';
import { searchListings, installListing } from '../marketplace/marketplace-store.js';
import { registerPluginTool, listPluginTools, removePluginTool } from './plugin-tools.js';
import { scheduleTargetAllowed, scheduleToolName } from '../scheduler/schedule-auth.js';
import { assertTenantRepoPath } from '../repos/tenant-repo-path.js';

const log = createChildLogger({ module: 'mcp-tools' });

// ── Tool Definitions (MCP schema) ─────────────────────────

export interface McpToolDef {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export const TOOL_DEFINITIONS: McpToolDef[] = [
  // ── MEMORY / RAG ──────────────────────────────────────
  {
    name: 'memory_search',
    description: 'Search the RAG memory for relevant context. Returns semantically similar chunks from state files, handoff notes, commit messages, PR descriptions, and SONA patterns across all managed repos.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Natural language search query' },
        repo: { type: 'string', description: 'Filter to a specific repo name (optional)' },
        source: { type: 'string', enum: ['state', 'handoff', 'commit', 'pr', 'pattern', 'bug', 'code', 'feature', 'archive', 'brain'], description: 'Filter by source type (optional)' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Filter by tags (optional)' },
        limit: { type: 'number', description: 'Max results (default 10)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'recall_session',
    description: 'Recall past work sessions by semantic similarity. Searches the session corpus (STATE.md session blocks, handoff notes, and archived sessions) and returns the most relevant blocks ranked by similarity. Use to answer "what did we do for PR #99?", "when did we ship Phase 5b?", or "what was the fix for the update_all.sh bug?" without grepping the archive. Filter by repo or restrict to recent work with `since`.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Natural language query about past work, e.g. "the update_all.sh overlay-merge bug"' },
        k: { type: 'number', description: 'Number of session blocks to return (default 5)' },
        since: { type: 'string', description: 'ISO date (YYYY-MM-DD) — only recall sessions on or after this date (optional)' },
        repo: { type: 'string', description: 'Filter to a specific repo name (optional)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'memory_store',
    description: 'Store a new text chunk in the RAG memory with automatic embedding. Deduplicates by content hash.',
    inputSchema: {
      type: 'object',
      properties: {
        content: { type: 'string', description: 'Text content to embed and store' },
        repo: { type: 'string', description: 'Repo this content belongs to' },
        source: { type: 'string', enum: ['state', 'handoff', 'commit', 'pr', 'pattern', 'bug', 'code', 'feature', 'archive'], description: 'Source type' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Tags for filtering' },
        sessionId: { type: 'string', description: 'Session identifier' },
      },
      required: ['content', 'repo', 'source'],
    },
  },
  {
    name: 'memory_context',
    description: 'Assemble a pre-built context block for a repo: top recent state chunks + handoff + related patterns. Returns a ready-to-inject markdown block.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repo name' },
        query: { type: 'string', description: 'Optional focus query to bias retrieval' },
        limit: { type: 'number', description: 'Max chunks per source (default 5)' },
      },
      required: ['repo'],
    },
  },
  {
    name: 'memory_stats',
    description: 'Get vector count statistics by repo and source type.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Filter to a specific repo (optional)' },
      },
    },
  },
  {
    name: 'memory_reindex',
    description: 'Re-embed and upsert vectors for STATE.md, AI_AGENT_HANDOFF.md, state/archive/*.md, and brain session atoms (repos/<ns>/sessions/*.md in the brain store — recent sessions that have not yet rotated into state/archive/). brain_merge already embeds touched namespaces automatically; this is the full-sweep catch-up. Idempotent via content-hash dedup (plus cross-source session-date dedup between brain and archive). Master repo only by default; pass scope=all to also index every managed repo.',
    inputSchema: {
      type: 'object',
      properties: {
        scope: { type: 'string', enum: ['master', 'all'], description: 'master = this repo only (default), all = master + every managed repo' },
      },
    },
  },
  // ── STATE ─────────────────────────────────────────────
  {
    name: 'state_read',
    description: 'Read STATE.md or AI_AGENT_HANDOFF.md for a repo. Returns raw file content.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repo name (reads from master repo if omitted)' },
        file: { type: 'string', enum: ['state', 'handoff'], description: 'Which file to read (default: state)' },
      },
    },
  },
  {
    name: 'state_update',
    description: 'Replace or append a section in STATE.md or AI_AGENT_HANDOFF.md. Section is identified by a markdown heading (e.g. "## 3. Blockers"). If the heading does not exist, content is appended to the file.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repo name (master repo if omitted)' },
        file: { type: 'string', enum: ['state', 'handoff'], description: 'Target file (default: state)' },
        heading: { type: 'string', description: 'Markdown heading that starts the section (include ##/### and text). Omit to append to end of file.' },
        content: { type: 'string', description: 'New section body (without the heading line). Heading is preserved or appended.' },
        mode: { type: 'string', enum: ['replace', 'append'], description: 'replace = overwrite section body, append = add after existing body (default: replace)' },
      },
      required: ['content'],
    },
  },
  // ── TASKS ─────────────────────────────────────────────
  {
    name: 'tasks_list',
    description: 'List tasks in the queue. Filter by repo, status, priority, or assigned agent. Sorted by priority then creation time (taskId as tiebreaker). Bounded to `limit` rows (default 50); when more rows exist past this page, the response carries a `nextCursor` — pass it back as `cursor` to fetch the next page. Omitting `cursor` always starts from the beginning, so existing callers are unaffected.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Filter by repo (optional)' },
        status: { type: 'string', enum: ['pending', 'working', 'review', 'done', 'blocked', 'paused', 'dead_letter'], description: 'Filter by status (optional)' },
        priority: { type: 'string', enum: ['P0', 'P1', 'P2', 'P3'], description: 'Filter by priority (optional)' },
        assignedAgent: { type: 'string', description: 'Filter by assigned agent (optional)' },
        limit: { type: 'number', description: 'Max results per page (default 50)' },
        cursor: { type: 'string', description: 'Opaque pagination cursor from a prior response\'s nextCursor (optional — omit for the first page)' },
      },
    },
  },
  {
    name: 'tasks_create',
    description: 'Create a new task in the queue. Returns the created task with assigned ID.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Target repo name' },
        title: { type: 'string', description: 'Task title' },
        description: { type: 'string', description: 'Task details (optional)' },
        priority: { type: 'string', enum: ['P0', 'P1', 'P2', 'P3'], description: 'Priority (default P2)' },
        assignedAgent: { type: 'string', description: 'Specialist agent to assign (optional)' },
        recommendedModel: { type: 'string', description: 'Recommended model for this task, e.g. claude-fable-5, claude-sonnet-4-6 (optional)' },
        jobClass: { type: 'string', description: 'Doorway API lane job class (review|audit|writer|digest|overflow). Set → the runner bills the API-credit pool under this class (API_CREDIT_JOB_CLASS). Optional.' },
        recommendedModelPreference: { type: 'boolean', description: 'true: recommendedModel is a demotable PREFERENCE (e.g. backlog/queue_topup auto-seeding) the runner policy may demote to the free local tier for mechanical docs/summarize/triage work. Omit/false: an absolute pin, always honored (default, unchanged behavior) — task-972913b7.' },
        source: { type: 'string', enum: ['manual', 'connect-hub', 'auto-detected', 'scheduler', 'telegram'], description: 'Where it originated (default: manual)' },
        sourceId: { type: 'string', description: 'External ref ID (e.g. bug-123)' },
        notes: { type: 'string', description: 'Additional notes (optional)' },
        dependsOn: { type: 'array', items: { type: 'string' }, description: 'Upstream taskIds this task waits on (DAG scheduling): tasks_claim skips the task until every upstream is status done. Upstreams must exist — unknown IDs are rejected. Use for ordered multi-step plans, e.g. migrate-DB task first, build-UI task dependsOn it.' },
      },
      required: ['repo', 'title'],
    },
  },
  {
    name: 'tasks_update',
    description: 'Update a task by ID: re-point repo, change status, priority, assigned agent, PR URL, notes, telegram message ID. Automatically sets startedAt when moving to working, completedAt when moving to done/blocked. BULK-BLOCK GUARD: a pending→blocked transition without supersededBy or operatorAuthorized is only allowed up to a per-repo burst threshold (default 5 per 15min, see bulk-block-guard.ts) — past that it is rejected and an alert fires, so a runaway process cannot silently mass-block a repo\'s curated pending queue.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'Task ID to update' },
        repo: { type: 'string', description: 'Re-point a misfiled task to a different repo (e.g. old-name → new-name). Empty/whitespace is ignored.' },
        status: { type: 'string', enum: ['pending', 'working', 'review', 'done', 'blocked', 'paused', 'dead_letter'], description: 'Setting pending on a blocked/dead_letter task replays it — clears the retry ledger for a fresh attempt chain.' },
        priority: { type: 'string', enum: ['P0', 'P1', 'P2', 'P3'] },
        assignedAgent: { type: 'string' },
        recommendedModel: { type: 'string' },
        jobClass: { type: 'string', description: 'See tasks_create. Empty string clears it.' },
        recommendedModelPreference: { type: 'boolean', description: 'See tasks_create — true marks recommendedModel demotable, not an absolute pin.' },
        prUrl: { type: 'string' },
        notes: { type: 'string' },
        telegramMessageId: { type: 'number' },
        routedProfile: { type: 'string', description: 'Router audit trail: the capacity pool the runner actually routed this task to (e.g. claude-work, claude-fable), stamped at claim time' },
        routedModel: { type: 'string', description: 'Router audit trail: the model the runner actually routed this task to (e.g. claude-sonnet-5, claude-opus-4-8), stamped at claim time' },
        routedComplexity: { type: 'string', description: 'Router audit trail: the route_complexity classification (trivial|standard|complex) used for this task, stamped at claim time' },
        executionLane: { type: 'string', enum: ['claude', 'agentic-fallback', 'api-credit'], description: 'Which backend actually executed this run — the normal Claude CLI chain, the non-Claude agentic FALLBACK lane (DeepSeek/Kimi, scripts/lib/openai_agent.py), or the API-credit doorway lane (API_CREDIT_JOB_CLASS job classes). Stamped by the runner at review close-off, once settled.' },
        executionProvider: { type: 'string', description: 'Vendor label for executionLane (e.g. anthropic, deepseek, kimi), stamped alongside executionLane.' },
        workType: { type: 'string', enum: ['agentic-interactive', 'agentic-autonomous', 'frontend', 'backend', 'docs', 'chat', 'research', 'code-review', 'architecture', 'database', 'security', 'data-embeddings', 'summarize-extract'], description: 'Work-type routing stamp: the declared work-type hint (plan/MULTI_PROVIDER_ORCHESTRATION.md §3) this task was routed under, stamped at claim time.' },
        workTypeTier: { type: 'string', description: 'Work-type routing stamp: the primary tier WORK_TYPE_TIER_MAP resolved workType to (e.g. standard, budget, premium), stamped at claim time.' },
        workTypeFailoverHop: { type: 'string', description: 'Work-type routing stamp: the documented first-hop failover for workType — a model (same-provider hop, router.ts escalateTo) or a provider (cross-provider hop, spliced into the chain) — stamped at claim time.' },
        supersededBy: { type: 'string', description: 'Explicit supersession record: taskId of the task that replaces this one. Authorizes a pending→blocked transition past the bulk-block guard threshold.' },
        operatorAuthorized: { type: 'boolean', description: 'Explicit human-consented authorization for a bulk block, in lieu of supersededBy. Never set true from an automated caller.' },
        routeExhausted: { type: 'boolean', description: 'Set true alongside status:pending by route_task_model\'s exhaustion-defer branch (every pool out of headroom for this claimed task). Tracked as a CONSECUTIVE-defer counter (monitoring/task-defer-alerter.ts) that fires its own starvation alert past a threshold; set false (or omit) on a normal working re-stamp to reset the streak.' },
        noopDispatch: { type: 'boolean', description: 'RUNNER: repeat-dispatch WARN — set true alongside a review-flip when the commits this fire pushed touched only docs/state paths (no real code change). Tracked as a CONSECUTIVE no-op-dispatch counter (monitoring/task-noop-dispatch-alerter.ts) that WARNs in the runner log past a threshold; set false (or omit) when this fire\'s commits touched real code, resetting the streak.' },
        pacingDefer: { type: 'boolean', description: 'RUNNER: set true alongside status:pending when a POST-CLAIM pacing/routing gate releases a claimed task back to the queue BEFORE it ever routed (reserve-floor restriction on a non-trivial pick, predictive budget gate). Bumps pacingDeferCount so the claim→release churn is queryable (task-d85ea318, the 24:1 claims-vs-executions ratio). Pair with deferSeconds to back off the re-claim. Reset by a normal working re-stamp.' },
        deferSeconds: { type: 'number', description: 'RUNNER: when releasing a claimed task back to status:pending for a pacing/routing reason, push nextRetryAt out this many seconds so the SAME head-of-queue task is not re-claimed on the very next fire (the loop behind the churn). Only honoured with status:pending; clamped to [0, 6h].' },
        dependsOn: { type: 'array', items: { type: 'string' }, description: 'REPLACE the task\'s upstream dependency list (DAG scheduling). Validated: upstreams must exist and the edit must not create a cycle (rejected otherwise). Empty array clears all dependencies — the operator escape hatch for a broken graph.' },
        outputTokens: { type: 'number', description: 'This fire\'s actual output-token spend (e.g. cli_task_runner.sh\'s SESS_TOK/AC_TOK session-token delta). Added onto the task\'s running outputTokens total. When the task carries a swarmId, the same delta is applied to the owning swarm\'s cumulative spend and checked against guardrails.checkTokenBudget — meeting the budget pauses the whole swarm and mails the operator (SWARM_MESSAGING P5).' },
      },
      required: ['taskId'],
    },
  },
  {
    name: 'tasks_next',
    description: 'Get the highest-priority pending task (P0 first, then oldest). Optionally filter by repo.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Optional repo filter' },
      },
    },
  },
  {
    name: 'tasks_claim',
    description: 'Atomically claim the highest-priority pending task (P0 first, then oldest), flipping it pending→working in a single findOneAndUpdate. Cross-machine safe: when two runners fire concurrently against the same queue, exactly one wins each task — no double-pick. Sets claimedBy/claimedAt/leaseUntil for stale-runner reclaim. DAG scheduling: a task with dependsOn is skipped until every upstream task is status done — this applies to explicit taskId claims too (dependency order is correctness, not pacing). Host-aware claiming (task-972913b7): pass localModels (this host\'s installed Ollama models, e.g. from config/runner_lanes.txt) and a task pinned to a local-lane recommendedModel ("name:tag", e.g. "qwen3-coder:30b") this host lacks is skipped too, same correctness-gate treatment as dependsOn — left pending for a host that does have it. Omit localModels entirely on an older/undeclared caller to never filter. Returns the claimed task, or {claimed:false} when nothing is claimable. Use this from the runner instead of tasks_list + tasks_update.',
    inputSchema: {
      type: 'object',
      properties: {
        claimedBy: { type: 'string', description: 'Identifies the claiming runner/slot, e.g. "runner-host/slot-0"' },
        taskId: { type: 'string', description: 'Claim a specific task by ID (optional)' },
        repo: { type: 'string', description: 'Restrict the claim to one repo (optional)' },
        ignoreRepos: { type: 'array', items: { type: 'string' }, description: 'Repos to exclude from the claim (no-autonomous-schedule consent list)' },
        leaseSeconds: { type: 'number', description: 'Lease TTL in seconds (default 3600); a working task past leaseUntil is reclaimable' },
        localModels: { type: 'array', items: { type: 'string' }, description: 'This runner host\'s installed local Ollama models (task-972913b7 host-aware claiming); a pending task pinned to a local model id not in this list is skipped' },
      },
      required: ['claimedBy'],
    },
  },
  {
    name: 'tasks_fail',
    description: 'Record a genuine runner failure (dead-letter queue + bounded retry-with-backoff). Bumps the task\'s retry ledger: while under maxRetries (default 3) releases it back to pending with an exponential-backoff nextRetryAt (5m, 10m, 20m, … capped at 6h) so claimTask/tasks_claim won\'t re-pick it before then. Once retries are exhausted, sets status to dead_letter instead of looping or vanishing — surfaced on the dashboard for operator triage. Use this from the runner\'s genuine-failure branch INSTEAD OF tasks_update {status:"blocked"}.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'Task ID that failed' },
        error: { type: 'string', description: 'Failure detail (exit code, error summary, or 3-strikes postmortem) — stored as lastError/notes' },
      },
      required: ['taskId', 'error'],
    },
  },
  {
    name: 'tasks_delete',
    description: 'Soft-delete a task: the full doc moves into the tenant\'s trash bin instead of being destroyed, recoverable via tasks_restore for the retention window (TRASH_RETENTION_DAYS, default 30 days) before the data-retention purge hard-deletes it. Audit-logged (task.trash). A working task is refused — release it first (tasks_fail or tasks_update), so a live runner is never stranded mid-run. Returns the trash entry handle (trashId) plus the deleted task snapshot.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'Task ID to delete' },
        reason: { type: 'string', description: 'Why it is being deleted (kept on the trash entry + audit trail)' },
      },
      required: ['taskId'],
    },
  },
  {
    name: 'tasks_restore',
    description: 'Restore a soft-deleted task from the trash bin: re-inserts the original doc (same taskId, fields, timestamps) and consumes the trash entry. Address by trashId (from tasks_delete/trash_list) or by the original taskId. Fails explicitly if an active task under the same taskId was recreated since the delete. Audit-logged (task.restore).',
    inputSchema: {
      type: 'object',
      properties: {
        trashId: { type: 'string', description: 'Trash entry handle (trash-…) to restore' },
        taskId: { type: 'string', description: 'Original taskId, as an alternative lookup to trashId' },
      },
    },
  },
  {
    name: 'tasks_bulk',
    description: `Apply up to ${MAX_BULK_OPS} task mutations (create / update / cancel / reprioritize) in ONE call — the backend for the multi-repo orchestration board's multi-select actions, so the UI/CLI never needs N round-trips. Ops apply sequentially in array order; each op succeeds or fails INDEPENDENTLY (partial application) and the response reports a per-op verdict {index, action, ok, taskId, task|error+code} plus batch counters {total, succeeded, failed}. Pass stopOnError:true to halt at the first failure (remaining ops report code SKIPPED). Every op goes through the same tenant-scoped single-task write paths as tasks_create/tasks_update, so the bulk-block guard, dependency validation, and status stamps all still apply. Batch refs: anywhere a taskId is accepted (taskId, supersededBy, dependsOn entries), "$N" resolves to the taskId created by op index N earlier in the same batch — lets one call create a dependent chain (op 0 creates migrate-DB, op 1 creates build-UI with dependsOn:["$0"]). cancel = status blocked + a "Cancelled via bulk operation" note (pass reason to elaborate; supersededBy/operatorAuthorized authorize a mass pending→blocked past the guard threshold). reprioritize touches ONLY priority.`,
    inputSchema: {
      type: 'object',
      properties: {
        operations: {
          type: 'array',
          description: `The mutations to apply, in order (max ${MAX_BULK_OPS})`,
          items: {
            type: 'object',
            properties: {
              action: { type: 'string', enum: ['create', 'update', 'cancel', 'reprioritize'], description: 'Which mutation this op performs' },
              taskId: { type: 'string', description: 'Target task for update/cancel/reprioritize. Accepts a "$N" ref to an earlier create in this batch.' },
              repo: { type: 'string', description: 'create: target repo (required). update: re-point a misfiled task.' },
              title: { type: 'string', description: 'create: task title (required)' },
              description: { type: 'string', description: 'create: task details' },
              priority: { type: 'string', enum: ['P0', 'P1', 'P2', 'P3'], description: 'create (default P2) / update / reprioritize (required)' },
              assignedAgent: { type: 'string' },
              recommendedModel: { type: 'string' },
              source: { type: 'string', enum: ['manual', 'connect-hub', 'auto-detected', 'scheduler', 'telegram'], description: 'create: where it originated (default manual)' },
              sourceId: { type: 'string', description: 'create: external ref ID' },
              notes: { type: 'string' },
              status: { type: 'string', enum: ['pending', 'working', 'review', 'done', 'blocked', 'paused', 'dead_letter'], description: 'update only' },
              prUrl: { type: 'string', description: 'update only' },
              dependsOn: { type: 'array', items: { type: 'string' }, description: 'create: upstream taskIds (DAG). update: REPLACES the list ([] clears). Entries accept "$N" batch refs.' },
              supersededBy: { type: 'string', description: 'update/cancel: taskId replacing this one — authorizes pending→blocked past the bulk-block guard. Accepts a "$N" batch ref.' },
              operatorAuthorized: { type: 'boolean', description: 'update/cancel: explicit human-consented bulk-block authorization. Never set true from an automated caller.' },
              reason: { type: 'string', description: 'cancel: recorded in the cancellation note' },
            },
            required: ['action'],
          },
        },
        stopOnError: { type: 'boolean', description: 'Halt at the first failed op; remaining ops report code SKIPPED (default false — partial application)' },
      },
      required: ['operations'],
    },
  },
  // ── MAILBOX (durable swarm messaging — SWARM_MESSAGING P1) ──
  {
    name: 'mail_send',
    description: 'Send a DURABLE, ADDRESSED message into the fleet mailbox — the path that never loses anything when the recipient is asleep (unlike live SendMessage/SSE, which only work while both ends are online). Addresses are resolved by convention, not a registry: `host` (e.g. "host-a"), `host/repo` (e.g. "host-a/my-repo"), `repo` (e.g. "my-repo"), or `role` (e.g. "reviewer"); to/from are lowercase-normalised so a hostname\'s casing never strands mail. The message waits unacked until a recipient reads it (mail_inbox) and acks it (mail_ack). ADDITIVE to the notifications event-bus: also emits a `message.received` event so an open dashboard sees the live toast + history row. Use to hand work across Macs/sessions ("home-mac: continue X") or to exchange notes inside a swarm (swarmId).',
    inputSchema: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'Recipient address: host | host/repo | repo | role (lowercase-normalised)' },
        from: { type: 'string', description: 'Sender address, same forms as `to`' },
        kind: { type: 'string', description: 'Free label: note | request | live-note | swarm (default "note")' },
        subject: { type: 'string', description: 'Short subject line' },
        body: { type: 'string', description: 'Message body (optional)' },
        replyTo: { type: 'string', description: 'messageId this replies to (threading)' },
        swarmId: { type: 'string', description: 'Groups mail exchanged inside one swarm (P2 consumes this)' },
      },
      required: ['to', 'from', 'subject'],
    },
  },
  {
    name: 'mail_inbox',
    description: 'Read the mailbox for one or more addresses — UNREAD (unacked) messages only by default, newest first. Pass `to` as a single address or the full set of addresses this session answers to (its host, host/repo, repo, and role) to drain everything addressed to it in one call. Returns {messages, unreadCount}; unreadCount is the total unacked for the address set regardless of limit (the number the session-start banner shows). Set includeAcked:true to also see already-handled mail. This is a READ — it does not ack; call mail_ack when the message is handled.',
    inputSchema: {
      type: 'object',
      properties: {
        to: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }], description: 'One address, or the set of addresses the caller answers to (host, host/repo, repo, role)' },
        includeAcked: { type: 'boolean', description: 'Include already-acked mail too (default false → unread only)' },
        limit: { type: 'number', description: 'Max messages to return (default 50, max 200)' },
      },
      required: ['to'],
    },
  },
  {
    name: 'mail_ack',
    description: 'Acknowledge (mark read/handled) one mailbox message by id, so it stops showing as unread in mail_inbox and the session-start banner. Idempotent — acking an already-acked message is a no-op that returns its current state. Returns the updated message, or an error if no message with that id exists for this tenant.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The messageId (mail-…) to acknowledge' },
        ackedBy: { type: 'string', description: 'Who acked it, for the audit trail (optional, e.g. "host-a/my-repo")' },
      },
      required: ['id'],
    },
  },
  // ── SWARMS (grouped tasks behind one approval — SWARM_MESSAGING P2) ──
  {
    name: 'swarm_plan',
    description: 'Plan a SWARM: one goal split into up to 5 child tasks (cap: SWARM_CHILD_CAP) for one repo, created PAUSED so nothing runs until the operator calls swarm_approve. Children are ordinary tasks stamped with the returned swarmId; a child may wait on EARLIER children via dependsOnIndexes (0-based), which become real dependsOn edges — the runner already defers a child until its upstreams are done. REFUSED for repos on config/schedule_ignore.txt unless consent:true is passed for this call. Returns {swarm, children}.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repo every child runs in (task-store repo name, e.g. "ai_management")' },
        goal: { type: 'string', description: 'The one goal the swarm delivers' },
        createdBy: { type: 'string', description: 'Who planned it (address: host | host/repo | role) — mailed if the swarm is stopped' },
        children: {
          type: 'array',
          description: 'Child tasks in plan order (1..cap)',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              description: { type: 'string' },
              assignedAgent: { type: 'string' },
              recommendedModel: { type: 'string' },
              priority: { type: 'string', enum: ['P0', 'P1', 'P2', 'P3'] },
              dependsOnIndexes: { type: 'array', items: { type: 'number' }, description: 'Indexes of EARLIER children this one waits on' },
            },
            required: ['title'],
          },
        },
        childCap: { type: 'number', description: 'Lower the cap for this swarm (never above the configured cap)' },
        parentTaskId: { type: 'string', description: 'Optional coordinator task every child hangs off' },
        consent: { type: 'boolean', description: 'Explicit operator consent for a repo on schedule_ignore.txt (this call only)' },
        notes: { type: 'string' },
      },
      required: ['repo', 'goal', 'createdBy', 'children'],
    },
  },
  {
    name: 'swarm_approve',
    description: 'Approve a paused swarm (or resume a stopped one): every PAUSED child flips to pending and becomes claimable by any runner; children whose upstreams are not done yet stay deferred by the claim gate. The swarm goes active and is marked done on read once every child is done/review. Returns {swarm, children, approved}.',
    inputSchema: {
      type: 'object',
      properties: {
        swarmId: { type: 'string', description: 'The swarm-… id from swarm_plan' },
        approvedBy: { type: 'string', description: 'Who approved (audit trail)' },
      },
      required: ['swarmId'],
    },
  },
  {
    name: 'swarm_stop',
    description: 'KILL SWITCH for a swarm: every open child (pending or working) flips to paused and the swarm goes stopped. A working child\'s live session is not killed — it finishes its current fire and then cannot be re-claimed. Done/review/blocked children are untouched. Mails every participant (each child\'s agent) and the swarm\'s creator via the durable mailbox. Re-approve with swarm_approve to resume. Returns {swarm, children, paused, mailed}.',
    inputSchema: {
      type: 'object',
      properties: {
        swarmId: { type: 'string', description: 'The swarm-… id to stop' },
        stoppedBy: { type: 'string', description: 'Who stopped it (default "operator")' },
        reason: { type: 'string', description: 'Included in the mail to participants' },
      },
      required: ['swarmId'],
    },
  },
  {
    name: 'swarm_list',
    description: 'List this tenant\'s swarms, newest first — swarm rows only (goal, repo, status planning|paused|active|stopped|done, childCount, childCap, token budget/spend, who planned/approved/stopped it). Filter by status and/or repo. Call swarm_get for one swarm\'s children. This is the read the /swarm dashboard renders.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['planning', 'paused', 'active', 'stopped', 'done'], description: 'Only swarms in this state (optional)' },
        repo: { type: 'string', description: 'Only swarms for this repo (optional)' },
        limit: { type: 'number', description: 'Max swarms (default 50, max 200)' },
      },
    },
  },
  {
    name: 'swarm_live',
    description: 'READ-ONLY live snapshot of the running swarm for the dashboard Control Room: coordinator lease(s), every lane per host with a derived state (busy = holds a claim, idle = fresh lane:<host>:<lane> presence or coordinator lease, unknown = nothing heartbeats it — never guessed), file claims, tenant-wide mail (unread + last 20), PRs (from the host-written state/swarm/prs.json snapshot — default tenant only; prsSource says snapshot|unavailable and whether it is stale), and today\'s (Australia/Sydney) work/merge/mail/claim events for the hourly timeline. Same payload as GET /api/swarm/live.',
    inputSchema: {
      type: 'object',
      properties: {
        host: { type: 'string', description: 'Report this host\'s coordinator lease as `coordinator` (optional; default = the freshest heartbeat)' },
      },
    },
  },
  {
    name: 'swarm_action',
    description: 'Operator write from the dashboard Control Room, one verb per call, every attempt audited (`swarm.action`, actor from the server context): tell {to:"<host>/<lane>", message} mails a lane (live-note, from dashboard/operator); ack {messageId}; release_claim {key:"claim:…", holder} frees a file claim; handoff {key:"swarm-coordinator:<host>", holder, reason, confirm:true} steps a coordinator down; stop_swarm {swarmId, reason?, confirm:true} is the kill switch. Releases are holder-scoped (no force): if another session took the lease since, nothing is deleted. The released holder is mailed. Returns {ok:true, verb, target, result} or {ok:false, code: INVALID|CONFIRM_REQUIRED|NOT_FOUND|FAILED, error}. No merge verb — merges go through the ship lock.',
    inputSchema: {
      type: 'object',
      properties: {
        verb: { type: 'string', enum: ['tell', 'ack', 'release_claim', 'handoff', 'stop_swarm'] },
        operator: { type: 'string', description: 'The signed-in operator name (recorded in the audit detail)' },
        to: { type: 'string', description: 'tell: lane address "<host>/<lane>"' },
        message: { type: 'string', description: 'tell: the message (max 2000 chars)' },
        messageId: { type: 'string', description: 'ack: the mail-… id' },
        key: { type: 'string', description: 'release_claim / handoff: the lease key' },
        holder: { type: 'string', description: 'release_claim / handoff: the holder shown ("<host>/<lane>/<pid>")' },
        swarmId: { type: 'string', description: 'stop_swarm: the swarm-… id' },
        reason: { type: 'string', description: 'Why — mailed to the lane, recorded in the audit row' },
        confirm: { type: 'boolean', description: 'handoff / stop_swarm: must be true' },
      },
      required: ['verb'],
    },
  },
  {
    name: 'swarm_get',
    description: 'One swarm with its children in plan order: each child\'s taskId, title, raw task status plus a displayStatus (paused|pending|running|done|blocked — the /swarm vocabulary), agent, priority, dependsOn edges (upstream taskIds), claimedBy and prUrl. An active swarm whose children are all done/review is marked done on this read. Returns {swarm, children}.',
    inputSchema: {
      type: 'object',
      properties: {
        swarmId: { type: 'string', description: 'The swarm-… id' },
      },
      required: ['swarmId'],
    },
  },
  {
    name: 'swarm_update_budget',
    description: 'Set a swarm\'s output-token BUDGET — the P5 slow-burn guardrail ceiling that pauses the whole swarm once cumulative child spend meets it. Use it to RAISE the budget on a swarm the token-budget guard already paused (bump the ceiling, then swarm_approve to resume), or to tighten one mid-flight. tokenBudget must be a positive number (floored to an integer). Tenant-scoped: an unknown swarm returns an error. Returns {swarm, children}.',
    inputSchema: {
      type: 'object',
      properties: {
        swarmId: { type: 'string', description: 'The swarm-… id' },
        tokenBudget: { type: 'number', description: 'New output-token budget (positive integer)' },
        by: { type: 'string', description: 'Who changed it (audit trail; default "operator")' },
      },
      required: ['swarmId', 'tokenBudget'],
    },
  },
  // ── AGENT DISPATCH (director hands off work — AGENT_MESSAGING_DISPATCH) ──
  {
    name: 'dispatch_delegate',
    description: 'The DISPATCH verb: one call for a director session to hand off work and get a handle back immediately — it never does the work itself. Routes by size/shape: >1 `children` (or mode:"swarm") plans a SWARM (swarm_plan, still paused pending operator approval — unchanged guardrail); mode:"mail" (or auto with `to` and no `repo`) sends a durable `kind:request` ask to a peer session/role; otherwise creates ONE claimable task addressed to `to`/`assignedAgent`. Returns {mode, swarmId|taskId|messageId, ...}. Use this instead of hand-rolling swarm_plan/createTask/mail_send from the director.',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'The director\'s own address (host | host/repo | role) — where result/failure mail comes back to' },
        work: { type: 'string', description: 'What the work is — becomes the task title / swarm goal / mail subject' },
        description: { type: 'string', description: 'Longer detail (task description / mail body)' },
        repo: { type: 'string', description: 'Repo for a task or swarm delegation' },
        mode: { type: 'string', enum: ['auto', 'swarm', 'task', 'mail'], description: 'Explicit routing; default "auto"' },
        to: { type: 'string', description: 'Recipient address for a task or mail delegation (host | host/repo | repo | role)' },
        assignedAgent: { type: 'string' },
        recommendedModel: { type: 'string' },
        priority: { type: 'string', enum: ['P0', 'P1', 'P2', 'P3'] },
        children: {
          type: 'array',
          description: 'For mode:"swarm" (or auto with >1 entry): child tasks in plan order',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              description: { type: 'string' },
              assignedAgent: { type: 'string' },
              recommendedModel: { type: 'string' },
              priority: { type: 'string', enum: ['P0', 'P1', 'P2', 'P3'] },
              dependsOnIndexes: { type: 'array', items: { type: 'number' } },
            },
            required: ['title'],
          },
        },
        childCap: { type: 'number' },
        consent: { type: 'boolean', description: 'Explicit operator consent for a schedule_ignore.txt repo (swarm path only)' },
      },
      required: ['from', 'work'],
    },
  },
  {
    name: 'mail_claim_as_task',
    description: 'WORKER poll: drain one worker address\'s inbox and turn actionable mail (`kind:"request"`) into tasks already claimed by that worker — the mail-to-task half of agent-to-agent dispatch ("a runner asks local Ollama to summarise logs"). REFUSED for a director address (the live swarm-coordinator lane, else MYAI_DIRECTOR_LANES, else `default`; also its `claude-<lane>` profile name and the `director` role) — a director never auto-claims (director-only guardrail). Skips self-addressed mail (from === to) and caps conversions per call (default 5, max 20) as flood/loop protection. The mailbox claim is atomic, so two pollers answering the same address can never double-convert one message. Returns the list of {messageId, taskId, from, replyTo, subject} actually converted (empty if nothing actionable or everything lost the race).',
    inputSchema: {
      type: 'object',
      properties: {
        address: { type: 'string', description: 'The worker address to drain (host | host/repo | repo | role)' },
        defaultRepo: { type: 'string', description: 'Repo to file the converted task under' },
        claimedBy: { type: 'string', description: 'Holder identity claiming the task, e.g. "host-a/codex"' },
        maxPerPoll: { type: 'number', description: 'Max mail converted this call (default 5, max 20)' },
      },
      required: ['address', 'defaultRepo', 'claimedBy'],
    },
  },
  {
    name: 'mail_task_result',
    description: 'WORKER result: reply to a mail-derived task\'s original requester with `kind:"result"` (outcome + links) once the task is done or failed — the other half of agent-to-agent dispatch, and how the director hears back (sendMail\'s existing additive `message.received` event already reaches the push pipeline, so no separate notification call is needed). Looks up the `mail:<id> replyTo:<addr>` linkage mail_claim_as_task stamped into the task\'s notes; a no-op (returns {sent:false}) for an ordinary task that was never mail-derived, so callers can call this unconditionally at task close without checking first.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'The mail-derived task that just finished' },
        taskNotes: { type: 'string', description: 'That task\'s current `notes` field (read it via tasks_get/listTasks first — carries the mail linkage)' },
        outcome: { type: 'string', enum: ['done', 'failed'] },
        summary: { type: 'string', description: 'What happened, for the requester' },
        links: { type: 'array', items: { type: 'string' }, description: 'PR / commit / log links' },
        from: { type: 'string', description: 'This worker\'s own address (the result mail\'s `from`)' },
      },
      required: ['taskId', 'taskNotes', 'outcome', 'summary', 'from'],
    },
  },
  // ── DISTRIBUTED TRACING (gateway→runner→agent spans) ──────
  {
    name: 'traces_record',
    description: 'Record a completed span in the gateway→runner→agent distributed trace for a task (tracing/tracer.ts). Called by the bash runner (scripts/cli_task_runner.sh) to report its own "runner.dispatch" span (claim→CLI-fire) and the "agent.session" span (the headless claude run), correlated with the gateway\'s own gateway.task_claim/task_update spans via the shared taskId. Never fails the caller — a tracing bug must not break the runner.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'Task ID this span belongs to — the trace correlation key' },
        name: { type: 'string', description: 'Span name, e.g. "runner.dispatch" or "agent.session"' },
        service: { type: 'string', enum: ['gateway', 'runner', 'agent'], description: 'Which leg of the chain this span represents' },
        startMs: { type: 'number', description: 'Span start, epoch milliseconds' },
        endMs: { type: 'number', description: 'Span end, epoch milliseconds' },
        status: { type: 'string', enum: ['ok', 'error'], description: 'Span outcome (default ok)' },
        parentName: { type: 'string', description: 'Name of the parent span in the same trace, e.g. "gateway.task_claim"' },
        attributes: { type: 'object', description: 'Free-form attributes (repo, model, exitCode, ...)' },
        error: { type: 'string', description: 'Error detail when status is error' },
      },
      required: ['taskId', 'name', 'service', 'startMs', 'endMs'],
    },
  },
  {
    name: 'traces_list',
    description: 'List recent distributed traces (gateway→runner→agent) or the spans of one trace. Backs the minimal /traces viewer. Pass taskId to fetch one trace\'s spans; omit it to list distinct recent trace IDs.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'Fetch spans for this task\'s trace only (optional)' },
        limit: { type: 'number', description: 'Max spans/traces to return (default 100)' },
      },
    },
  },
  // ── STRUCTURED REQUEST LOGGING (correlation ids, gateway→runner→agent) ──
  {
    name: 'logs_record',
    description: 'Record one structured log line into the tenant-scoped log-store ring buffer (monitoring/log-store.ts) that backs the dashboard\'s /logs live-tail viewer. Called by the bash runner (scripts/cli_task_runner.sh) so its own log lines for a task thread onto the SAME correlationId the gateway used for that task\'s HTTP requests (by convention, the taskId). Message and attributes are redacted server-side before storage — never fails the caller.',
    inputSchema: {
      type: 'object',
      properties: {
        correlationId: { type: 'string', description: 'Correlation id to thread this line onto — by convention the taskId for task-related lines' },
        service: { type: 'string', enum: ['gateway', 'runner', 'agent'], description: 'Which leg of the chain this line came from' },
        level: { type: 'string', enum: ['debug', 'info', 'warn', 'error'], description: 'Log level (default info)' },
        message: { type: 'string', description: 'Human-readable log message' },
        attributes: { type: 'object', description: 'Free-form structured fields (repo, taskId, exitCode, ...)' },
      },
      required: ['correlationId', 'service', 'message'],
    },
  },
  {
    name: 'logs_list',
    description: 'Query the tenant-scoped structured log-store ring buffer. Filter by correlationId (reconstructs one task\'s full gateway→runner→agent story), service, level, a text search, or a `since` epoch-ms cursor for live-tail polling.',
    inputSchema: {
      type: 'object',
      properties: {
        correlationId: { type: 'string', description: 'Only entries with this correlation id' },
        service: { type: 'string', enum: ['gateway', 'runner', 'agent'] },
        level: { type: 'string', enum: ['debug', 'info', 'warn', 'error'] },
        q: { type: 'string', description: 'Case-insensitive substring match against the message' },
        since: { type: 'number', description: 'Only entries at/after this epoch-ms timestamp (live-tail cursor)' },
        limit: { type: 'number', description: 'Max entries to return (default 200, max 2000)' },
      },
    },
  },
  // ── TASK ARTIFACTS (per-task reviewable output) ───────────
  {
    name: 'artifacts_register',
    description: 'Attach a downloadable artifact (git diff, build/test console output, generated report) to a completed task. Content is capped and compressed server-side. Returns the stored artifact metadata.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'Task ID this artifact belongs to' },
        repo: { type: 'string', description: 'Repo the task ran in' },
        kind: { type: 'string', enum: ['diff', 'build-log', 'test-report', 'other'], description: 'Artifact category' },
        filename: { type: 'string', description: 'Suggested filename for download, e.g. "task.diff", "build.log"' },
        contentType: { type: 'string', description: 'MIME type (default text/plain)' },
        content: { type: 'string', description: 'Raw artifact content' },
      },
      required: ['taskId', 'repo', 'kind', 'filename', 'content'],
    },
  },
  {
    name: 'artifacts_list',
    description: 'List artifacts captured for a task (metadata only — no content), newest last.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'Task ID to list artifacts for' },
      },
      required: ['taskId'],
    },
  },
  // ── RUNNER JOB HISTORY (searchable overnight-run archive, task-1873b3be) ──
  {
    name: 'job_history_record',
    description: 'Record one runner fire into the tenant-scoped, searchable job-history archive (tasks/job-history-store.ts) — repo, task id, outcome (done|blocked|failed|no-result), the RESULT line and a bounded error excerpt. Called by the bash runner at close-off and by scripts/ingest_runner_history.sh backfilling ~/.ai-cli-runner/logs; passing logFile (the host log filename) makes ingestion idempotent (upsert, never a duplicate row). Text is redacted + capped server-side; retention (age + per-tenant cap) is applied on write.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repo the job ran in' },
        taskId: { type: 'string', description: 'Fleet-queue task id the job worked' },
        status: { type: 'string', enum: ['done', 'blocked', 'failed', 'no-result'], description: 'Run outcome — done (RESULT line, pushed), blocked (RESULT: BLOCKED), failed (non-zero exit), no-result (no RESULT line in the log)' },
        resultLine: { type: 'string', description: 'The run\'s final "RESULT: " line (capped server-side)' },
        errorExcerpt: { type: 'string', description: 'Bounded error/postmortem excerpt — e.g. the 3-strikes stop block or the tail of a failed run (capped server-side)' },
        exitCode: { type: 'number', description: 'CLI exit code (optional)' },
        machine: { type: 'string', description: 'Runner hostname (optional)' },
        model: { type: 'string', description: 'Model the session ran on (optional)' },
        logFile: { type: 'string', description: 'Source log filename on the runner host — idempotent-ingest dedupe key (optional but strongly recommended)' },
        startedAtMs: { type: 'number', description: 'Epoch ms the job fired (from the log filename timestamp; default now)' },
        durationSeconds: { type: 'number', description: 'Wall-clock seconds the job ran (optional)' },
      },
      required: ['repo', 'taskId', 'status'],
    },
  },
  {
    name: 'job_history_search',
    description: 'Search the tenant-scoped runner job-history archive — past overnight/scheduled runs indexed by repo, task id, outcome status, and error/RESULT substring — instead of grepping raw log files on whichever Mac ran them. Backs the dashboard /runs page. Newest first; returns the pre-limit total for pagination.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Only runs in this repo (exact match)' },
        taskId: { type: 'string', description: 'Only runs for this task id (exact match)' },
        status: { type: 'string', enum: ['done', 'blocked', 'failed', 'no-result'], description: 'Only runs with this outcome' },
        q: { type: 'string', description: 'Case-insensitive substring over the RESULT line + error excerpt' },
        since: { type: 'number', description: 'Only runs started at/after this epoch-ms timestamp' },
        until: { type: 'number', description: 'Only runs started at/before this epoch-ms timestamp' },
        limit: { type: 'number', description: 'Max entries to return (default 50, max 500)' },
      },
    },
  },
  // ── RUNNER LEASES (ADR-011 slice 3 — fleet-wide concurrency) ──
  {
    name: 'runner_lease_acquire',
    description: 'Acquire one of the N fleet-wide runner-lease slots (N = active Claude accounts, default 2) before starting an autonomous session. Cross-machine safe: slots live in the shared runner_leases collection, so at most N sessions run fleet-wide no matter how many Macs fire. Atomically reclaims a stale slot (crashed runner past leaseUntil) and is idempotent for the same holder. Returns {acquired:true, lease} or {acquired:false} when all slots are validly held — back off, do not start a session.',
    inputSchema: {
      type: 'object',
      properties: {
        holder: { type: 'string', description: 'Runner identity, e.g. "runner-host/12345" (hostname/pid)' },
        machine: { type: 'string', description: 'Hostname, for fleet visibility (optional)' },
        account: { type: 'string', description: 'Claude account/profile bound to this run, e.g. "claude-work" (optional)' },
        taskId: { type: 'string', description: 'Task being worked under this lease (optional, visibility)' },
        slots: { type: 'number', description: 'Slot-pool size override (default 2 = active accounts)' },
        leaseSeconds: { type: 'number', description: 'Lease TTL in seconds (default 3600 — covers the 45-min session cap with margin)' },
      },
      required: ['holder'],
    },
  },
  {
    name: 'runner_lease_heartbeat',
    description: 'Extend a held runner-lease slot (resets leaseUntil to now + leaseSeconds). Only succeeds while the slot still belongs to this holder; {ok:false} means the lease was reclaimed after going stale — the runner must stop claiming new work. Optionally stamps the taskId being worked. If `account` is given and differs from the account the slot was acquired with, the slot is released instead of extended (profile drift — see runner_lease_acquire\'s account field) and {ok:false} is returned.',
    inputSchema: {
      type: 'object',
      properties: {
        holder: { type: 'string', description: 'Runner identity that acquired the slot' },
        slot: { type: 'number', description: 'Slot index returned by runner_lease_acquire' },
        leaseSeconds: { type: 'number', description: 'New TTL in seconds from now (default 3600)' },
        taskId: { type: 'string', description: 'Task being worked (optional, visibility)' },
        account: { type: 'string', description: 'Claude account/profile the caller is currently running under (optional). Validated against the account the slot was acquired with (slice 6).' },
      },
      required: ['holder', 'slot'],
    },
  },
  {
    name: 'runner_lease_release',
    description: 'Release a held runner-lease slot when the session ends, freeing it for the next fire. Holder-scoped (cannot free a slot another runner reclaimed) and idempotent: releasing an already-released slot returns {released:false}, not an error.',
    inputSchema: {
      type: 'object',
      properties: {
        holder: { type: 'string', description: 'Runner identity that acquired the slot' },
        slot: { type: 'number', description: 'Slot index to release' },
      },
      required: ['holder', 'slot'],
    },
  },
  {
    name: 'runner_lease_list',
    description: 'List runner-lease slots for this tenant: holder, machine, account, taskId, heartbeat, leaseUntil and a stale flag per slot, plus active/max counts. Read-only fleet visibility (dashboard, debugging "why is the runner backing off").',
    inputSchema: {
      type: 'object',
      properties: {
        slots: { type: 'number', description: 'Slot-pool size for the maxSlots readout (default 2)' },
      },
    },
  },
  {
    name: 'runner_lease_history',
    description: 'Runs log (ADR-011 slice 7): newest-first history of completed runner-lease holds — slot, holder, machine, account, taskId, acquiredAt/releasedAt/durationMs, and why it ended (released | reclaimed | account_mismatch). Written when a slot stops being held, since the live RunnerLease doc (runner_lease_list) is deleted on release. Powers the dashboard runner-leases view — replaces grepping raw Mongo to debug a starved queue or a suspiciously slow account.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Max rows to return, newest first (default 50, max 500)' },
        account: { type: 'string', description: 'Filter to one Claude account/profile, e.g. "claude-work"' },
        slot: { type: 'number', description: 'Filter to one slot index' },
      },
    },
  },
  // ── KEYED LEASES (SWARM_COORDINATOR_PLAN phase 1) — named leases for
  // coordinator election + resource claims. NOT the runner_lease_* slot pool. ──
  {
    name: 'lease_acquire',
    description: 'Acquire a KEYED lease — a named, tenant-scoped lock for coordinator election (key "swarm-coordinator:<host>") or a resource claim (key "claim:<repo>:<path>"). Distinct from runner_lease_* (the runner\'s fixed N-slot concurrency pool): keyed leases never consume runner slots. Inserts when the key is free, atomically takes over a stale lease, and is idempotent for the same holder string (extends it). Expiry is judged by Mongo SERVER time, so gateways with skewed clocks agree. `holder` must be "<host>/<lane>/<pid>" — the pid makes idempotency per process, so a restarted session cannot inherit its dead predecessor\'s lease. Returns {acquired:true, lease:{…, epoch}, tookOverFrom?} or {acquired:false, heldBy}. HOLD the returned `lease.epoch` (fencing token: 1 on insert, +1 on every takeover) and pass it to lease_heartbeat / lease_release. Do not act as holder unless acquired is true.',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'Lease name, 1-200 chars, no whitespace, e.g. "swarm-coordinator:host-a" or "claim:my-repo:src/app.ts"' },
        holder: { type: 'string', description: 'Process identity "<host>/<lane>/<pid>", e.g. "host-a/lead/4242" (>=2 non-empty "/"-separated segments, 3-200 chars, no whitespace)' },
        leaseSeconds: { type: 'number', description: 'Lease TTL in seconds (default 600, clamped 30-86400). Heartbeat before it lapses.' },
        meta: { type: 'object', description: 'Small visibility metadata, e.g. {lane, pid, host, note} (max 2048 bytes as JSON; keys must not start with "$" or contain ".")' },
      },
      required: ['key', 'holder'],
    },
  },
  {
    name: 'lease_heartbeat',
    description: 'Extend a held KEYED lease (leaseUntil = Mongo server now + leaseSeconds). Pass the `epoch` lease_acquire returned: the heartbeat only succeeds while the key still belongs to this holder AND (when given) the epoch matches. {ok:false, heldBy?} means the lease was taken over after going stale, or released — the caller has LOST it and must stop acting as holder (e.g. stop coordinating). Never changes the epoch. Distinct from runner_lease_heartbeat (slot pool).',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'Lease name passed to lease_acquire' },
        holder: { type: 'string', description: 'Holder string that acquired the lease ("<host>/<lane>/<pid>")' },
        epoch: { type: 'number', description: 'Fencing token from lease_acquire (recommended). Mismatch → {ok:false}.' },
        leaseSeconds: { type: 'number', description: 'New TTL in seconds from server now (default 600, clamped 30-86400)' },
      },
      required: ['key', 'holder'],
    },
  },
  {
    name: 'lease_release',
    description: 'Release a KEYED lease (coordinator step-down, claim done). Pass the `epoch` lease_acquire returned; on mismatch nothing is deleted ({released:false}). Holder-scoped: cannot free a lease another holder took over. force:true deletes regardless of holder — operator override for a wedged holder; REQUIRES the `configure` capability (plain release needs only `work`). Idempotent: an absent lease returns {released:false}. Distinct from runner_lease_release (slot pool).',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'Lease name to release' },
        holder: { type: 'string', description: 'Holder string that acquired the lease (recorded in logs even with force)' },
        epoch: { type: 'number', description: 'Fencing token from lease_acquire (recommended). Mismatch → {released:false}, also under force.' },
        force: { type: 'boolean', description: 'Operator override: delete regardless of holder (default false; needs the configure capability)' },
      },
      required: ['key', 'holder'],
    },
  },
  {
    name: 'lease_list',
    description: 'List KEYED leases for this tenant, sorted by key: key, holder, epoch, acquiredAt, heartbeatAt, leaseUntil, meta and a `stale` flag computed against Mongo server time. Filter with prefix, e.g. "swarm-coordinator:" (who is coordinator) or "claim:ai_management:" (who holds which files). limit default 200, max 1000; `truncated:true` means more matched. Read-only. Distinct from runner_lease_list (slot pool).',
    inputSchema: {
      type: 'object',
      properties: {
        prefix: { type: 'string', description: 'Literal key prefix filter (not a regex), e.g. "claim:ai_management:"' },
        limit: { type: 'number', description: 'Max leases to return (default 200, max 1000)' },
      },
    },
  },
  // ── RUNNER LIVENESS (distinct from runner_lease_* above — a lease only
  // exists mid-session; this is "is the runner process alive at all") ──
  {
    name: 'runner_heartbeat',
    description: 'Record one liveness pulse for a runner machine. Call once per fire, before task pickup, regardless of whether a task gets claimed — this tracks "the runner process is alive", not "there was work to do". Distinct from runner_lease_heartbeat, which only extends a held concurrency slot mid-session. AGENT_MESSAGING_DISPATCH: optionally also registers this runner\'s mailbox `address` + `capabilities` (lane, installed models) — the identity record a non-Claude CLI lane (agy, codex, local Ollama) has no other way to publish. Omit either to leave the previously registered value alone.',
    inputSchema: {
      type: 'object',
      properties: {
        machine: { type: 'string', description: 'Hostname the runner fired on, e.g. "runner-host"' },
        holder: { type: 'string', description: 'Runner identity for this fire, e.g. "runner-host/12345" (hostname/pid)' },
        address: { type: 'string', description: 'Mailbox address this runner answers to (host | host/repo | role), e.g. "host-a/codex"' },
        capabilities: { type: 'array', items: { type: 'string' }, description: 'Capability tags: lane name, installed models, skills (e.g. ["codex","review"] or ["ollama","qwen3-coder:30b"])' },
      },
      required: ['machine', 'holder'],
    },
  },
  {
    name: 'runner_liveness',
    description: 'Read fleet-wide runner liveness: per-machine last-heartbeat age and a "down" flag once it exceeds thresholdMinutes (default 25 — 2.5x the 10-min fire cadence), plus overall `alive` (true iff any machine heartbeated within threshold). Used by the dashboard "runner down / last seen X ago" banner and the health-alerter.',
    inputSchema: {
      type: 'object',
      properties: {
        thresholdMinutes: { type: 'number', description: 'Liveness threshold in minutes (default 25)' },
      },
    },
  },
  {
    name: 'worker_lane_status',
    description: 'Tenant-scoped read: connected | down | not-configured per execution lane (the Claude runner, Claude Fable, the director-only master profile, Codex, Antigravity, Copilot, local Ollama, DeepSeek/Kimi API), joined with host + last-check from runner_heartbeat capability tags and executions in the last 24h/30d from Task.executionProvider/executionLane/routedModel. Powers the /swarm "Workers" panel.',
    inputSchema: {
      type: 'object',
      properties: {
        thresholdMinutes: { type: 'number', description: 'Liveness threshold in minutes (default 25) — a lane\'s heartbeat older than this reads "down" instead of "connected".' },
      },
    },
  },
  // ── WORKSTREAMS (the myAI app's main screen — one card per piece of work) ──
  {
    name: 'workstream_upsert',
    description: 'Set a workstream\'s card — the plain-language status of one piece of work the operator follows (any repo/lane/plan/runner job). Pass streamId to target one (creates it when title is also given), or title (+repo/refs) to match-or-create. Card text (statusLine/nextStep) must be plain words for a human: PR numbers, hashes, test counts and tool names are stripped into the Details log — put technical notes in `detail`. Listing waitingOnOperator questions moves the stream to "waiting" (shown in the app\'s pinned "Waiting on you" strip). Stages: idea, planning, waiting, in-progress, checking, done, paused, blocked. Tenant-scoped, audited (workstream.upsert).',
    inputSchema: {
      type: 'object',
      properties: {
        streamId: { type: 'string', description: 'Existing stream id (from workstream_list/get or a previous upsert).' },
        title: { type: 'string', description: 'What the work is, in plain words (required to create).' },
        repo: { type: 'string' },
        ownerLane: { type: 'string', description: 'The lane, agent or runner that owns it.' },
        stage: { type: 'string', enum: ['idea', 'planning', 'waiting', 'in-progress', 'checking', 'done', 'paused', 'blocked'] },
        progress: { type: 'string', description: 'Optional, e.g. "phase 2 of 5".' },
        statusLine: { type: 'string', description: 'One or two plain sentences: what changed and what it means for the operator.' },
        nextStep: { type: 'string', description: 'The single next step (and who it waits on, if not a lane).' },
        waitingOnOperator: {
          type: 'array',
          description: 'Open questions only the operator can answer. Replaces the list; [] clears it.',
          items: { type: 'object', properties: { question: { type: 'string' }, options: { type: 'array', items: { type: 'string' } }, recommended: { type: 'string' } }, required: ['question'] },
        },
        links: { type: 'array', items: { type: 'object', properties: { label: { type: 'string' }, url: { type: 'string' }, localPath: { type: 'string' } }, required: ['label'] } },
        refs: { type: 'array', items: { type: 'string' }, description: 'Ids that belong to this stream (session, plan, task, swarm) so auto-capture lands here.' },
        detail: { type: 'string', description: 'Technical note for the Details log (PRs, commits, test counts). Never shown on the card.' },
      },
    },
  },
  {
    name: 'workstream_touch',
    description: 'Auto-capture: report a raw work event (session start, plan/jam brief, runner claim or result, swarm child, cron fire, new skill, wrap up) and let the gateway put it on the right workstream — matched by streamId, then by a ref it already owns, then by repo + a similar title (never a duplicate) — or create one. A template writer turns the event into the card\'s plain sentence; `raw` goes to the Details log. Hooks and gateway tools call this; lanes rarely need to. Tenant-scoped, audited (workstream.touch).',
    inputSchema: {
      type: 'object',
      properties: {
        source: { type: 'string', enum: ['session-start', 'plan', 'jam', 'task-queued', 'task-claimed', 'task-result', 'swarm-child', 'cron', 'skill', 'wrap-up'] },
        title: { type: 'string', description: 'The work as the source names it (first prompt, plan title, task title).' },
        repo: { type: 'string' },
        lane: { type: 'string' },
        streamId: { type: 'string' },
        refs: { type: 'array', items: { type: 'string' } },
        outcome: { type: 'string', enum: ['started', 'done', 'failed', 'blocked', 'review'] },
        raw: { type: 'string', description: 'Technical text the source produced (task result, wrap summary) — Details only.' },
        next: { type: 'string' },
        progress: { type: 'string' },
        attachOnly: { type: 'boolean', description: 'Only land on a stream that already exists (matched by id/ref/title); never create one — e.g. a "wrap up" or a follow-up prompt.' },
      },
      required: ['source', 'title'],
    },
  },
  {
    name: 'workstream_list',
    description: 'The operator\'s workstreams as cards (plain status, next step, stage, waiting-on-you questions, last 3 timeline entries; no Details), newest first, plus the total count of open waiting-on-you questions. By default hides streams finished more than 30 days ago (they live in the Done filter: stage=done or includeDone). Tenant-scoped, read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        stage: { type: 'string', enum: ['idea', 'planning', 'waiting', 'in-progress', 'checking', 'done', 'paused', 'blocked'] },
        repo: { type: 'string' },
        includeDone: { type: 'boolean' },
        limit: { type: 'number', description: 'Default 100, max 300.' },
      },
    },
  },
  {
    name: 'workstream_get',
    description: 'One workstream in full: the card, the plain timeline (last 20 stage changes/updates), the technical Details log (last 50), links and the ids it owns. Tenant-scoped, read-only.',
    inputSchema: { type: 'object', properties: { streamId: { type: 'string' } }, required: ['streamId'] },
  },
  // ── PLANS (the myAI app's Plans pages — plan, mock, jam, brief, routine docs) ──
  {
    name: 'plan_doc_upsert',
    description: 'Set a plan document in the myAI app\'s Plans pages: a plan, design mock, jam, brief or routine — markdown (mermaid fences allowed) or a self-contained HTML page — with its phase tracker (done/doing/next/later), a mock\'s decision (awaiting/picked/built + the operator\'s picks), links and the workstream it belongs to. Pass planId to target one (from plan_doc_list), or title (+repo) to create. Fields you set are kept over later file syncs; setting `body` makes the plan app-owned (its file no longer overwrites it). Not the 10-day plan days — that is plan_set. Tenant-scoped, audited (plan_doc.upsert).',
    inputSchema: {
      type: 'object',
      properties: {
        planId: { type: 'string' },
        title: { type: 'string', description: 'Required to create.' },
        product: { type: 'string', description: 'Index category, e.g. "Cairn", "myAI", "Fleet Sim". Defaults to the repo label.' },
        repo: { type: 'string' },
        ownerLane: { type: 'string' },
        kind: { type: 'string', enum: ['plan', 'mock', 'jam', 'brief', 'routine'] },
        format: { type: 'string', enum: ['md', 'html'] },
        summary: { type: 'string', description: 'One plain line shown under the title.' },
        body: { type: 'string', description: 'Markdown or a self-contained HTML page (max 700k characters).' },
        phases: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, status: { type: 'string', enum: ['done', 'doing', 'next', 'later'] }, note: { type: 'string' } }, required: ['name', 'status'] }, description: 'Replaces the tracker.' },
        decision: { type: 'object', properties: { state: { type: 'string', enum: ['awaiting', 'picked', 'built'] }, picks: { type: 'string' }, pickedAt: { type: 'string' }, note: { type: 'string' } }, required: ['state'], description: 'A mock\'s decision; null clears it.' },
        links: { type: 'array', items: { type: 'object', properties: { label: { type: 'string' }, url: { type: 'string' }, localPath: { type: 'string' } }, required: ['label'] } },
        workstreamId: { type: 'string', description: 'The workstream this plan drives ("" unlinks).' },
        archived: { type: 'boolean' },
        note: { type: 'string', description: 'Plain line for the plan\'s history.' },
      },
    },
  },
  {
    name: 'plan_doc_sync',
    description: 'Import one repo\'s plan files into the Plans pages (scripts/plans_sync.sh calls this). Send the manifest first — files: [{path, hash}] with hash = first 16 hex chars of the file\'s sha256 — and the reply lists in `need` the paths whose body to send in a second call. Idempotent by path + hash; app-owned plans are skipped; with complete:true a plan whose file is gone is archived, never deleted. Kind comes from the path (…mock….html → mock, jam/ → jam, briefs/ → brief, *runbook* → routine). Tenant-scoped, audited (plan_doc.sync).',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string' },
        files: { type: 'array', items: { type: 'object', properties: { path: { type: 'string' }, hash: { type: 'string' }, body: { type: 'string' } }, required: ['path', 'hash'] } },
        complete: { type: 'boolean', description: 'files is the repo\'s whole plan folder (archive the rest).' },
        lane: { type: 'string' },
      },
      required: ['repo', 'files'],
    },
  },
  {
    name: 'plan_doc_list',
    description: 'The Plans index: every plan, mock, jam, brief and routine document as a card (title, product category, kind, one-line summary, phase progress "2 of 5 done · now: X", stage, mock decision, workstream link; no body), newest first. Archived ones only with includeArchived. Tenant-scoped, read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string' },
        product: { type: 'string' },
        kind: { type: 'string', enum: ['plan', 'mock', 'jam', 'brief', 'routine'] },
        workstreamId: { type: 'string' },
        includeArchived: { type: 'boolean' },
        limit: { type: 'number', description: 'Default 300, max 500.' },
      },
    },
  },
  {
    name: 'plan_doc_get',
    description: 'One plan document in full: the body (markdown or HTML), phases, decision, links, workstream, source file and its history. Tenant-scoped, read-only.',
    inputSchema: { type: 'object', properties: { planId: { type: 'string' } }, required: ['planId'] },
  },
  // ── RUNNER BACKLOG CURSOR (task-e9163eb9 — cross-machine backlog well) ──
  {
    name: 'backlog_cursor_get',
    description: 'Read the cross-machine runner-backlog well cursor: how many config/runner_backlog.jsonl lines have been consumed (popped) so far. Replaces the gitignored, machine-local config/.runner_backlog.cursor file so scripts/queue_topup.sh --report and its low-backlog check agree regardless of which machine or worktree runs them. One counter per tenant; returns 0 when never set.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'backlog_cursor_set',
    description: 'Set the cross-machine runner-backlog well cursor (consumed count) — task-e9163eb9. Called by scripts/queue_topup.sh after popping backlog items or after its self-heal recomputes a corrected consumed count.',
    inputSchema: {
      type: 'object',
      properties: {
        consumed: { type: 'number', description: 'New consumed count (non-negative integer)' },
      },
      required: ['consumed'],
    },
  },
  // ── RUNNER BACKLOG CONSUMED-TITLES LEDGER (task-aa331af6) ──
  {
    name: 'backlog_ledger_get',
    description: 'Read the durable runner-backlog consumed-titles ledger (task-aa331af6): every backlog line title ever positively confirmed to have a matching gateway task. Unlike a tasks_list(limit:2000) lookup, membership here never ages out as the fleet-wide task table grows — used by scripts/queue_topup.sh self-heal as a floor the corrected cursor may never rewind past.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'backlog_ledger_add',
    description: 'Add title(s) to the durable consumed-titles ledger (task-aa331af6), idempotent set semantics. Called by scripts/queue_topup.sh whenever it positively confirms a backlog line already has a matching gateway task (exact-title dedupe match or self-heal confirmation), so the confirmation survives even after the title ages out of tasks_list\'s limit:2000 window.',
    inputSchema: {
      type: 'object',
      properties: {
        titles: { type: 'array', items: { type: 'string' }, description: 'Backlog line titles to mark as confirmed-consumed' },
      },
      required: ['titles'],
    },
  },
  // ── REPOS ─────────────────────────────────────────────
  {
    name: 'repos_list',
    description: 'List all managed repos from managed_repos.txt with health indicators (exists, is git repo, has AI/, has state + handoff).',
    inputSchema: {
      type: 'object',
      properties: {
        rosterTenant: { type: 'string', description: "Operator only: list just this tenant's own registered repos (no managed_repos.txt seed)." },
      },
    },
  },
  {
    name: 'repos_status',
    description: 'Detailed status for a repo: current branch, uncommitted file count, ahead/behind counts, last handoff/state modification time.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repo name or absolute path' },
      },
      required: ['repo'],
    },
  },
  {
    name: 'repos_priority',
    description: 'Rank managed repos by attention needed: open task count, stale handoff, missing AI framework. Highest score first.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'repos_scan',
    description: 'Scan a directory to discover git repositories and their tech stacks. Returns discovered repos with name, path, stack detection (Next.js, Express, Docker, MongoDB, TypeScript, Python), and whether the AI framework is already installed. Use to discover repos before registering them.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute directory path to scan' },
        maxDepth: { type: 'number', description: 'Max directory depth to search (default 4)' },
        register: { type: 'boolean', description: 'If true, upsert discovered repos into the caller\'s tenant `repos` DB roster (ADR-021) and append them to managed_repos.txt (default false)' },
      },
      required: ['path'],
    },
  },
  {
    name: 'repos_upsert',
    description: 'ADR-021 Phase 2 — self-register (or refresh) one repo in the caller\'s tenant `repos` DB roster. Used by `myai init` (source: myai-init), `myai scan --register` (source: scan), and `myai new-app <idea>`\'s headless agentFlow pipeline (source: headless-new-app) so a repo\'s fleet-tracking entry lives under the owning tenant instead of the shared managed_repos.txt.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Repo name (unique per tenant)' },
        path: { type: 'string', description: 'Absolute local checkout path' },
        gitRemote: { type: 'string', description: 'Origin remote URL, if any' },
        brainNamespace: { type: 'string', description: 'Brain namespace this repo resolves to' },
        stack: { type: 'array', items: { type: 'string' }, description: 'Detected tech stack tags' },
        group: { type: 'string', description: 'Optional dashboard grouping label' },
        source: { type: 'string', enum: ['seed', 'myai-init', 'scan', 'manual', 'headless-new-app'], description: 'Provenance of this entry (default manual)' },
        enabled: { type: 'boolean', description: 'Whether this repo is active in the roster (default true)' },
      },
      required: ['name', 'path'],
    },
  },
  {
    name: 'get_pr_impact',
    description: 'Blast radius for a change: given a set of changed files (or a base...head git diff), returns every in-repo file transitively affected via the deterministic typed code-edge graph (git-tracked TS/JS/Python, regex-resolved import/calls/tests_of edges — same class of heuristic as scripts/scan_repo_index.py + scripts/code_graph.py, not a real compiler). `affectedFiles` is the import-based blast radius; `callers` surfaces files that call into a changed file even without importing it; `affectedTests` lists tests covering the impacted footprint. Use before re-reading files to reason about a PR/diff\'s reach: unaffected files can be skipped. Aliased/bare-package imports and uncommon call patterns are not resolved, so this is a lower bound on impact.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repo name (from managed_repos.txt) or absolute path. Defaults to the framework root.' },
        files: { type: 'array', items: { type: 'string' }, description: 'Explicit list of changed file paths (repo-relative). Takes precedence over base/head.' },
        base: { type: 'string', description: 'Base git ref for a diff (used with head if files is omitted)' },
        head: { type: 'string', description: 'Head git ref for a diff (used with base if files is omitted)' },
        maxDepth: { type: 'number', description: 'Max BFS hops to traverse for the blast radius (default 6)' },
      },
    },
  },
  {
    name: 'triage_prs',
    description: 'Rank a set of open PRs by risk/impact using get_pr_impact\'s blast radius plus heuristics (infra/config/schema files touched, source changes with no accompanying test file, no known test coverage anywhere in the impacted footprint per the tests_of edge, blast radius exceeding the depth cap). Highest risk first. Feed the PR-review swarm and the runner\'s pre-claim preflight this instead of re-reading every changed file per PR.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repo name (from managed_repos.txt) or absolute path. Defaults to the framework root.' },
        prs: {
          type: 'array',
          description: 'Array of {id, label?, files?, base?, head?} — one entry per PR. Each needs either files or both base and head.',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              label: { type: 'string' },
              files: { type: 'array', items: { type: 'string' } },
              base: { type: 'string' },
              head: { type: 'string' },
            },
            required: ['id'],
          },
        },
        maxDepth: { type: 'number', description: 'Max BFS hops per PR\'s blast radius (default 6)' },
      },
      required: ['prs'],
    },
  },
  {
    name: 'get_neighbors',
    description: 'Typed neighbors of one node in the deterministic code-edge graph (B-1.5) — a scoped subgraph, not raw files. `node` is a repo-relative file path OR a declared symbol (function/class/const) name, resolved to its declaring file(s). Returns each neighbor\'s edge type (import/calls/tests_of), direction, and file — never file contents. Same-process TS counterpart to scripts/code_graph.py get_neighbors(); use to answer "what does X import/call" or "what calls/imports/tests X" without re-reading files.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repo name (from managed_repos.txt) or absolute path. Defaults to the framework root.' },
        node: { type: 'string', description: 'Repo-relative file path or a declared symbol name' },
        direction: { type: 'string', enum: ['out', 'in', 'both'], description: 'out = this node\'s outgoing edges, in = incoming, both (default out)' },
        edgeTypes: { type: 'array', items: { type: 'string', enum: ['import', 'calls', 'tests_of'] }, description: 'Subset of edge types to traverse (default all three)' },
      },
      required: ['node'],
    },
  },
  {
    name: 'shortest_path',
    description: 'Shortest typed-edge path between two nodes in the deterministic code-edge graph (B-1.5) — returns the file path chain, not file contents. `src`/`dst` are repo-relative file paths OR declared symbol names (resolved to declaring file(s); ambiguous symbols try every candidate file pair and keep the shortest). BFS over import/calls/tests_of edges, same heuristic class as scripts/code_graph.py shortest_path(). Null path means unreachable within the selected edge types.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repo name (from managed_repos.txt) or absolute path. Defaults to the framework root.' },
        src: { type: 'string', description: 'Starting repo-relative file path or symbol name' },
        dst: { type: 'string', description: 'Target repo-relative file path or symbol name' },
        edgeTypes: { type: 'array', items: { type: 'string', enum: ['import', 'calls', 'tests_of'] }, description: 'Subset of edge types to traverse (default all three)' },
      },
      required: ['src', 'dst'],
    },
  },
  {
    name: 'plan_list',
    description: 'List the 10-day improvement plan (day-by-day focus schedule) for a repo (or all repos). Each day has a fire time (UTC, ≈9am Sydney), a one-line focus, and a status. Rendered as a table on the dashboard /plan page. Bounded to `limit` rows (default 200); when more rows exist past this page, the response carries a `nextCursor` — pass it back as `cursor` to fetch the next page. Omitting `cursor` always starts from the beginning, so existing callers are unaffected.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repo name (optional — omit for all repos)' },
        limit: { type: 'number', description: 'Max results per page (default 200)' },
        cursor: { type: 'string', description: 'Opaque pagination cursor from a prior response\'s nextCursor (optional — omit for the first page)' },
      },
    },
  },
  {
    name: 'plan_set',
    description: 'Set/replace a repo\'s multi-day improvement plan. Pass an array of {day, focus, status?} and a startDate; fire times auto-compute (day 1 = startDate at the off-hours default 10:00 UTC ≈ 8pm Sydney, then +1 day each). OFF-HOURS POLICY: any fire time landing in the user\'s weekday interactive window (9am–6pm Sydney) is auto-clamped into the 6pm–9am off-hours band. Use after producing the mythos improvement plan, alongside scheduling the actual tasks via schedule_task.sh.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repo name' },
        startDate: { type: 'string', description: 'ISO date for day 1 (default: today)' },
        fireHourUtc: { type: 'number', description: 'UTC hour each day fires (default 23 ≈ 9am Sydney AEST)' },
        replace: { type: 'boolean', description: 'Clear existing days first (default false). SOFT delete: the replaced days move into the trash bin (recoverable via plan_restore for the retention window), never a hard wipe.' },
        days: {
          type: 'array',
          description: 'Array of {day:number, focus:string, status?:enabled|disabled|done|blocked}',
          items: {
            type: 'object',
            properties: {
              day: { type: 'number' },
              focus: { type: 'string' },
              status: { type: 'string', enum: ['enabled', 'disabled', 'done', 'blocked'] },
            },
            required: ['day', 'focus'],
          },
        },
      },
      required: ['repo', 'days'],
    },
  },
  {
    name: 'plan_delete',
    description: 'Soft-delete a repo\'s entire multi-day plan: every PlanDay snapshots into ONE trash-bin entry instead of being destroyed, recoverable via plan_restore for the retention window (TRASH_RETENTION_DAYS, default 30 days). Audit-logged (plan.trash). Returns the trash entry handle (trashId) + day count.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repo whose plan to delete' },
        reason: { type: 'string', description: 'Why it is being deleted (kept on the trash entry + audit trail)' },
      },
      required: ['repo'],
    },
  },
  {
    name: 'plan_restore',
    description: 'Restore a soft-deleted plan from the trash bin. Address by trashId, or by repo to restore that repo\'s NEWEST trashed plan (covers the accidental plan_set replace:true — the replaced days are in trash). Days whose {repo, day} slot is now occupied by a live plan row are SKIPPED and stay in the trash entry (restore never clobbers current work); the response reports restoredDays vs skippedConflicts explicitly. Audit-logged (plan.restore).',
    inputSchema: {
      type: 'object',
      properties: {
        trashId: { type: 'string', description: 'Trash entry handle (trash-…) to restore' },
        repo: { type: 'string', description: 'Repo name, as an alternative lookup — restores its newest trashed plan' },
      },
    },
  },
  {
    name: 'trash_list',
    description: 'List the tenant\'s trash bin — soft-deleted tasks and plans still inside the retention window (TRASH_RETENTION_DAYS, default 30 days), newest first. Each entry carries trashId (the tasks_restore/plan_restore handle), kind, label, repo, item count, who deleted it, why, when, and purgeAfter (when the data-retention purge may hard-delete it).',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['task', 'plan'], description: 'Filter to one kind (optional)' },
        repo: { type: 'string', description: 'Filter by repo (optional)' },
        limit: { type: 'number', description: 'Max entries (default 50)' },
      },
    },
  },
  // ── HANDOFF (betaC — first-class handoff store) ──────────
  {
    name: 'handoff_write',
    description: 'Write a session handoff for a repo to the gateway (betaC first-class handoff store). Append-only — each call adds a new entry, building an auditable handoff trail across sessions and machines. Replaces git-syncing AI_AGENT_HANDOFF.md: the next agent reads the latest handoff from the gateway instead of pulling main. Pass the full handoff body in `content` and a one-line "what\'s next" in `summary`.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repo name the handoff belongs to' },
        content: { type: 'string', description: 'Full handoff body (markdown): done / in-progress / next / blockers' },
        summary: { type: 'string', description: 'One-line "what\'s next" headline (optional)' },
        author: { type: 'string', description: 'Agent/profile/machine that wrote it (optional)' },
        branch: { type: 'string', description: 'Git branch the handoff was written from (optional)' },
        machine: { type: 'string', description: 'Hostname the session ran on (optional)' },
        sessionId: { type: 'string', description: 'Originating gateway session id (optional)' },
      },
      required: ['repo', 'content'],
    },
  },
  {
    name: 'handoff_read',
    description: 'Read the latest session handoff for a repo from the gateway (betaC first-class handoff store). Returns the most recent entry (the "what\'s next" the next agent needs) plus the total entry count. Pass `history` > 0 to also get that many recent entries (newest first). Omit `repo` to list the latest handoff for every repo the tenant has.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repo name (omit to list the latest handoff per repo)' },
        history: { type: 'number', description: 'Also return this many recent entries newest-first (default 0 = latest only)' },
        limit: { type: 'number', description: 'When repo is omitted: max repos to list (default 100)' },
      },
    },
  },
  // ── SESSION export / import + cross-session recall (betaC context-SHARING) ─
  {
    name: 'session_export',
    description: 'Export a live or persisted session as a portable bundle so its context can follow the user to another device (betaC context-sharing). Returns a versioned, tenant-owned snapshot (agent, status, full message history, workspace, metadata) — prefers the durable DB copy, falls back to the in-memory cache. Pass the bundle to `session_import` on the other device.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'Id of the session to export' },
      },
      required: ['sessionId'],
    },
  },
  {
    name: 'session_import',
    description: 'Import a session bundle produced by `session_export` so context follows the user across devices (betaC context-sharing). The session is stamped with the importing tenant (a bundle can never smuggle a foreign tenant), loaded into the live cache and persisted. By default a fresh session id is minted so cross-device imports never collide; set `preserveId` to keep the original id (idempotent same-device re-import).',
    inputSchema: {
      type: 'object',
      properties: {
        bundle: { type: 'object', description: 'The export bundle returned by session_export ({ version, exportedAt, session })' },
        preserveId: { type: 'boolean', description: 'Keep the bundle\'s original session id and update in place instead of minting a new one (default false)' },
      },
      required: ['bundle'],
    },
  },
  {
    name: 'session_recall',
    description: 'Recall the tenant\'s recent sessions into a single ready-to-inject context block so a fresh session — typically on another device — resumes with continuity (betaC context-sharing). Returns the recent sessions (agent, status, recent messages) plus a markdown `digest`. Filter to one agent with `agentName`.',
    inputSchema: {
      type: 'object',
      properties: {
        agentName: { type: 'string', description: 'Only recall sessions for this agent (optional)' },
        limit: { type: 'number', description: 'Max sessions to recall (default 5)' },
        perSessionMessages: { type: 'number', description: 'Recent messages to include per session (default 4)' },
      },
    },
  },
  {
    name: 'context_boot',
    description: 'Fetch the betaC boot bundle ON DEMAND — the tight, token-budgeted OPERATOR BRIEF a blank agent needs to greet the operator and continue the work. Returns `bundle` (rendered markdown) plus `brief` structured as who / state / handoff / next: WHO you are working with, the STATE (active project), the last HANDOFF summary, and what comes NEXT from the active plan — plus `manifest`, the compact BRAIN B-2 control-plane TOC (stores + fetch tools, namespace count, active-namespace freshness, freshness SHA) so you know WHERE everything lives without scanning state files. The rendered bundle is B-8 prompt-cache ordered: byte-stable content (identity, recall pointers, store TOC) above the `<!-- B-8 cache boundary -->` marker, volatile content (brain SHA, handoff, next) below — so wakeup-to-wakeup prompt-cache prefix hits survive brain churn. This is the callable form of the auto-boot the gateway injects on MCP `initialize`: use it from the wrap-it tier (a blank ChatGPT/Ollama via a thin shim that cannot read InitializeResult.instructions) or to RE-fetch a fresh bundle mid-session. CHEAP BY DESIGN: with no `query` it returns only the tight brief and runs NO search. Pass a `query` to LAZILY pull deeper context — one capped semantic search whose short snippet pointers are returned under `deeper` — so depth is opt-in and auto-boot fixes token-burn instead of recreating it. For full depth, follow the returned `lazyRecall` tools (handoff_read / recall_session / memory_search).',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Override the active project (default: highest-priority repo, else master)' },
        query: { type: 'string', description: 'Focus query — when present, lazily pulls deeper RAG context into `deeper` (omit to keep the bundle a tight, zero-search summary)' },
        expandLimit: { type: 'number', description: 'Max deeper snippets when `query` is set (default 4, hard cap 8)' },
        crossProject: { type: 'boolean', description: 'Search the whole tenant memory (global layer) instead of just the active project (default false)' },
        budget: { type: 'number', description: 'Char budget for the tight summary (default BETAC_BUDGET_CHARS / 1800)' },
      },
    },
  },
  {
    name: 'continuity_stats',
    description: 'The cold-start tokens-saved meter. Every context_boot bundle, brain_delta catch-up, and memory_context block the gateway serves is metered (estimated tokens = the re-teaching cost the operator avoided, plus the real wall-clock ms taken to assemble it); this tool returns the tenant-scoped rollup: month-to-date and all-time boots + tokens saved, split by serving tool, plus `coldStart` — the today-vs-brain comparison (avg tokens per session start on the brain path vs the measured legacy file-read baseline) — and `timeToContext` — the SAME comparison in wall-clock ms (measured brain-path assembly time vs. the legacy baseline tokens converted to an estimated skim-reading time). Surfaced on the dashboard /analytics page and in `myai status` — the headline continuity number ("myAI saved N tokens this month").',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Scope the rollup to one repo (optional; default: whole tenant)' },
      },
    },
  },
  {
    name: 'user_savings',
    description: 'Per-user cumulative cold-start savings + the shareable "myAI saved me N tokens / $X this month" figure. Returns month-to-date and all-time tokens saved with their USD value (cold-start tokens priced at the input-token tier the model would otherwise re-ingest). Pass `userId` to scope to one tenant member (the share-card number); omit it for the whole-tenant total plus a month-to-date per-member breakdown (`byUser`, highest first). Powers the dashboard /savings view and the /savings/card share image.',
    inputSchema: {
      type: 'object',
      properties: {
        userId: { type: 'string', description: 'Scope to one tenant member (optional; default: whole-tenant total + per-member breakdown)' },
      },
    },
  },
  {
    name: 'activation_funnel',
    description: 'The activation funnel — privacy-respecting product analytics with NO third-party tracker. Returns the tenant\'s own onboarding journey (steps signup → init → first_brain_boot → first_brain_delta → wrapup_merge, which are reached, when, and activation %). Pass `fleet:true` for the operator/product rollup instead: distinct tenants at each step, per-step conversion, and the headline `activationRate` (activated ÷ signed-up). Pass `selfServe:true` for the plain sellable-product view instead: signup → init → first task shipped → retained (2nd task shipped), with the headline `conversionRate` (retained ÷ signed-up) — the self-serve conversion number, distinct from the continuity-aha activation rate. Pass `hostedBrain:true` for the cross-machine-sync conversion KPI (ADR-023 Slice P3): signups vs. distinct tenants who completed their first hosted-brain provision, with the headline `conversionRate`. Pass `dropoff:true` for the operator activation-journey drop-off report instead (dashboard /analytics/funnel): the signup → project-connected → first-task-executed → first-task-shipped funnel with an explicit per-stage droppedOff count/%, the `worstStage` (largest leak), and the SAME funnel broken out per signup cohort (`cohort:"month"` default or `"week"`, `sinceDays` bounds the window) — the where-do-signups-fall-out view, distinct from the continuity-aha and self-serve funnels. Milestones are stamped first-touch from existing gateway chokepoints (ADR-014 usage-metering write path) and surfaced on the dashboard /analytics page.',
    inputSchema: {
      type: 'object',
      properties: {
        fleet: { type: 'boolean', description: 'Return the cross-tenant fleet rollup + activation rate instead of this tenant\'s own journey (operator view; default false)' },
        sinceDays: { type: 'number', description: 'For the fleet rollup and drop-off views — bound to milestones that occurred in the last N days (optional)' },
        selfServe: { type: 'boolean', description: 'Return the self-serve conversion funnel instead (signup → init → first task shipped → retained); takes precedence over `fleet` (default false)' },
        hostedBrain: { type: 'boolean', description: 'Return the cross-machine-sync (hosted brain) conversion funnel instead (signup → first hosted-brain provision); takes precedence over `fleet`/`selfServe` (default false)' },
        dropoff: { type: 'boolean', description: 'Return the operator activation-journey drop-off + signup-cohort report instead (signup → init → first_task → first_ship with per-stage droppedOff, worstStage, and per-cohort funnels); takes precedence over the other views (default false)' },
        cohort: { type: 'string', enum: ['month', 'week'], description: 'For `dropoff` only — signup-cohort granularity (default month)' },
      },
    },
  },
  {
    name: 'perf_stats',
    description: 'Gateway hot-path performance meter. Every MCP tool call is timed at the single executeTool chokepoint; this returns the live in-process rollup: per-tool count / avg / p50 / p95 / p99 / max latency (ms), the aggregate p95, a slow-query log of the most recent calls over the slow threshold (default 500ms, MYAI_SLOW_QUERY_MS), and `hotPaths` (the tools accumulating the most slow hits). Surfaced on the dashboard /analytics "Gateway performance" card. In-process + bounded — no DB write on the hot path, so it never adds latency; state resets on gateway restart (this is a live operational meter, not a historical store).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'slo_status',
    description: 'Per-route SLO alerting status. Returns the active SLO configuration (default p95-latency + error-rate thresholds, per-route overrides, min-sample floor, cooldown), and — evaluating the live perf meter right now — the routes currently breaching their SLO. The gateway fires cooldown-guarded Telegram alerts on breach (via the notification engine); this tool is the read-only view of that alerter. Disable alerting with SLO_ALERTS_DISABLED=1; tune with MYAI_SLO_P95_MS / MYAI_SLO_ERROR_RATE_PCT / MYAI_SLO_ROUTES (JSON per-route overrides) / MYAI_SLO_MIN_SAMPLES / MYAI_SLO_COOLDOWN_MIN.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'canary_status',
    description: 'Synthetic-canary probe status. The gateway proactively runs a scheduled end-to-end synthetic transaction through the control plane — signup → task dispatch → runner pickup (tasks_claim) → ship (review→done) — in a fully isolated, auto-purged synthetic tenant, and alerts via the notification engine (+ Telegram/Slack) when a stage fails or degrades past its latency budget. Distinct from slo_status (reactive, needs real traffic). Returns the active configuration (cadence, per-stage budgets, cooldown, degraded-streak threshold), the latest run (per-stage pass/fail + latency vs budget), and the bounded run history. Disable with SYNTHETIC_CANARY_DISABLED=1; tune with MYAI_CANARY_INTERVAL_MIN / MYAI_CANARY_BUDGETS_MS (JSON per-stage ms) / MYAI_CANARY_COOLDOWN_MIN / MYAI_CANARY_DEGRADED_STREAK.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'repos_card_list',
    description: 'List the app-directory cards for every tracked repo — the one-point pointer showing each app\'s localhost address, app/api URLs, MongoDB (non-secret label), Vercel/DNS URLs, short description, and rolling last-update status. Populated by each repo on `wrap up`.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'repos_card_upsert',
    description: 'Create or update THIS repo\'s app-directory card. Only provided fields are written (partial update), so a wrap-up can refresh just the status without clobbering the URLs. Store NON-SECRET values only for `mongo` (e.g. host + db name, never a connection string with credentials).',
    inputSchema: {
      type: 'object',
      properties: {
        repoName: { type: 'string', description: 'Repo name (unique key, e.g. git basename)' },
        description: { type: 'string', description: 'Short one-line description of the app' },
        group: { type: 'string', description: 'Optional grouping label' },
        localhostUrl: { type: 'string', description: 'Local dev address, e.g. http://localhost:3000' },
        appUrl: { type: 'string', description: 'Production app URL' },
        apiUrl: { type: 'string', description: 'API base URL' },
        mongo: { type: 'string', description: 'NON-SECRET Mongo label, e.g. "Atlas cluster0 / db myapp" or "local :27017/myapp"' },
        vercelUrl: { type: 'string', description: 'Vercel deployment URL' },
        dnsUrl: { type: 'string', description: 'Custom domain / DNS URL' },
        lastStatus: { type: 'string', description: 'Rolling status free-text (git summary / what last shipped)' },
        lastStatusLevel: { type: 'string', enum: ['ok', 'warn', 'error', 'unknown'], description: 'Status dot colour' },
        reportedBy: { type: 'string', description: 'Agent/profile updating the card' },
        commitsAhead: { type: 'number', description: '`git rev-list --count origin/main..origin/test` — how many unshipped commits are sitting on test' },
      },
      required: ['repoName'],
    },
  },
  {
    name: 'new_app',
    description: 'Spin up a brand-new app from a plain-English idea: drives agentFlow\'s idea→app pipeline (project create + auto-run codegen→runner bridge) and registers the generated repo in the gateway app-directory so it shows on the dashboard. Backs the `myai new-app "<idea>"` CLI command. Requires AGENTFLOW_URL + AGENTFLOW_TOKEN env for the trigger; the card is registered regardless so the app is always tracked.',
    inputSchema: {
      type: 'object',
      properties: {
        idea: { type: 'string', description: 'Plain-English description of the app to build' },
        name: { type: 'string', description: 'Optional explicit project/repo name (defaults to a slug of the idea)' },
        group: { type: 'string', description: 'Optional directory grouping label (default "Generated")' },
        trigger: { type: 'boolean', description: 'Start agentFlow\'s full auto-run pipeline immediately (default true). When false, only create the project + register the card.' },
      },
      required: ['idea'],
    },
  },
  // ── CONNECTORS (bundled MCP connector set + per-tenant manager) ──
  {
    name: 'connectors_list',
    description: 'List this tenant\'s MCP connectors — the curated bundled set (betaC gateway, Context7, shadcn/ui, Playwright, GitHub, Vercel, Dropbox) plus any custom connectors. Auto-seeds the bundle on first read so a fresh install is never empty. Each entry shows transport (http/stdio), enabled state, source (bundled/custom), and any env vars (e.g. a GitHub PAT) the operator still needs to supply.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'connectors_seed_defaults',
    description: 'Seed (or refresh) the curated default MCP connector bundle for this tenant so a fresh betaC install has working connectors day one. Idempotent — bundled catalog fields are refreshed but an existing connector\'s enabled toggle is preserved. Returns counts of newly seeded vs already present.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'connectors_set',
    description: 'Create or update a connector. For a CUSTOM connector supply transport + url (http) or command/args (stdio). For a BUNDLED connector you can pass just {key, enabled} to toggle it without resupplying catalog fields.',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'Connector slug (also the key under mcpServers in .mcp.json)' },
        label: { type: 'string', description: 'Display label' },
        category: { type: 'string', description: 'framework | docs | design | browser | vcs | deploy | storage | custom' },
        transport: { type: 'string', enum: ['http', 'stdio'], description: 'http (url) or stdio (command/args)' },
        description: { type: 'string' },
        url: { type: 'string', description: 'http transport — MCP endpoint URL' },
        command: { type: 'string', description: 'stdio transport — launch command, e.g. npx' },
        args: { type: 'array', items: { type: 'string' }, description: 'stdio transport — command args' },
        env: { type: 'object', description: 'Env passed to the server / http headers (values may be ${VAR})' },
        requiresEnv: { type: 'array', items: { type: 'string' }, description: 'Env var names the operator must supply' },
        enabled: { type: 'boolean', description: 'Whether the connector is active' },
      },
      required: ['key'],
    },
  },
  {
    name: 'connectors_toggle',
    description: 'Enable or disable a connector by key. Convenience over connectors_set for the dashboard toggle.',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string' },
        enabled: { type: 'boolean' },
      },
      required: ['key', 'enabled'],
    },
  },
  {
    name: 'connectors_remove',
    description: 'Remove a connector. Custom connectors are deleted; bundled connectors are disabled instead (a re-seed would otherwise bring them back). Returns whether it was removed vs disabled.',
    inputSchema: {
      type: 'object',
      properties: { key: { type: 'string' } },
      required: ['key'],
    },
  },
  {
    name: 'connectors_mcp_config',
    description: 'Build an .mcp.json-shaped object from this tenant\'s ENABLED connectors — the artifact a scaffolded project or CLI session consumes to get working connectors day one.',
    inputSchema: { type: 'object', properties: {} },
  },
  // ── FLEET RUN (morning "agent mode -resume all" console) ──
  {
    name: 'fleet_run_start',
    description: 'Open a fleet morning-sweep run. The master repo aggregates each managed repo\'s overnight state (commits / open PRs / runner activity / queued review+blocked tasks) into repos[] with a per-repo recommendation. Renders live on the dashboard /fleet page. Keyed by runId (re-running the same runId replaces it).',
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string', description: 'Unique run id, e.g. "fleet-20260616-0830"' },
        type: { type: 'string', description: 'Run type (default morning-resume-all)' },
        machine: { type: 'string', description: 'Hostname the sweep ran on' },
        agent: { type: 'string', description: 'Agent/profile that opened the run' },
        repos: {
          type: 'array',
          description: 'Per-repo overnight state + recommendation',
          items: {
            type: 'object',
            properties: {
              repo: { type: 'string' },
              group: { type: 'string' },
              overnight: { type: 'string', description: 'One-line overnight summary' },
              recommendation: { type: 'string', description: 'ship | review | merge | fix | wrap-up | idle | attention' },
              branch: { type: 'string' },
              ahead: { type: 'number', description: 'commits test is ahead of main' },
              uncommitted: { type: 'number' },
              openPrs: { type: 'number' },
              reviewTasks: { type: 'number' },
              blockedTasks: { type: 'number' },
            },
            required: ['repo'],
          },
        },
      },
      required: ['runId', 'repos'],
    },
  },
  {
    name: 'fleet_run_repo_update',
    description: 'Update ONE repo\'s live progress within a fleet run as the operator approves and the agent executes an action (merge/fix/test/ship/wrap-up). Flips actionStatus and appends a detail line so the dashboard /fleet page reflects work in realtime.',
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string' },
        repo: { type: 'string' },
        decision: { type: 'string', description: 'What the operator chose' },
        action: { type: 'string', description: 'ship | fix | merge | test | wrap-up | skip' },
        actionStatus: { type: 'string', enum: ['pending', 'in-progress', 'done', 'failed', 'skipped'] },
        detail: { type: 'string', description: 'Rolling progress / result line' },
        prUrl: { type: 'string' },
        recommendation: { type: 'string' },
      },
      required: ['runId', 'repo'],
    },
  },
  {
    name: 'fleet_run_finish',
    description: 'Close a fleet run (status completed or aborted) and stamp the final summary.',
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string' },
        status: { type: 'string', enum: ['completed', 'aborted'] },
      },
      required: ['runId'],
    },
  },
  {
    name: 'fleet_run_latest',
    description: 'Get the most recent fleet run (what the dashboard /fleet page shows). Returns null if no run yet.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'fleet_run_list',
    description: 'List recent fleet runs (history of morning sweeps), most recent first.',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'number', description: 'Max runs (default 20)' } },
    },
  },
  // ── AGENTS / SKILLS ───────────────────────────────────
  {
    name: 'agents_list',
    description: 'List all loaded specialist agents with name, category, description, and tool count.',
    inputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string', description: 'Filter by category (core, swarm, dev, analysis, neural, github, ops, data, content)' },
      },
    },
  },
  {
    name: 'skills_list',
    description: 'List all loaded skills with name, description, and trigger keywords.',
    inputSchema: {
      type: 'object',
      properties: {
        agent: { type: 'string', description: 'Filter to skills owned by a specific agent (optional)' },
      },
    },
  },
  {
    name: 'agents_invoke',
    description: 'Invoke a specialist agent with a task message. Loads the agent\'s instructions as the system prompt, calls the configured LLM provider, and returns the response. Optionally injects memory_context for the target repo to ground the answer in current state.',
    inputSchema: {
      type: 'object',
      properties: {
        agent: { type: 'string', description: 'Agent name (e.g. solution-architect, security-specialist)' },
        message: { type: 'string', description: 'Task or question to send to the agent' },
        repo: { type: 'string', description: 'Repo name for memory context lookup (optional)' },
        includeMemoryContext: { type: 'boolean', description: 'Prepend memory_context block to the message (default false). Requires repo.' },
        maxTokens: { type: 'number', description: 'Max output tokens (default 4096)' },
        tier: { type: 'string', enum: ['budget', 'standard', 'premium', 'ultra', 'fable', 'kimi'], description: 'Explicit routing tier override (optional). Default: determined by agent name.' },
        workType: { type: 'string', enum: ['agentic-interactive', 'agentic-autonomous', 'frontend', 'backend', 'docs', 'chat', 'research', 'code-review', 'architecture', 'database', 'security', 'data-embeddings', 'summarize-extract'], description: 'Declared work-type hint (plan/MULTI_PROVIDER_ORCHESTRATION.md §3) — resolves to the doc\'s intended primary engine + first-hop failover. Below an explicit `tier` override, above agent-name routing (optional).' },
      },
      required: ['agent', 'message'],
    },
  },
  {
    name: 'skills_invoke',
    description: 'Invoke a skill with a task message. Loads the skill\'s playbook as the system prompt, calls the configured LLM provider, and returns the response.',
    inputSchema: {
      type: 'object',
      properties: {
        skill: { type: 'string', description: 'Skill name (e.g. owasp-audit, code-review)' },
        message: { type: 'string', description: 'Task or question to apply the skill to' },
        maxTokens: { type: 'number', description: 'Max output tokens (default 4096)' },
        tier: { type: 'string', enum: ['budget', 'standard', 'premium', 'ultra', 'fable', 'kimi'], description: 'Explicit routing tier override (optional). Default: determined by skill context.' },
        workType: { type: 'string', enum: ['agentic-interactive', 'agentic-autonomous', 'frontend', 'backend', 'docs', 'chat', 'research', 'code-review', 'architecture', 'database', 'security', 'data-embeddings', 'summarize-extract'], description: 'Declared work-type hint (plan/MULTI_PROVIDER_ORCHESTRATION.md §3) — resolves to the doc\'s intended primary engine + first-hop failover (optional).' },
      },
      required: ['skill', 'message'],
    },
  },
  // ── SCHEDULES ─────────────────────────────────────────
  {
    name: 'schedules_list',
    description: 'List schedules sorted by nextRun. Filter by enabled, kind (agent|skill|tool), or last run status.',
    inputSchema: {
      type: 'object',
      properties: {
        enabled: { type: 'boolean', description: 'Filter by enabled flag (optional)' },
        kind: { type: 'string', enum: ['agent', 'skill', 'tool'], description: 'Filter by dispatch kind (optional)' },
        status: { type: 'string', enum: ['never', 'success', 'error'], description: 'Filter by last run status (optional)' },
        limit: { type: 'number', description: 'Max results (default 100)' },
      },
    },
  },
  {
    name: 'schedules_create',
    description: 'Create a new scheduled dispatch. kind=agent invokes a specialist via agents_invoke; kind=skill invokes a skill via skills_invoke; kind=tool dispatches an MCP tool directly with args parsed from the message field as JSON. Validates cron expression and computes nextRun.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Human-readable name' },
        cronExpr: { type: 'string', description: '5-field cron expression (min hour day month dow), e.g. "0 9 * * *" for 09:00 daily' },
        kind: { type: 'string', enum: ['agent', 'skill', 'tool'], description: 'Dispatch kind: agent | skill | tool' },
        target: { type: 'string', description: 'Agent/skill/tool name to dispatch (e.g. solution-architect, code-review, morning_sweep)' },
        message: { type: 'string', description: 'For agent/skill: the prompt. For tool: a JSON-encoded args object (e.g. \'{"topN":3}\')' },
        repo: { type: 'string', description: 'Optional repo for memory context (agent only)' },
        includeMemoryContext: { type: 'boolean', description: 'Inject repo memory context into the message (default false, agent only)' },
        enabled: { type: 'boolean', description: 'Whether the schedule fires (default true)' },
      },
      required: ['name', 'cronExpr', 'kind', 'target', 'message'],
    },
  },
  {
    name: 'schedules_update',
    description: 'Update a schedule by scheduleId. Recomputes nextRun if cronExpr changes. Pass only the fields you want to change.',
    inputSchema: {
      type: 'object',
      properties: {
        scheduleId: { type: 'string', description: 'Schedule ID to update' },
        name: { type: 'string' },
        cronExpr: { type: 'string', description: 'New cron expression — if changed, nextRun is recomputed from now' },
        message: { type: 'string' },
        repo: { type: 'string' },
        includeMemoryContext: { type: 'boolean' },
        enabled: { type: 'boolean' },
      },
      required: ['scheduleId'],
    },
  },
  {
    name: 'schedules_run_now',
    description: 'Dispatch a schedule immediately, bypassing nextRun. Updates lastRun/lastStatus but preserves the existing nextRun so the cron cadence is unaffected.',
    inputSchema: {
      type: 'object',
      properties: {
        scheduleId: { type: 'string', description: 'Schedule ID to dispatch now' },
      },
      required: ['scheduleId'],
    },
  },
  {
    name: 'schedules_delete',
    description: 'Delete a schedule by scheduleId. Removes it permanently from the queue.',
    inputSchema: {
      type: 'object',
      properties: {
        scheduleId: { type: 'string', description: 'Schedule ID to delete' },
      },
      required: ['scheduleId'],
    },
  },
  {
    name: 'schedules_seed',
    description: 'Idempotently seed the standard default schedules: morning_sweep_daily (09:00 UTC daily) and evening_sweep_daily (18:00 UTC daily), both kind=tool. Matches by name — never duplicates; schedules that already exist are left untouched and reported under "existing". Returns { created, existing, updated }.',
    inputSchema: {
      type: 'object',
      properties: {
        enabled: { type: 'boolean', description: 'Whether newly seeded schedules fire (default true)' },
      },
    },
  },
  // ── RECURRING RUNNER TASKS (cron-cadenced queue templates) ──
  {
    name: 'recurring_tasks_list',
    description: 'List recurring runner-task templates sorted by nextFireAt. A recurring task re-enqueues a one-shot queue Task on a cron cadence (e.g. nightly state rotation, weekly dep-scan) instead of the operator re-adding one-shots. Distinct from schedules_list: schedules dispatch MCP tools/agents in-gateway; recurring tasks enqueue WORK for the CLI runner.',
    inputSchema: {
      type: 'object',
      properties: {
        enabled: { type: 'boolean', description: 'Filter by enabled flag (optional)' },
        repo: { type: 'string', description: 'Filter by target repo (optional)' },
        limit: { type: 'number', description: 'Max results (default 100)' },
      },
    },
  },
  {
    name: 'recurring_tasks_create',
    description: 'Create a recurring runner-task template. On each cron fire the sweep enqueues a one-shot queue Task (source=scheduler, sourceId=recurringId) from this template for the CLI runner. Validates the cron expression and computes nextFireAt. overlapPolicy=skip (default) never enqueues while the previous instance is still open; overlapPolicy=stack always enqueues.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Human-readable name (e.g. nightly_state_rotation)' },
        cronExpr: { type: 'string', description: '5-field cron expression (min hour day month dow), e.g. "0 3 * * *" for 03:00 UTC nightly' },
        repo: { type: 'string', description: 'Repo the enqueued task targets' },
        title: { type: 'string', description: 'Title for each enqueued one-shot task' },
        description: { type: 'string', description: 'Task description/details (optional)' },
        priority: { type: 'string', enum: ['P0', 'P1', 'P2', 'P3'], description: 'Priority for enqueued tasks (default P2)' },
        assignedAgent: { type: 'string', description: 'Specialist agent hint for enqueued tasks (optional)' },
        recommendedModel: { type: 'string', description: 'Model hint for enqueued tasks (optional)' },
        jobClass: { type: 'string', description: 'Doorway API lane job class stamped on every enqueued task (review|audit|writer|digest|overflow; optional).' },
        notes: { type: 'string', description: 'Notes carried onto each enqueued task (optional)' },
        overlapPolicy: { type: 'string', enum: ['skip', 'stack'], description: 'skip (default): do not enqueue while the previous instance is still open. stack: always enqueue.' },
        enabled: { type: 'boolean', description: 'Whether the template fires (default true)' },
      },
      required: ['name', 'cronExpr', 'repo', 'title'],
    },
  },
  {
    name: 'recurring_tasks_update',
    description: 'Update a recurring runner-task template by recurringId (e.g. toggle enabled, change cadence or the task template). Recomputes nextFireAt if cronExpr changes. Pass only the fields you want to change.',
    inputSchema: {
      type: 'object',
      properties: {
        recurringId: { type: 'string', description: 'Recurring task ID to update' },
        name: { type: 'string' },
        cronExpr: { type: 'string', description: 'New cron expression — if changed, nextFireAt is recomputed from now' },
        repo: { type: 'string' },
        title: { type: 'string' },
        description: { type: 'string' },
        priority: { type: 'string', enum: ['P0', 'P1', 'P2', 'P3'] },
        assignedAgent: { type: 'string' },
        recommendedModel: { type: 'string' },
        jobClass: { type: 'string', description: 'Empty string clears it.' },
        notes: { type: 'string' },
        overlapPolicy: { type: 'string', enum: ['skip', 'stack'] },
        enabled: { type: 'boolean', description: 'Toggle the template on/off' },
      },
      required: ['recurringId'],
    },
  },
  {
    name: 'recurring_tasks_run_now',
    description: 'Fire a recurring template immediately, enqueuing its one-shot task now while preserving the existing nextFireAt (the cron cadence is unaffected — mirrors schedules_run_now). Honors the template\'s overlapPolicy.',
    inputSchema: {
      type: 'object',
      properties: {
        recurringId: { type: 'string', description: 'Recurring task ID to fire now' },
      },
      required: ['recurringId'],
    },
  },
  {
    name: 'recurring_tasks_delete',
    description: 'Delete a recurring runner-task template by recurringId. Already-enqueued one-shot tasks are untouched.',
    inputSchema: {
      type: 'object',
      properties: {
        recurringId: { type: 'string', description: 'Recurring task ID to delete' },
      },
      required: ['recurringId'],
    },
  },
  {
    name: 'recurring_tasks_sweep',
    description: 'Recurring-task sweep (scheduler/recurring-task-sweep.ts): finds every due, enabled recurring template ACROSS ALL TENANTS and enqueues each as a one-shot queue Task under its own tenant, advancing nextFireAt per its cron. Designed to run as a frequent cron schedule (kind=tool, target=recurring_tasks_sweep — seeded as recurring_task_sweep_5min) or on demand.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  // ── ENTITLEMENTS (central plan-entitlement service, read-only) ──
  {
    name: 'entitlements_status',
    description: 'The single plan-entitlement snapshot for the calling tenant — Solo/Team/Scale feature gating + repo/seat/off-hours-minutes/generation-credit quota limits and current usage. Same computation as the dashboard\'s GET /api/entitlements (core/entitlement-service.ts, composing billing.ts\'s subscription gate + entitlements.ts\'s per-dimension caps) — the source of truth for "is this tenant entitled to do X", replacing ad-hoc plan checks. Read-only; never gated for the local operator.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  // ── BUDGETS (read-only) ───────────────────────────────
  {
    name: 'budgets_status',
    description: 'Snapshot of the gateway LLM-spend budget: month-to-date and today\'s USD spend, configured caps, downgrade thresholds, and per-channel MTD breakdown when a per-channel cap is configured. Read-only. Returns zero spend with current config when budgets are disabled or MongoDB is unavailable.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'budgets_breakdown',
    description: 'Spend breakdown by provider, model, and channel. Defaults to month-to-date (UTC). Pass `from`/`to` ISO timestamps to query a different window. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'ISO timestamp (UTC) for the start of the window. Defaults to start of current UTC month.' },
        to: { type: 'string', description: 'ISO timestamp (UTC) for the end of the window. Defaults to now.' },
      },
    },
  },
  {
    name: 'budgets_suggestions',
    description: 'Learns from historical spend (BudgetUsage audit log) and SUGGESTS adjusted monthly/daily/per-channel caps — never auto-applies anything; caps stay env-driven. Each suggestion carries a recommendation (increase/decrease/keep/insufficient_data) and a rationale. Defaults to a 30-day lookback window; needs at least 7 distinct days of spend history to recommend a change. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        lookbackDays: { type: 'number', description: 'How many days of history to analyze. Defaults to 30.' },
      },
    },
  },
  // ── ACCOUNT USAGE LEDGER (multi-Mac phase 2) ─────────────
  {
    name: 'account_usage_record',
    description: 'Record per-ACCOUNT Claude/agy quota usage from one Mac (multi-Mac phase 2; plan/MULTI_MAC_SWARM_BRIEF.md). `buckets`: hourly token totals per account × host × model ({account, host, hour ISO, model, output, input, cacheCreate, cacheRead}) recomputed from that Mac\'s own transcripts (deduped by message.id) — upserted with $set, so re-pushing the same hour is idempotent. `readings`: REAL quota percentages ({account, host, source statusline|agy|operator, at, fiveHourPct, fiveHourResetsAt, sevenDayPct, sevenDayResetsAt, fablePct?, opusPct?}) from Claude Code\'s statusLine rate_limits, agy\'s quota file, or an operator /usage reading. `assets`: {account, kind full_reset|cloud_credit|spend_flag, usd?, expires?, active?, note?}. Pushed by scripts/usage_push.sh and scripts/usage_reading.sh. Distinct from usage_summary (product meter) and budgets_* (gateway LLM spend).',
    inputSchema: {
      type: 'object',
      properties: {
        buckets: { type: 'array', items: { type: 'object' }, description: 'Hourly token buckets (max 5000 per call).' },
        readings: { type: 'array', items: { type: 'object' }, description: 'Real quota readings (max 200 per call).' },
        assets: { type: 'array', items: { type: 'object' }, description: 'Account assets: banked full reset, cloud credit, spend flag (max 50).' },
      },
    },
  },
  {
    name: 'account_usage_status',
    description: 'Per-ACCOUNT quota view across ALL Macs: 5-hour and weekly used % (source real = fresh statusLine/agy reading ≤15 min; anchored = last real reading + fitted cost of tokens since; estimate = fitted cost since the window reset; unknown), each account\'s own reset times, operator per-model rows (Fable/Opus), the least-squares fit (k = % per weighted token, n readings), weighted token totals (5h / 7d, per host), hot (an interactive session refreshed its statusLine ≤30 min ago), headroom after the interactive reserve (default weekly 33% / 5h 40%), assets, flags (e.g. usage credits on with no limit) and recommendations (banked full reset, expiring cloud credit) — recommendations only, nothing is ever triggered. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        account: { type: 'string', description: 'Only this account (one of the lane names in this host\'s swarm config).' },
        reserveWeekly: { type: 'number', description: 'Interactive reserve fraction for the weekly window (default 0.33).' },
        reserveFiveHour: { type: 'number', description: 'Interactive reserve fraction for the 5-hour window (default 0.40).' },
      },
    },
  },
  // ── USAGE METER (product events, read-only — ADR-014 S2) ──
  {
    name: 'usage_summary',
    description: 'Product-usage meter (UsageEvent): summed quantity per group key for the tenant. Unlike budgets_* (LLM spend), this counts billable product units — runner tasks executed, off-hours minutes, apps generated, agents invoked. Group by event `type` (default), `day`, or `repo`. Pass `from`/`to` ISO timestamps to bound the window (half-open [from, to)). Read-only; returns empty totals when metering is disabled or MongoDB is unavailable.',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'ISO timestamp — window start (inclusive).' },
        to: { type: 'string', description: 'ISO timestamp — window end (exclusive).' },
        groupBy: { type: 'string', enum: ['type', 'day', 'repo'], description: "Group key. Defaults to 'type'." },
      },
    },
  },
  // ── SWEEPS / REPORTS ──────────────────────────────────
  {
    name: 'morning_sweep',
    description: 'Daily autonomous sweep: rank managed repos by attention score, ask a specialist agent (default project-manager) for a short brief on each top repo, compose a markdown report, and optionally deliver via Telegram. Designed to run as a cron schedule (kind=tool, target=morning_sweep) or on demand.',
    inputSchema: {
      type: 'object',
      properties: {
        topN: { type: 'number', description: 'How many top-priority repos to brief (default 3)' },
        agent: { type: 'string', description: 'Specialist agent for the per-repo brief (default project-manager)' },
        telegramChatId: { type: 'string', description: 'Telegram chat ID to deliver the report to. Falls back to TELEGRAM_DEFAULT_CHAT env var if omitted.' },
        briefMaxTokens: { type: 'number', description: 'Max tokens per-repo agent brief (default 600)' },
      },
    },
  },
  {
    name: 'evening_sweep',
    description: 'Daily evening summary: tasks completed today, LLM spend, repos worked on, and tomorrow\'s priority queue preview. Designed to run as a cron schedule (kind=tool, target=evening_sweep, e.g. "0 21 * * *" for 9pm) or on demand.',
    inputSchema: {
      type: 'object',
      properties: {
        telegramChatId: { type: 'string', description: 'Telegram chat ID for report delivery (optional, falls back to TELEGRAM_DEFAULT_CHAT)' },
        previewTopN: { type: 'number', description: 'How many repos to preview for tomorrow (default 3)' },
      },
    },
  },
  {
    name: 'data_retention_purge',
    description: 'Compliance data-retention sweep: deletes terminal-state Task rows past TASK_RETENTION_DAYS (default 90), terminal-state PlanDay rows past PLAN_RETENTION_DAYS (default 180), and audit-log day-files past AUDIT_RETENTION_DAYS (default 400). Any tenant flagged legalHold=true is excluded entirely from every collection. Designed to run as a daily cron schedule (kind=tool, target=data_retention_purge) or on demand.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'mrr_snapshot_sweep',
    description: 'Nightly MRR-snapshot job: persists one {tenantId, mrr, plan, capturedAt} document per non-deleted tenant for today (UTC), closing the gap where dashboard /revenue and /revenue/nrr could only read a single "now" MRR point per tenant. Idempotent — re-running the same UTC day upserts (overwrites) that day\'s row rather than duplicating it. Designed to run as a daily cron schedule (kind=tool, target=mrr_snapshot_sweep) or on demand.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'erasure_sweep',
    description: 'GDPR/CCPA self-serve erasure sweep: finds every account-erasure request (core/account-erasure.ts) past its grace window (ERASURE_GRACE_DAYS, default 14) and irreversibly purges the tenant\'s scoped data, scrubbing the tenant row to a PII-free tombstone. Each request is handled independently — one tenant\'s purge failure never blocks the rest. Designed to run as a daily cron schedule (kind=tool, target=erasure_sweep) or on demand.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'cancellation_purge_sweep',
    description: 'Billing-driven data-retention purge-on-cancel (core/tenant-lifecycle.ts): finds every tenant whose subscription-cancellation grace window (CANCELLATION_PURGE_GRACE_DAYS, default 30, started by the billing webhook on customer.subscription.deleted) has elapsed and irreversibly purges its scoped data — tasks/plans/schedules/directory cards/... (same collection set account-erasure.ts wipes) PLUS its audit trail — then scrubs the tenant row to a tombstone. Skips legal-hold tenants. Each tenant handled independently; one failure never blocks the rest. Designed to run as a daily cron schedule (kind=tool, target=cancellation_purge_sweep) or on demand.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'tenant_suspend',
    description: 'Operator action: suspend a tenant (status=suspended), instantly blocking every gateway API-key call (auth.ts) for that tenant. Idempotent; refuses an already-deleted tenant. Uses `targetTenantId` (not `tenantId`) because executeTool() unconditionally strips an inbound `tenantId` — this tool genuinely targets a DIFFERENT tenant than the operator\'s own ctx.',
    inputSchema: {
      type: 'object',
      properties: {
        targetTenantId: { type: 'string', description: 'Tenant to suspend' },
        reason: { type: 'string', description: 'Optional free-text reason, recorded on the audit trail' },
      },
      required: ['targetTenantId'],
    },
  },
  {
    name: 'tenant_reactivate',
    description: 'Operator action: restore a suspended tenant to status=active and clear any pending cancellation-purge schedule. Idempotent; refuses an already-deleted tenant. Uses `targetTenantId` (not `tenantId`) — see tenant_suspend.',
    inputSchema: {
      type: 'object',
      properties: {
        targetTenantId: { type: 'string', description: 'Tenant to reactivate' },
      },
      required: ['targetTenantId'],
    },
  },
  {
    name: 'task_lease_reap',
    description: 'Task-lease reaper (tasks/task-store.ts reapStaleLeases): finds every task stuck in status=working whose leaseUntil has passed — the runner that claimed it died or was killed mid-task and nothing ever requeued the TASK itself (runner-lease-store\'s TTL index only reaps the SLOT lease, letting a new runner start, while the task document stays frozen). Releases each through the same failTask path a genuine runner failure uses, so retryCount/backoff/maxRetries→dead_letter semantics are identical. Designed to run as a frequent cron schedule (kind=tool, target=task_lease_reap) or on demand.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  // ── HEALTH / MONITORING ──────────────────────────────
  {
    name: 'health_status',
    description: 'Comprehensive health check of the AI Management gateway and framework. Returns: gateway uptime, MongoDB connection status, vector corpus size, active schedules count, LLM provider status with resilience data (circuit breaker states, rate limiter stats), channel statuses, managed repo count, and memory usage. Use for production monitoring and debugging.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'provider_health',
    description: 'Get detailed resilience health for LLM providers. Shows per-provider circuit breaker state (closed/open/half-open), failure/success counts, rate limiter token availability, total acquired/rejected tokens, and failover-chain data (inter-hop backoff config, hops attempted/succeeded-as-fallback, hops dropped for retry-budget/cost-budget). The "all providers" response (no `provider` filter) also includes the chain-wide configured retry budget (`retryBudget.maxHops`), the most recent dropped fallback hops (`recentDroppedHops`), and the live tier-router decision feed (`recentRoutingDecisions` — provider/model/reason for recent real LLM calls, newest first). Optionally filter to a single provider.',
    inputSchema: {
      type: 'object',
      properties: {
        provider: { type: 'string', description: 'Optional provider name to filter: api, deepseek, moonshot, ollama, bridge, direct' },
      },
    },
  },
  {
    name: 'provider_reset',
    description: 'Manually reset a tripped circuit breaker for an LLM provider. Use when a provider has recovered but the circuit breaker has not timed out yet. Requires the provider name.',
    inputSchema: {
      type: 'object',
      properties: {
        provider: { type: 'string', description: 'Provider to reset: api, deepseek, moonshot, ollama, bridge, direct' },
      },
      required: ['provider'],
    },
  },
  {
    name: 'provider_maintenance_enter',
    description: 'Operator-initiated: put an LLM provider into maintenance mode for planned work. Distinct from the circuit breaker (which trips automatically on errors) — this is a deliberate drain. In-flight calls are left to finish; the provider reports "draining" until they complete, then "maintenance". New calls for that provider queue behind the gate and fail over to the next provider in the mode chain (recoverable error), or resume once maintenance ends if there is no chain. Reflected in provider_health / health_status for a dashboard banner.',
    inputSchema: {
      type: 'object',
      properties: {
        provider: { type: 'string', enum: ['api', 'deepseek', 'moonshot', 'ollama', 'bridge', 'direct'], description: 'Provider to place into maintenance: api, deepseek, moonshot, ollama, bridge, direct' },
        reason: { type: 'string', description: 'Optional operator-supplied reason (e.g. "planned DeepSeek maintenance window")' },
        operator: { type: 'string', description: 'Optional operator identity, for audit' },
      },
      required: ['provider'],
    },
  },
  {
    name: 'provider_maintenance_exit',
    description: 'End an operator-initiated maintenance window for an LLM provider — resumes normal dispatch and immediately releases any calls queued behind the maintenance gate.',
    inputSchema: {
      type: 'object',
      properties: {
        provider: { type: 'string', enum: ['api', 'deepseek', 'moonshot', 'ollama', 'bridge', 'direct'], description: 'Provider to resume: api, deepseek, moonshot, ollama, bridge, direct' },
      },
      required: ['provider'],
    },
  },
  {
    name: 'fleet_maintenance_enter',
    description: 'Operator kill-switch: pause task claims for every runner across the whole fleet (all repos, all machines) — so the gateway can be safely deployed or autonomous work frozen without killing any runner process. A paused runner simply sees an empty queue on its next fire; nothing crashes or errors. Distinct from provider_maintenance_enter (drains one LLM provider) and per-tenant rate limiting (throttles volume, does not stop claims) — this is a hard stop on all claimTask calls fleet-wide. Idempotent: calling again while already active reschedules reason/operator/resumeAt in place. Optionally schedule an auto-resume with resumeAt (or resumeInMinutes) instead of requiring a manual fleet_maintenance_exit. Reflected in health_status for a dashboard banner.',
    inputSchema: {
      type: 'object',
      properties: {
        reason: { type: 'string', description: 'Optional operator-supplied reason (e.g. "gateway redeploy")' },
        operator: { type: 'string', description: 'Optional operator identity, for audit' },
        resumeAt: { type: 'string', description: 'Optional ISO-8601 timestamp to auto-resume at (schedulable maintenance window)' },
        resumeInMinutes: { type: 'number', description: 'Optional shorthand for resumeAt — auto-resume this many minutes from now' },
      },
    },
  },
  {
    name: 'fleet_maintenance_exit',
    description: 'End the fleet-wide maintenance window immediately, resuming task claims for every runner. No-op-safe if the fleet was not paused.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  // ── ROUTING / DISPATCH ─────────────────────────────────
  {
    name: 'routing_info',
    description: 'Get the current LLM routing decision for a given context. Shows which provider and model would be selected for a specific tier, agent, channel, or tool. Useful for debugging routing decisions and understanding cost implications.',
    inputSchema: {
      type: 'object',
      properties: {
        tier: { type: 'string', enum: ['budget', 'standard', 'premium', 'ultra', 'fable', 'kimi'], description: 'Explicit routing tier (optional)' },
        workType: { type: 'string', enum: ['agentic-interactive', 'agentic-autonomous', 'frontend', 'backend', 'docs', 'chat', 'research', 'code-review', 'architecture', 'database', 'security', 'data-embeddings', 'summarize-extract'], description: 'Declared work-type hint (plan/MULTI_PROVIDER_ORCHESTRATION.md §3) — takes priority over complexityLevel/tool/agent/channel, below an explicit tier (optional)' },
        agent: { type: 'string', description: 'Agent name — affects tier selection (optional)' },
        channelType: { type: 'string', description: 'Channel type: telegram, scheduler, mcp, websocket (optional)' },
        tool: { type: 'string', description: 'MCP tool name being executed (optional)' },
        complexity: { type: 'number', description: 'Task complexity score 0-1 (optional, >= 0.8 upgrades tier)' },
        complexityLevel: { type: 'string', enum: ['trivial', 'low', 'standard', 'high', 'critical'], description: 'Named complexity bucket (plan/jam/multi-lane-distribution.md) — takes priority over agent/channel/tool (optional)' },
        mode: { type: 'string', enum: ['runner', 'interactive'], description: 'Execution mode for complexityLevel resolution — defaults to runner for the scheduler channel, interactive otherwise (optional)' },
      },
    },
  },
  {
    name: 'routing_config',
    description: 'Get the full routing configuration including tier definitions, agent-to-tier mappings, channel overrides, and tool routing rules. Read-only inspection of the LLM routing table for dashboards and debugging.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'dispatch_cycle',
    description: 'Run one autonomous dispatch cycle: picks pending tasks from the queue, selects appropriate specialist agents, dispatches them, and reports results. Used by the scheduler for daily autonomous work or invoked manually. Respects budget caps.',
    inputSchema: {
      type: 'object',
      properties: {
        maxTasks: { type: 'number', description: 'Max tasks to process in this cycle (default 3)' },
        dailySpendCapUsd: { type: 'number', description: 'Skip dispatch if daily spend exceeds this USD amount (optional)' },
        telegramChatId: { type: 'string', description: 'Telegram chat ID for progress notifications (optional)' },
      },
    },
  },
  {
    name: 'inline_execute',
    description: 'In-gateway inline execution lane (ADR-018): run short deterministic pending tasks in-process via a whitelisted tool — no CLI-runner fire and no LLM spend. Only tasks carrying an explicit [inline:<op>] marker (op ∈ reprioritize, health, reindex, seed-schedules, usage-summary, repo-status) are eligible. Feature-flagged (INLINE_EXEC_ENABLED, default off → no-op) and quota-bounded (INLINE_EXEC_QUOTA per rolling window). Ineligible tasks are left for the CLI runner / dispatch worker.',
    inputSchema: {
      type: 'object',
      properties: {
        maxTasks: { type: 'number', description: 'Max eligible tasks to run this cycle, 1-50 (default 10; also bounded by remaining quota)' },
        repo: { type: 'string', description: 'Restrict to one repo (optional)' },
      },
    },
  },
  // ── FLEET / PATTERNS / STANDING AGENTS ───────────────
  {
    name: 'fleet_overview',
    description: 'One-call fleet-wide dashboard: managed repo count + health summary, task queue totals by status, active schedule count, today\'s LLM spend, and top 3 repos needing attention. Ideal for Telegram status checks or quick session starts. Gracefully degrades if DB is unavailable.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'pattern_analyze',
    description: 'Analyze SONA patterns from the memory/patterns/ store. Lists patterns with confidence scores, usage counts, and staleness (days since last used). Sorted by effectiveness (confidence × usageCount). Filter by category, tag, or minimum confidence threshold.',
    inputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string', description: 'Filter by pattern category (optional)' },
        tag: { type: 'string', description: 'Filter by tag (optional)' },
        minConfidence: { type: 'number', description: 'Minimum confidence threshold 0–1 (default 0)' },
        limit: { type: 'number', description: 'Max results (default 20)' },
      },
    },
  },
  {
    name: 'standing_agents_status',
    description: 'Status of all standing agent schedules: which standing agents are configured, their cron expressions, last run time/status, next run time, and whether they are enabled. Cross-references loaded agents against schedules; agents with no schedule are marked "unscheduled".',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  // ── NOTIFICATIONS ─────────────────────────────────────
  {
    name: 'notifications_send',
    description: 'Send a notification to one or more channels (Telegram, Discord, etc.). Formats the message with a level icon, optional title, and source tag. Falls back gracefully if a channel fails — never throws. Returns per-channel send results.',
    inputSchema: {
      type: 'object',
      properties: {
        message: { type: 'string', description: 'The notification content' },
        channels: { type: 'array', items: { type: 'string' }, description: 'Channel types to send to (e.g. ["telegram", "discord"]). Defaults to all enabled channels.' },
        chatId: { type: 'string', description: 'Specific chat/channel ID. Defaults to TELEGRAM_DEFAULT_CHAT or DISCORD_DEFAULT_CHANNEL env vars.' },
        level: { type: 'string', enum: ['info', 'warning', 'error', 'critical'], description: 'Notification level — prefixes with an icon (default: info)' },
        title: { type: 'string', description: 'Optional bold title line' },
        source: { type: 'string', description: 'Where the notification originated (e.g. webhook, health-alert, scheduler)' },
      },
      required: ['message'],
    },
  },
  {
    name: 'operator_notify',
    description: 'Tell the operator something that needs them — it reaches their phone (web push) even while a dashboard tab is open, plus the in-app bell and history. Kinds: waiting (a question only they can answer), release_done / release_failed (a production release), lane_stuck (a lane blocked or not moving), merge_go (a merge that needs them). Quiet hours and their "Needs you" preference still apply. Workstreams send waiting/blocked on their own; use this for releases, merges and watchdogs. Tenant-scoped.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['waiting', 'release_done', 'release_failed', 'lane_stuck', 'merge_go'] },
        title: { type: 'string', description: 'One plain line, e.g. "myAI 1.4 is live".' },
        message: { type: 'string', description: 'Optional detail (one or two plain sentences).' },
        url: { type: 'string', description: 'In-app page to open from the notification, e.g. "/swarm" or "/?stream=<id>". Same-origin paths only.' },
      },
      required: ['kind', 'title'],
    },
  },
  {
    name: 'notifications_history',
    description: 'Retrieve recent notification history from the database. Returns an empty array if DB is not connected.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Max entries to return (default 20)' },
      },
    },
  },
  {
    name: 'notifications_test',
    description: 'Send a test notification to verify channel connectivity. Sends "Test notification from myAI gateway" with level info.',
    inputSchema: {
      type: 'object',
      properties: {
        channel: { type: 'string', description: 'Channel to test (default: telegram)' },
      },
    },
  },
  // ── HEALTH ALERTS ────────────────────────────────────
  {
    name: 'health_alerts_status',
    description: 'Get the latest health check result and alerting status. Returns the most recent HealthCheckResult (or null if never run), plus whether alerting is active, the check interval, dedup window, and tracked alert count.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'health_alerts_run',
    description: 'Force an immediate health check cycle. Runs all probes (gateway, MongoDB, LLM providers, repos, scheduler, Docker), evaluates alert deduplication, and sends Telegram alerts for any degraded or unhealthy checks. Returns the full HealthCheckResult.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  // ── BRAIN (git-versioned agent memory — BRAIN B2) ─────
  // Server-side git ops against the brain repo (plan/jam/brain-layer.md).
  // Agents call these tools; they NEVER touch the brain repo directly.
  {
    name: 'brain_status',
    description: 'Brain store status: location, current branch, namespaces, atom counts (sessions/handoffs/memory), open session/idea branches, pending stashes, last commit. The brain is the git-versioned agent memory — sessions = commits, wrap up = merge, main = the consolidated truth agents boot from.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'brain_health',
    description: 'Composite brain health index (BRAIN health-score): ONE 0-100 score + grade (excellent/good/fair/poor) rolling up freshness (days since last brain commit), coverage gaps (namespaces with atoms but no compiled brief/working yet), contradictions (divergent-brain merge/reconcile events in a trailing 30-day window), and recall hit-rate (the recall_session eval harness\'s tracked baseline, when one exists). Also returns the recent trend (recorded snapshots, one-per-hour throttled) so `myai brain status` and the dashboard can render a trend line. Distinct from per-atom recall analytics (most-recalled/staleness heatmap) — this is the one number to watch over time, not a breakdown.',
    inputSchema: {
      type: 'object',
      properties: {
        record: { type: 'boolean', description: 'Append a trend snapshot (default true, throttled to one per hour). Pass false for a read-only preview.' },
      },
    },
  },
  {
    name: 'brain_recall_analytics',
    description: 'Per-atom recall analytics over the W3.3 live-recall telemetry log — the breakdown brain_health deliberately is NOT. Joins the recorded context_boot/brain_search/brain_delta recall events against a scan of the atom store and returns: most-recalled atoms (recall counts, per-tool split, chosen-vs-candidate, first/last recalled), a staleness heatmap (atom age × last-recall recency buckets, so "old but still recalled" separates from "old and cold"), and never-recalled DEAD atoms (unpinned, older than minDeadAgeDays) surfaced as a gc-actionable report: gc.candidatePaths carries repo-relative atom paths in exactly the BrainGcPlan format for `brain gc` / the operator to review and prune. Conservative by design — pinned atoms are never dead, fresh atoms are never dead, and an empty telemetry log yields zero candidates (no observations ≠ evidence of death). Read-only: telemetry log + directory walk; never mutates the brain.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Scope the atom scan to one repo namespace (repos/<ns>/ only). Omit for the whole store including cross-repo memory/ atoms.' },
        topLimit: { type: 'number', description: 'Max most-recalled rows returned (default 20)' },
        deadLimit: { type: 'number', description: 'Max dead-atom detail rows returned (default 50); gc.candidatePaths is always the full list' },
        minDeadAgeDays: { type: 'number', description: 'Never-recalled atoms younger than this many days are excluded from the dead list (default 14)' },
      },
    },
  },
  {
    name: 'brain_manifest',
    description: 'Control-plane boot manifest (BRAIN B2): "know where what is without reading it." A tiny table-of-contents over the stores the 3-plane router dispatches against (brain-git, repo-sqlite-index, atlas-vectors — each with its fetch tools), this brain\'s namespaces (name + hasBrief/hasWorking + atom counts + `lastAnchor`, NO bodies), the cross-repo memory atom count, and `freshnessSha` (the brain main HEAD SHA to anchor a later brain_delta({since})). BRAIN-2: each namespace\'s `lastAnchor` is the SHA that repo\'s own last `brain_merge` landed at — pass it (or omit `since` entirely, since `brain_delta({repo})` now defaults to it) for that repo\'s zero-file-read returning-boot catch-up. Extends ADR-020\'s tiered topic index one level up — which store/namespace to descend into, not which topic within one. Cheap by construction: directory listings + git rev-parse only, never an atom read.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'brain_bandit_stats',
    description: 'Read-only snapshot of the BRAIN B-7 retrieval_bandit\'s current state (bandit_arms table): per query context, which retrieval config (k, rerank on/off) the bandit currently favors (argmax-exploit pick), the per-arm pull counts and mean reward backing that pick, and total pulls. Shells out to `retrieval_bandit.py --summary` against this repo\'s index DB — never mutates bandit_arms, unlike the offline replay_tune() pass. `available:false` when the repo has never been indexed (no state/.repo_index.sqlite3 yet) or the bandit has no recorded pulls.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'brain_router_train_readiness',
    description: 'Router-training readiness (BRAIN B-7.1): labeled route-prediction traces banked (live route_eval rows with a resolved top-1 + the one-time harvested spike file) vs the 500-trace LoRA training floor, plus the trailing ingestion rate and ETA to that floor. Shells out to `brain_router_train_ready.py --json` against this repo\'s index DB — a readiness CHECK only: never trains, never writes (training stays gated/manual in train_router_lora.py). `available:false` when the repo has never been indexed (no state/.repo_index.sqlite3 yet).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'brain_explore',
    description: 'Read-only browsable snapshot of the brain for the dashboard /brain explorer: namespaces with per-kind atom counts, a recent slice of the actual atoms (parsed frontmatter, newest first), open stashes with body previews, session/idea branches, recent commits, and the code↔memory provenance recorded on HEAD. Pure inspection — never checks out, merges, or writes.',
    inputSchema: {
      type: 'object',
      properties: {
        atomLimit: { type: 'number', description: 'Max recent atoms to return (default 60, cap 200)' },
        sections: {
          type: 'array',
          items: { type: 'string', enum: ['atoms', 'stashes', 'provenance'] },
          description: 'Which EXPENSIVE sections to compute — one per dashboard tab. Omit for all (default). Namespaces, totals, branches, recent commits and the open-stash count are always returned; these three cost per-atom reads or extra git calls, so an off-tab load can skip them (e.g. [] for Overview, ["provenance"] for the provenance tab).',
        },
      },
    },
  },
  {
    name: 'brain_commit',
    description: 'Commit one append-only memory atom to the brain on the current branch. Atoms are immutable — identical re-writes dedup to a no-op; changed content becomes a NEW atom. kind=memory atoms are cross-repo (omit repo); session/handoff atoms live under their repo namespace (auto-created). Pass `topic` (ADR-020: a controlled tag — runner-ops, cost-policy, gateway-infra, go-live, continuity, distribution, billing, brain, security, docs — extensible) so the atom is indexed into the GOLD/SILVER topic hierarchy; omitting it defaults to \'general\' and returns a lint warning. Pass `supersedes` (slug or sha8 of a prior atom) to RETIRE that atom from the hot path — the structural fix for ACTION-section bloat (no keep-last-N cap); the superseded atom stays in history (rollup/BRONZE). Pass code_* to stamp code↔memory provenance (BRAIN B5). kind=session atoms also get a non-blocking quality lint — the atom still commits; check `lint.warnings` and prompt for enrichment if non-empty.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['session', 'handoff', 'memory'], description: 'Atom kind: session block, handoff entry, or cross-repo memory fact' },
        repo: { type: 'string', description: 'Project namespace (required for session/handoff; omit for cross-repo memory)' },
        slug: { type: 'string', description: 'Short human label — slugified into the filename' },
        content: { type: 'string', description: 'The atom body (markdown)' },
        topic: { type: 'string', description: 'ADR-020 topic tag (controlled set: runner-ops, cost-policy, gateway-infra, go-live, continuity, distribution, billing, brain, security, docs — extensible). Missing → \'general\' + a lint warning.' },
        supersedes: { type: 'string', description: 'ADR-020: slug or sha8 of a prior atom this one replaces. Retires it from the GOLD/SILVER hot path (stays in rollup/BRONZE history).' },
        pin: { type: 'boolean', description: 'Mark this atom load-bearing at write time: the distiller NEVER drops it (exempt from supersession retirement, near-dup collapse, and budget cuts — renders in the dedicated pinned section of brief/working), and recall ranking never age-decays it. Pin an EXISTING atom with brain_pin instead.' },
        code_repo: { type: 'string', description: 'Provenance: code repo name (defaults to `repo`)' },
        code_branch: { type: 'string', description: 'Provenance: code branch the work happened on (e.g. test)' },
        code_sha: { type: 'string', description: 'Provenance: code HEAD SHA at write time' },
        code_commits: { type: 'array', items: { type: 'string' }, description: 'Provenance: code commit SHAs this session produced' },
      },
      required: ['kind', 'slug', 'content'],
    },
  },
  {
    name: 'brain_observe',
    description: 'Append one raw observation record to the zero-LLM ring-buffer capture buffer (BRAIN W1.1/W1.4) — the MCP-tool twin of the `hooks/post-tool/07-brain-observe.sh` PostToolUse hook, for agents that don\'t run Claude Code hooks (Gemini/Codex/opencode connected via `myai connect-agent`). Same JSONL shape, same per-repo/per-session file, same bounded rotation — one buffer, fed from either path, so no connected agent\'s session is silently lost. This is scratch capture, NOT a committed atom: it is never git-added and is not a substitute for `brain_commit` — a future distiller folds it into real atoms.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Project namespace (matches the repo folder name the hook uses — same string lands on the same buffer file)' },
        session: { type: 'string', description: 'Caller session id. Omit to fall back to an hour-bucketed key (imperfect but distinct across concurrent callers).' },
        tool: { type: 'string', description: 'Name of the tool call being observed' },
        target: { type: 'string', description: 'Short description of what was acted on (path, command, query, …) — truncated to 300 chars' },
        exit: { type: 'string', enum: ['ok', 'error', 'unknown'], description: 'Outcome of the observed call (default: unknown)' },
        files: { type: 'array', items: { type: 'string' }, description: 'Files touched by the observed call, if known' },
      },
      required: ['repo', 'tool'],
    },
  },
  {
    name: 'brain_stash',
    description: 'Freeze a context payload and walk away: the stash is committed to the brain\'s MAIN branch (not the session branch), so ANY later session — different agent, device, or branch — can brain_pop it and resume. Not git-stash: it survives across processes and machines.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Short label to pop it by later' },
        content: { type: 'string', description: 'The frozen context (markdown): what you were doing, next steps, open questions' },
        repo: { type: 'string', description: 'Project this context belongs to (optional)' },
      },
      required: ['slug', 'content'],
    },
  },
  {
    name: 'brain_pop',
    description: 'Pop the newest brain stash (or the newest one matching slug): returns the frozen context and removes the entry from main with a normal commit. Use after brain_status shows pending stashes.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Pop the newest stash with this slug (default: newest of all)' },
      },
    },
  },
  {
    name: 'brain_pin',
    description: 'Pin a load-bearing EXISTING atom (by content sha8 or repo-relative atom path) so the distiller NEVER drops it: pinned atoms are exempt from supersession retirement, near-duplicate collapse, and budget-driven omission — they render first in a dedicated "pinned" section of brief.md (GOLD) and working.md (SILVER) — and recall ranking never age-decays them. The pin is a tiny registry marker committed to brain main (pins/<sha8>.md); the atom itself stays immutable. Content-addressed: every atom sharing the sha8 is pinned. Idempotent; throws if no such atom exists on main. New atoms can be pinned at write time via brain_commit\'s `pin` flag instead.',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'Atom content sha8 (the 8-hex filename tail) or repo-relative atom path (memory/… or repos/<ns>/{sessions,handoffs}/…)' },
      },
      required: ['ref'],
    },
  },
  {
    name: 'brain_unpin',
    description: 'Remove a never-drop pin (by atom sha8 or path): deletes the pins/<sha8>.md registry marker from brain main with a normal commit. The atom itself is untouched — it simply becomes subject to normal distiller compaction (supersession, near-dup collapse, budget cuts) and recall age-decay again.',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'Atom content sha8 (8 hex chars) or atom path whose pin to remove' },
      },
      required: ['ref'],
    },
  },
  {
    name: 'brain_branch',
    description: 'Create or resume a brain branch. kind=idea (default): long-lived parallel thinking context idea/<slug> off main. kind=session: today\'s auto session branch session/<date>-<host>-<slug> (slug acts as the profile, e.g. cli).',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Idea slug (idea/<slug>) or session profile (default cli)' },
        kind: { type: 'string', enum: ['idea', 'session'], description: 'Branch family (default: idea)' },
      },
      required: ['slug'],
    },
  },
  {
    name: 'brain_checkout',
    description: 'Check out an existing brain branch: main, session/<...> or idea/<...>. Refuses unknown refs and anything outside those families.',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'Branch to check out (main | session/* | idea/*)' },
      },
      required: ['ref'],
    },
  },
  {
    name: 'brain_merge',
    description: 'Merge a session or idea branch into main (--no-ff) — what wrap-up calls. Session branches are deleted after the merge; idea branches survive (long-lived). Defaults to the CURRENT branch. Conflicts abort cleanly and leave the branch unmerged. BRAIN-2: also stamps the resulting main SHA as the delta anchor (`lastAnchor`) for every repo namespace this merge touched — surfaced in `brain_manifest`/`context_boot` and used automatically by a later `brain_delta({ repo })` call that omits `since`.',
    inputSchema: {
      type: 'object',
      properties: {
        branch: { type: 'string', description: 'Branch to merge (default: current branch)' },
      },
    },
  },
  {
    name: 'brain_log',
    description: 'Brain commit history (newest first): sha, date, subject. Scope with ref (branch/sha) and/or path (e.g. repos/<name>/sessions).',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'Branch or commit to log from (default: HEAD)' },
        path: { type: 'string', description: 'Limit to a path inside the brain (optional)' },
        limit: { type: 'number', description: 'Max commits (default 20, cap 200)' },
      },
    },
  },
  {
    name: 'brain_diff',
    description: 'What changed between two brain refs (default main..HEAD — what the current session has that main doesn\'t). Returns changed files + shortstat; pass patch=true for the unified diff (truncated at 20k chars).',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Base ref (default: main)' },
        to: { type: 'string', description: 'Target ref (default: HEAD)' },
        path: { type: 'string', description: 'Limit to a path inside the brain (optional)' },
        patch: { type: 'boolean', description: 'Include the unified patch (default false)' },
      },
    },
  },
  {
    name: 'brain_delta',
    description: 'Diff-only catch-up: "what changed in the brain since <sha>?" Pass the last-seen brain main SHA (`since`, remembered from a previous boot/delta) to get ONLY the delta — new atoms (content, capped), commits, and which compiled artifacts changed — a ~300-800 token payload instead of a full re-boot. BRAIN-2: `since` is optional when `repo` is scoped — omit it and the gateway resolves it itself from `lastAnchor`, the SHA that repo\'s own last `brain_merge` landed at (also readable up front via `brain_manifest`/`context_boot`), so a returning boot needs zero file reads and zero client-side SHA bookkeeping. No `since` and no stored anchor (this repo\'s first merge) degrades to the blank-agent path: the compiled ~150-token boot brief. Remember the returned `sha` as the next anchor if you want to pass it explicitly next time. Scope with `repo` to one namespace (+ cross-repo memory/). Pass `topic` (the session\'s actual working topic, an ADR-020 `BRAIN_TOPICS` slug) to rank returned atoms GOLD/SILVER/BRONZE-then-topic-match before falling back to recency — so an atom on an unrelated topic can\'t crowd a same-topic atom out of the budget.',
    inputSchema: {
      type: 'object',
      properties: {
        since: { type: 'string', description: 'Last-seen brain main SHA (optional when `repo` is set — defaults to that repo\'s stored lastAnchor; omit both for the blank-agent brief path)' },
        repo: { type: 'string', description: 'Scope to one repo namespace + cross-repo memory/ (optional) — also gates the since-omitted lastAnchor default' },
        budget: { type: 'number', description: 'Char budget for atom contents (default 3200 ≈ 800 tokens). The per-atom cap scales with it — max(900, budget/2) — so a larger budget returns a long wrap atom (and its trailing ACTION block) whole instead of a 900-char head.' },
        topic: { type: 'string', description: 'Session\'s current working topic (ADR-020 slug) — prioritizes topic-matched atoms in the returned order (optional)' },
      },
    },
  },
  {
    name: 'brain_lookup',
    description: 'Traverse the ADR-020 topic index instead of scanning it. Reads GOLD (the ~150-tok brief TOC), matches `topic` (exact) or `query` against the namespace\'s topic branches, and returns ONLY the matched SILVER section(s) — never loads branches that didn\'t match (O(1) root + O(1) branch, not O(n) over the whole namespace). No match → GOLD + the `availableTopics` list so you can pick a branch (never blank). `query` matching: when BRAIN_LOOKUP_EMBED=1, scores the query against topic-branch embeddings first (confidence-floored) so a paraphrase with no literal term overlap can still land the right branch; falls back to plain string/tag matching otherwise or when nothing clears the confidence floor. Use this for "what\'s the current X policy" lookups instead of grepping the archive.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repo namespace to look up within (required)' },
        query: { type: 'string', description: 'Free-text query — tag/term matched against topic names and section text' },
        topic: { type: 'string', description: 'Exact topic branch to descend into (skips query matching)' },
      },
      required: ['repo'],
    },
  },
  {
    name: 'brain_blame',
    description: 'Code↔memory provenance lookup (BRAIN B5). Forward: pass code_sha (full or ≥7-char prefix) to find the brain commits whose provenance stamps reference that code commit — "what was the agent thinking when it produced commit X", with the atom files (session logs) to read. Reverse: pass ref (a brain branch/commit, e.g. idea/<slug>) to list every code SHA its commits recorded — "what code did this line of thinking produce". Stamps come from brain_commit code_* args.',
    inputSchema: {
      type: 'object',
      properties: {
        code_sha: { type: 'string', description: 'Code commit SHA (or ≥7-char prefix) to trace back to brain commits' },
        ref: { type: 'string', description: 'Brain ref (branch/commit) to list recorded code SHAs for (default HEAD; mutually exclusive with code_sha)' },
        limit: { type: 'number', description: 'Max entries (default 50, cap 200)' },
      },
    },
  },
  {
    name: 'brain_entity',
    description: 'Cross-session ENTITY recall — "what changed about X" (BRAIN B10). A lightweight, deterministic temporal/entity layer over the brain (Graphiti-style: entities + time-stamped "touched" edges, extracted by plain regex — NO per-write LLM, no embeddings, no new storage). Pass `query` to get the entity records whose name matches (case-insensitive substring): each returns its timestamped touches with a snippet from every atom that mentioned it, so you can read what changed each time and when. Omit `query` to list the most-recently-touched entities (a map of what the brain knows). Entity kinds: repo (namespace), file (path mentioned), feature (atom slug + tag-style names), person (@mention), decision (ADR-*). Scope with `repo` and/or `kind`. The verbatim atoms stay the source of truth — this is an augmenting index, computed on read.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Entity name to recall (substring, case-insensitive). Omit for the recently-touched map.' },
        kind: { type: 'string', enum: ['repo', 'file', 'feature', 'person', 'decision'], description: 'Restrict to one entity kind (optional)' },
        repo: { type: 'string', description: 'Scope to one repo namespace + cross-repo memory/ (optional)' },
        limit: { type: 'number', description: 'Max entity records (default 20, cap 200)' },
        touchLimit: { type: 'number', description: 'Max touches per entity (default 25, cap 200)' },
        atomLimit: { type: 'number', description: 'Max recent atoms scanned (default 800, cap 5000)' },
      },
    },
  },
  {
    name: 'brain_timeline',
    description: 'Cross-session TEMPORAL recall — "when did I last touch Y" / recent activity (BRAIN B10). The time-ordered feed over the same lightweight entity index as brain_entity. Pass `entity` to get that entity\'s "touched" edges newest-first plus its first/last-touched timestamps — the direct answer to "when did I last touch Y". Omit `entity` for the recent cross-entity activity feed (optionally scoped by `kind`/`repo`) — a temporal overview of what has been worked on lately. Use `since` (a raw UTC stamp like 20260706T234100Z, e.g. a previous lastTouched) to get only newer events. Deterministic + extractive; augments the verbatim atoms, never replaces them.',
    inputSchema: {
      type: 'object',
      properties: {
        entity: { type: 'string', description: 'Entity to trace (substring, case-insensitive). Omit for the recent-activity feed.' },
        kind: { type: 'string', enum: ['repo', 'file', 'feature', 'person', 'decision'], description: 'Restrict to one entity kind (optional)' },
        repo: { type: 'string', description: 'Scope to one repo namespace + cross-repo memory/ (optional)' },
        since: { type: 'string', description: 'Only events strictly after this UTC stamp (YYYYMMDDTHHMMSSZ) (optional)' },
        limit: { type: 'number', description: 'Max events (default 40, cap 500)' },
        atomLimit: { type: 'number', description: 'Max recent atoms scanned (default 800, cap 5000)' },
      },
    },
  },
  {
    name: 'brain_communities',
    description: 'GraphRAG-style GLOBAL/THEMATIC recall — "what\'s been going on with the auth area" without knowing which entity to ask about (BRAIN B-6, the community-summary half of B10 Graphiti: plan/BRAIN_BUILD_PLAN.md day 8). Builds a timestamped entity co-occurrence graph over the same deterministic entity extraction as brain_entity/brain_timeline (two entities edge-connect when an atom mentions both), runs Leiden-style community detection (Louvain modularity optimization + a connectivity-refinement pass), and returns each community as a compact extractive summary — top entities, repos, active time window, and top co-occurrence edges (each with firstSeen/lastSeen) — largest/most-active first. Pass `query` to filter to communities whose summary or member entities match (substring, case-insensitive) — a thematic search over the community layer instead of scanning every atom. Deterministic + LLM-free, computed on read; augments the verbatim atoms, never replaces them.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Thematic filter: match against community summaries/entity names (substring, case-insensitive). Omit for all communities.' },
        repo: { type: 'string', description: 'Scope to one repo namespace + cross-repo memory/ (optional)' },
        minSize: { type: 'number', description: 'Minimum entities per community to include (default 2, cap 50)' },
        limit: { type: 'number', description: 'Max communities returned (default 20, cap 200)' },
        atomLimit: { type: 'number', description: 'Max recent atoms scanned (default 800, cap 5000)' },
      },
    },
  },
  {
    name: 'brain_revert',
    description: 'Undo a brain commit with an inverse commit — history is never rewritten (atoms stay append-only). Merge commits revert against their first parent. Conflicts abort cleanly, leaving the brain unchanged.',
    inputSchema: {
      type: 'object',
      properties: {
        sha: { type: 'string', description: 'Commit to revert' },
      },
      required: ['sha'],
    },
  },
  {
    name: 'brain_search',
    description: 'Federated recall: one ranked query across this tenant\'s brain atoms (sessions, handoffs, and cross-repo memory facts — every repo namespace) AND the RAG session corpus (STATE.md/handoff/archive vectors — every repo) at once. Distinct from per-namespace sharing/read-only grants (which expose ONE namespace to another tenant) — this unions and ranks what one tenant already owns across its OWN multiple repo-brains, so "what have we done about X" doesn\'t require knowing which repo holds the answer. Omit `repo` to federate across all of them; pass it to narrow to one.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Natural language or keyword search query' },
        repo: { type: 'string', description: 'Narrow to one repo namespace instead of federating across all (optional)' },
        k: { type: 'number', description: 'Max merged results (default 10, cap 100)' },
        since: { type: 'string', description: 'ISO date (YYYY-MM-DD) — only recall session-corpus vectors on or after this date (optional; atoms are unaffected)' },
        atomLimit: { type: 'number', description: 'Max recent atoms scanned per the brain-atom side (default 500, cap 5000)' },
      },
      required: ['query'],
    },
  },
  // Per-namespace sharing — an OWNER tenant grants ANOTHER tenant scoped
  // read/read-write access to ONE namespace (stored internally under
  // repos/<namespace>, but every tool param below takes the bare namespace
  // name), revocable, with an access list (distinct from team-brain: that
  // shares a WHOLE team namespace with every member of ONE team; this is a
  // single owner→grantee grant, and the grantee is typically a different
  // tenant entirely).
  {
    name: 'brain_namespace_share',
    description: 'Grant another tenant scoped access to ONE of this tenant\'s brain namespaces (the bare namespace name — internally stored under repos/<namespace>, but pass just <namespace>). Role-gated: `configure`. `level` is `read` (browse only) or `read-write` (browse + append atoms). Re-sharing with the same granteeTenantId updates the level and clears any prior revocation — one active grant per (namespace, grantee). Distinct from team-brain (whole-team sharing); this is a single owner→grantee grant, typically cross-tenant.',
    inputSchema: {
      type: 'object',
      properties: {
        namespace: { type: 'string', description: 'The bare namespace name to share (e.g. a repo name) — NOT prefixed with "repos/"' },
        granteeTenantId: { type: 'string', description: 'The tenant being granted access' },
        level: { type: 'string', enum: ['read', 'read-write'], description: 'Access level to grant' },
      },
      required: ['namespace', 'granteeTenantId', 'level'],
    },
  },
  {
    name: 'brain_namespace_unshare',
    description: 'Revoke a previously granted namespace access. Role-gated: `configure`. The grant record is kept with `revokedAt` set (an audit trail, not a delete) — see `brain_namespace_grants`. Throws if the grantee never held a grant on this namespace; a no-op if already revoked.',
    inputSchema: {
      type: 'object',
      properties: {
        namespace: { type: 'string', description: 'The bare namespace name to revoke access to — NOT prefixed with "repos/"' },
        granteeTenantId: { type: 'string', description: 'The tenant whose access is being revoked' },
      },
      required: ['namespace', 'granteeTenantId'],
    },
  },
  {
    name: 'brain_namespace_grants',
    description: 'The access list for one of this tenant\'s namespaces — every grant ever issued (active and revoked), newest first. Role-gated: `read`. Pass `activeOnly` to filter out revoked grants.',
    inputSchema: {
      type: 'object',
      properties: {
        namespace: { type: 'string', description: 'The bare namespace name to list grants for — NOT prefixed with "repos/"' },
        activeOnly: { type: 'boolean', description: 'Filter out revoked grants (default false)' },
      },
      required: ['namespace'],
    },
  },
  {
    name: 'brain_namespace_read',
    description: 'Read a namespace another tenant (`ownerTenantId`) has shared with THIS tenant: the compiled boot brief plus recent session/handoff atoms and counts. Requires an active grant of at least `read` on (ownerTenantId, namespace) — enforced at the gateway boundary against the caller\'s own server-derived tenant identity. Reads only the owner\'s `main` branch (the consolidated truth), never an in-progress session branch.',
    inputSchema: {
      type: 'object',
      properties: {
        ownerTenantId: { type: 'string', description: 'The tenant that owns and shared the namespace' },
        namespace: { type: 'string', description: 'The shared bare namespace name — NOT prefixed with "repos/"' },
        limit: { type: 'number', description: 'Max recent atoms per kind to return (default 5, cap 50)' },
      },
      required: ['ownerTenantId', 'namespace'],
    },
  },
  {
    name: 'brain_namespace_write',
    description: 'Append a session/handoff atom into a namespace another tenant (`ownerTenantId`) has shared with THIS tenant at `read-write` level. Requires an active `read-write` grant on (ownerTenantId, namespace) — a `read`-only grant is refused. The atom is committed into the owner\'s brain, attributed to this tenant in both the frontmatter (`shared-write-by`) and the git commit author.',
    inputSchema: {
      type: 'object',
      properties: {
        ownerTenantId: { type: 'string', description: 'The tenant that owns and shared the namespace' },
        namespace: { type: 'string', description: 'The shared bare namespace name — NOT prefixed with "repos/"' },
        kind: { type: 'string', enum: ['session', 'handoff'], description: 'Atom kind' },
        slug: { type: 'string', description: 'Short human label — slugified into the filename' },
        content: { type: 'string', description: 'The atom body (markdown)' },
      },
      required: ['ownerTenantId', 'namespace', 'kind', 'slug', 'content'],
    },
  },
  // Hosted brain remote — the managed, tenant-scoped git remote the gateway
  // provisions per tenant (ADR-017). Opt-in Pro/Team upsell; self-host stays
  // the default. Agents/dashboard call these; the transport route is separate.
  {
    name: 'brain_host_provision',
    description: 'Provision (or adopt) this tenant\'s HOSTED brain remote — a managed, gateway-served, tenant-scoped git repo the brain pushes to, so users who won\'t self-host git get turnkey cross-device continuity (ADR-017). Gated on the plan\'s hosted-brain entitlement (Pro/Team; free tier is refused). Returns the remote URL and a one-time access token (the token is never persisted — store it now; use brain_host_rotate to reissue). Point the brain at it once with `brain init --remote <url>` / `git remote set-url origin <url>`; sync is invisible thereafter. Self-host remains the default (data-locality).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'brain_host_status',
    description: 'This tenant\'s hosted brain remote status (ADR-017): whether provisioned, the display remote URL (no credential), plan, created/rotated timestamps, encryption-at-rest posture, and quota (used vs plan cap). No secret material is returned.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'brain_host_rotate',
    description: 'Rotate this tenant\'s hosted brain access token (ADR-017) — mints a fresh token and invalidates the old one (leak response / reissue). Returns the new remote URL + one-time token; update the brain\'s origin URL to match.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'brain_template_publish',
    description: 'Publish one immutable version of a STARTER-BRAIN pack (operator only): a curated bundle of brain atoms (domain conventions, common patterns) new tenants seed their brain from instead of starting cold. Versions are strict X.Y.Z semver and immutable — a re-publish of an existing version is refused (fix forward: bump the version). Atom topics are normalized warn-only (ADR-020); non-blocking nudges come back in `warnings`. Distinct from brain backup/restore (a tenant\'s OWN data) and from marketplace packages (agents/skills) — this is brain CONTENT templating.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Pack identity slug, stable across versions (e.g. nextjs-saas)' },
        version: { type: 'string', description: 'Strict X.Y.Z semver — immutable once published' },
        title: { type: 'string', description: 'Human-readable pack title' },
        description: { type: 'string', description: 'What domain baseline this pack seeds' },
        atoms: {
          type: 'array',
          description: 'Curated atoms (max 200, 1 MB total content). Each: {kind: session|handoff|memory, repo? (required for session/handoff), slug, topic?, content}',
          items: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: ['session', 'handoff', 'memory'] },
              repo: { type: 'string', description: 'Project namespace; omit for cross-repo memory atoms' },
              slug: { type: 'string' },
              topic: { type: 'string', description: 'ADR-020 topic tag (BRAIN_TOPICS set)' },
              content: { type: 'string' },
            },
            required: ['kind', 'slug', 'content'],
          },
        },
      },
      required: ['id', 'version', 'title', 'atoms'],
    },
  },
  {
    name: 'brain_template_list',
    description: 'Browse the starter-brain pack catalog — every operator-published pack with its latest version, all published versions, and atom count. Pair with brain_template_get to inspect a pack\'s atoms, and brain_seed to seed this tenant\'s brain from one.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'brain_template_get',
    description: 'Fetch one published starter-brain pack (latest version unless `version` is pinned) including its full curated atoms — inspect what a brain_seed would write before running it.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Pack id (from brain_template_list)' },
        version: { type: 'string', description: 'Specific X.Y.Z version; defaults to the latest published' },
      },
      required: ['id'],
    },
  },
  {
    name: 'brain_seed',
    description: 'Seed THIS tenant\'s brain from a published starter pack — the new-tenant bootstrap that replaces an empty store with a curated domain baseline. Creates the (tenant-scoped, ADR-010) brain repo if missing, writes every pack atom through the ordinary append-only path (content-hash dedup — nothing is ever overwritten), and records a marker memory atom (pack@version) so re-seeding the same version is an idempotent no-op. Refused once the brain has real session history (pass force:true to layer a pack onto a lived-in brain anyway). Distinct from brain backup/restore: this seeds CURATED shared content, not the tenant\'s own data.',
    inputSchema: {
      type: 'object',
      properties: {
        pack: { type: 'string', description: 'Pack id to seed from (see brain_template_list)' },
        version: { type: 'string', description: 'Specific X.Y.Z version; defaults to the latest published' },
        force: { type: 'boolean', description: 'Seed even though the brain already has session history (default false)' },
      },
      required: ['pack'],
    },
  },
  {
    name: 'brain_seed_status',
    description: 'Which starter packs already seeded this tenant\'s brain (parsed from the marker atoms brain_seed writes): pack id, version, and when — the provenance/audit view of seeding.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'marketplace_publish',
    description: 'Submit a marketplace package for review (ADR-019 Implementation checklist #2). Accepts the same `pack()`-shaped `marketplace.manifest.json` body a future `myai-marketplace` CLI would produce (ADR-028 §2) and re-runs its four submission checks SERVER-SIDE, fail-fast in order — schema validity (incl. manifestHash integrity against the submitted artifact bytes), declaredTools ⊆ the marketplace-exposable tool allowlist (ADR-028 §5), semver/immutability rules (ADR-028 §4 — no re-publish of an already-published version), and an injection-pattern scan mirroring the security-integrity agent\'s scan. Any local CLI validation is advisory-fast only; this is the actual security boundary (ADR-028 §3). On a pass, uploads the artifact bytes to the ADR-029 artifact store\'s `staging/` keyspace under a content-addressed key derived from `manifestHash`, re-verifies the round-tripped bytes hash (ADR-029 §4), and creates or refreshes an `in_review` ListingVersion row with that real `artifactUri`, returning it plus any non-blocking scan warnings. On failure (including a failed artifact upload/integrity re-check), returns a structured rejection naming which check failed and why — never throws for an ordinary validation failure.',
    inputSchema: {
      type: 'object',
      properties: {
        manifest: { type: 'object', description: 'The pack()-shaped marketplace.manifest.json body (ADR-028 §2), schema: architecture/schemas/marketplace-package-manifest.schema.json' },
        artifactContent: { type: 'string', description: 'Raw content of the packaged artifact (agent.md, or the concatenated skill/ tree) — used for the manifestHash integrity check and the injection-pattern scan; never persisted as artifact bytes.' },
      },
      required: ['manifest', 'artifactContent'],
    },
  },
  {
    name: 'marketplace_search',
    description: 'Browse the published marketplace catalog (ADR-019 Implementation checklist #2) — free-text match against title/summary/slug/tags, optionally narrowed by kind (agent|skill) and/or category. Only `published` listings are discoverable (ADR-019 §3 listing-lifecycle); draft/in_review/suspended/delisted listings never appear. Currently served against the local filesystem artifact backend (ADR-029 §2\'s self-hosted default) — the S3/CDN production backend is a later swap-in behind the same catalog, not a blocker. Returns catalog summaries only (no install action taken); pair with marketplace_install to install a result by slug.',
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string', description: 'Free-text query matched against title, summary, slug, category, and tags (case-insensitive substring)' },
        kind: { type: 'string', enum: ['agent', 'skill'], description: 'Restrict to agents or skills' },
        category: { type: 'string', description: 'Exact category match' },
        limit: { type: 'number', description: 'Max results to return (default 20, cap 100)' },
      },
    },
  },
  {
    name: 'marketplace_install',
    description: 'Install a published marketplace listing by slug for the caller\'s tenant (ADR-019 Implementation checklist #2). Requires the listing published AND the target version published — not yanked (the ADR-019 §3 install gate). Before completing, re-fetches the version\'s artifact bytes from the ADR-029 local filesystem artifact backend and re-verifies sha256(bytes) === manifestHash (ADR-029 §4 fetch-integrity re-check) — a mismatch or missing artifact fails closed with no install created. One live install per tenant per listing (reinstall requires uninstalling first — not yet exposed by this tool). Free listings only for now: one_time/subscription/usage pricing requires the billing checkout flow (dashboard `/api/marketplace/checkout`), not this tool — a paid listing returns a structured rejection rather than a silent free install.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'The listing slug to install (from marketplace_search results)' },
        version: { type: 'string', description: 'Specific semver to pin; defaults to the listing\'s latest published version' },
      },
      required: ['slug'],
    },
  },
  {
    name: 'plugin_tools_register',
    description: 'Register (or update, upsert-by-name) a CUSTOM MCP tool for the caller\'s tenant (task-6f9ae8ea) — name + JSON-Schema input contract + an HTTPS handler URL the gateway proxies tools/call to with a per-plugin timeout, extending the built-in tool surface at runtime without a redeploy. ENV-GATED, off by default (MYAI_TENANT_TOOL_PLUGINS=1); strictly tenant-scoped (a plugin never appears in another tenant\'s tools/list); a plugin can never shadow a built-in tool (registration refuses colliding names, and built-ins win at dispatch). handlerUrl must be https (http for loopback only); timeoutMs is clamped to [250, 30000] (default 10000); max 20 plugins per tenant. Every registry change is audited (plugintool.change) and every proxied invocation is audited (plugintool.invoke). Requires the configure capability (admin+), same rung as connectors_set / webhook management.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Tool name, snake_case 3-64 chars ([a-z][a-z0-9_]{2,63}); must not collide with a built-in tool' },
        description: { type: 'string', description: 'What the tool does — shown verbatim in tools/list' },
        schema: { type: 'object', description: 'The tool\'s MCP inputSchema (JSON Schema; type must be "object")' },
        handlerUrl: { type: 'string', description: 'HTTPS endpoint the gateway POSTs {tool, arguments, tenantId} to (http allowed only for loopback)' },
        timeoutMs: { type: 'number', description: 'Per-call proxy timeout in ms, clamped to [250, 30000]; default 10000' },
        enabled: { type: 'boolean', description: 'Register disabled (hidden from tools/list, refuses dispatch); default true' },
      },
      required: ['name', 'description', 'schema', 'handlerUrl'],
    },
  },
  {
    name: 'plugin_tools_list',
    description: 'List the caller tenant\'s registered custom MCP tool plugins (plugin_tools_register) — name, description, inputSchema, handler URL, timeout, enabled flag, timestamps. Returns an empty list when the plugin system is env-gated off (MYAI_TENANT_TOOL_PLUGINS unset) or nothing is registered. Registry view only — the enabled subset is what tools/list appends after the built-in surface.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'plugin_tools_remove',
    description: 'Remove one of the caller tenant\'s custom MCP tool plugins by name (see plugin_tools_register / plugin_tools_list). The tool disappears from tools/list immediately and further calls to it fall through to the normal Unknown-tool error. Audited (plugintool.change). Requires the configure capability (admin+). Env-gated like the rest of the plugin system.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'The registered plugin tool name to remove' },
      },
      required: ['name'],
    },
  },
];

// ── Tool Implementations ──────────────────────────────────

export async function executeTool(
  name: string,
  args: Record<string, unknown>,
  ctx: ToolContext = SYSTEM_CONTEXT,
): Promise<unknown> {
  log.info({ tool: name, tenantId: ctx.tenantId }, 'Executing MCP tool');

  // ADR-010 §3.4: enforce a resolved tenant when enforcing, and ALWAYS strip a
  // caller-supplied `tenantId` from args so only the server-derived `ctx` is
  // trusted. (Day-2 scoped stores consume `ctx` via getTenantScope.)
  if (getConfig().tenancy?.enforce && !ctx?.tenantId) {
    throw new AuthError('no tenant in context', 401, 'NO_TENANT_CONTEXT');
  }
  args = stripTenantFromArgs(args);

  // ADR-027 §3: the sandboxed marketplace-package gate — evaluated FIRST,
  // before the ordinary RBAC gates below. No-op unless `ctx.sandbox` is set
  // (a running sandboxed invocation, server-derived only). Intersective: it
  // narrows what a sandboxed call may reach, never widens what the caller's
  // real role permits.
  assertDeclaredCapability(ctx, name);

  // RBAC v1 slice 2 (ADR-013 §3): the tool→capability inventory applied at this
  // single dispatch chokepoint — MCP parity with the REST enforceRbac gate.
  // Loopback/local-trust and system/operator principals pass through unchanged;
  // everyone else gets shadow-log / 403 semantics identical to REST.
  assertToolCapability(ctx, name);

  // Per-org MCP tool VISIBILITY (Wave-2 #15): orthogonal to the capability
  // check above — hides operator-only / org-denylisted tools regardless of
  // the caller's role. See core/rbac.ts `isToolVisibleForTenant`.
  assertToolVisibility(ctx, name);

  // The tenant every scoped store call is filtered by — server-derived, never
  // from args. Handlers that touch scoped collections take it as a leading param.
  const tenantId = ctx.tenantId;

  // Hot-path latency meter (perf-metrics): time every dispatch at this single
  // chokepoint so tasks_claim / context_boot / brain_delta and every other tool
  // land in the p95 + slow-query log surfaced on /analytics. Recording is
  // in-process and cannot throw, so it never slows the call it measures.
  const perfStart = performance.now();
  let perfError = false;
  try {
    const result = await dispatchTool(name, tenantId, args, ctx);
    // Workstreams auto-capture (workstreams/capture.ts): a successful task /
    // plan / swarm call updates the operator's card. Fire-and-forget — it can
    // never fail or slow this call.
    captureToolCall(tenantId, name, args, result);
    return result;
  } catch (err) {
    perfError = true;
    throw err;
  } finally {
    recordToolLatency(name, performance.now() - perfStart, { tenantId, error: perfError });
  }
}

async function dispatchTool(
  name: string,
  tenantId: string,
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<unknown> {
  switch (name) {
    case 'memory_search': return handleMemorySearch(tenantId, args);
    case 'recall_session': return handleRecallSession(tenantId, args);
    case 'memory_store': return handleMemoryStore(tenantId, args);
    case 'memory_context': return handleMemoryContext(tenantId, args);
    case 'memory_stats': return handleMemoryStats(tenantId, args);
    case 'memory_reindex': return handleMemoryReindex(tenantId, args);
    case 'state_read': return handleStateRead(args);
    case 'state_update': return handleStateUpdate(args);
    case 'tasks_list': return handleTasksList(tenantId, args);
    case 'tasks_create': return handleTasksCreate(tenantId, args, ctx);
    case 'tasks_update': return handleTasksUpdate(tenantId, args);
    case 'tasks_next': return handleTasksNext(tenantId, args);
    case 'tasks_claim': return handleTasksClaim(tenantId, args);
    case 'tasks_fail': return handleTasksFail(tenantId, args);
    case 'tasks_delete': return handleTasksDelete(tenantId, args, ctx);
    case 'tasks_restore': return handleTasksRestore(tenantId, args, ctx);
    case 'tasks_bulk': return handleTasksBulk(tenantId, args, ctx);
    case 'mail_send': return handleMailSend(tenantId, args);
    case 'mail_inbox': return handleMailInbox(tenantId, args);
    case 'mail_ack': return handleMailAck(tenantId, args);
    case 'swarm_plan': return handleSwarmPlan(tenantId, args);
    case 'swarm_approve': return handleSwarmApprove(tenantId, args);
    case 'swarm_stop': return handleSwarmStop(tenantId, args);
    case 'swarm_list': return handleSwarmList(tenantId, args);
    case 'swarm_live': return handleSwarmLive(tenantId, args);
    case 'swarm_action': return runSwarmAction(tenantId, args, auditActorFromCtx(ctx));
    case 'swarm_get': return handleSwarmGet(tenantId, args);
    case 'swarm_update_budget': return handleSwarmUpdateBudget(tenantId, args);
    case 'dispatch_delegate': return handleDispatchDelegate(tenantId, args);
    case 'mail_claim_as_task': return handleMailClaimAsTask(tenantId, args);
    case 'mail_task_result': return handleMailTaskResult(tenantId, args);
    case 'traces_record': return handleTracesRecord(args);
    case 'traces_list': return handleTracesList(args);
    case 'logs_record': return handleLogsRecord(tenantId, args);
    case 'logs_list': return handleLogsList(tenantId, args);
    case 'artifacts_register': return handleArtifactsRegister(tenantId, args);
    case 'artifacts_list': return handleArtifactsList(tenantId, args);
    case 'job_history_record': return handleJobHistoryRecord(tenantId, args);
    case 'job_history_search': return handleJobHistorySearch(tenantId, args);
    case 'runner_lease_acquire': return handleRunnerLeaseAcquire(tenantId, args);
    case 'runner_lease_heartbeat': return handleRunnerLeaseHeartbeat(tenantId, args);
    case 'runner_lease_release': return handleRunnerLeaseRelease(tenantId, args);
    case 'runner_lease_list': return handleRunnerLeaseList(tenantId, args);
    case 'runner_lease_history': return handleRunnerLeaseHistory(tenantId, args);
    case 'lease_acquire': return handleKeyedLeaseAcquire(tenantId, args);
    case 'lease_heartbeat': return handleKeyedLeaseHeartbeat(tenantId, args);
    case 'lease_release': return handleKeyedLeaseRelease(tenantId, args, ctx);
    case 'lease_list': return handleKeyedLeaseList(tenantId, args);
    case 'account_usage_record': return handleAccountUsageRecord(tenantId, args);
    case 'account_usage_status': return handleAccountUsageStatus(tenantId, args);
    case 'runner_heartbeat': return handleRunnerHeartbeat(tenantId, args);
    case 'runner_liveness': return handleRunnerLiveness(tenantId, args);
    case 'worker_lane_status': return handleWorkerLaneStatus(tenantId, args);
    case 'workstream_upsert': return upsertWorkstream(tenantId, args as UpsertInput, auditActorFromCtx(ctx));
    case 'workstream_touch': return touchWorkstream(tenantId, args as unknown as CaptureEvent, auditActorFromCtx(ctx), process.env, { createIfMissing: args.attachOnly === true ? false : undefined });
    case 'workstream_list': return listWorkstreams(tenantId, {
      stage: args.stage as WorkstreamStage | undefined,
      repo: args.repo as string | undefined,
      includeDone: args.includeDone as boolean | undefined,
      limit: args.limit as number | undefined,
    });
    case 'workstream_get': return getWorkstream(tenantId, String(args.streamId ?? ''));
    case 'plan_doc_upsert': return upsertPlanDoc(tenantId, args as PlanDocInput, auditActorFromCtx(ctx));
    case 'plan_doc_sync': return syncPlanFiles(tenantId, args as unknown as SyncInput, auditActorFromCtx(ctx));
    case 'plan_doc_list': return listPlanDocs(tenantId, {
      repo: args.repo as string | undefined,
      product: args.product as string | undefined,
      kind: args.kind as PlanKind | undefined,
      workstreamId: args.workstreamId as string | undefined,
      includeArchived: args.includeArchived as boolean | undefined,
      limit: args.limit as number | undefined,
    });
    case 'plan_doc_get': return getPlanDoc(tenantId, String(args.planId ?? ''));
    case 'backlog_cursor_get': return handleBacklogCursorGet(tenantId);
    case 'backlog_cursor_set': return handleBacklogCursorSet(tenantId, args);
    case 'backlog_ledger_get': return handleBacklogLedgerGet(tenantId);
    case 'backlog_ledger_add': return handleBacklogLedgerAdd(tenantId, args);
    case 'repos_list': return handleReposList(tenantId, args);
    case 'repos_status': return handleReposStatus(args);
    case 'repos_priority': return handleReposPriority(tenantId);
    case 'repos_scan': return handleReposScan(tenantId, args);
    case 'repos_upsert': return handleReposUpsert(tenantId, args, ctx);
    case 'get_pr_impact': return handleGetPrImpact(args);
    case 'triage_prs': return handleTriagePrs(args);
    case 'get_neighbors': return handleGetNeighbors(args);
    case 'shortest_path': return handleShortestPath(args);
    case 'repos_card_list': return handleReposCardList(tenantId);
    case 'repos_card_upsert': return handleReposCardUpsert(tenantId, args);
    case 'new_app': return handleNewApp(tenantId, args);
    case 'connectors_list': return handleConnectorsList(tenantId);
    case 'connectors_seed_defaults': return handleConnectorsSeed(tenantId);
    case 'connectors_set': return handleConnectorsSet(tenantId, args, ctx);
    case 'connectors_toggle': return handleConnectorsToggle(tenantId, args, ctx);
    case 'connectors_remove': return handleConnectorsRemove(tenantId, args, ctx);
    case 'connectors_mcp_config': return handleConnectorsMcpConfig(tenantId);
    case 'plugin_tools_register': return handlePluginToolsRegister(tenantId, args, ctx);
    case 'plugin_tools_list': return handlePluginToolsList(tenantId);
    case 'plugin_tools_remove': return handlePluginToolsRemove(tenantId, args, ctx);
    case 'plan_list': return handlePlanList(tenantId, args);
    case 'plan_set': return handlePlanSet(tenantId, args);
    case 'plan_delete': return handlePlanDelete(tenantId, args, ctx);
    case 'plan_restore': return handlePlanRestore(tenantId, args, ctx);
    case 'trash_list': return handleTrashList(tenantId, args);
    case 'handoff_write': return handleHandoffWrite(tenantId, args);
    case 'handoff_read': return handleHandoffRead(tenantId, args);
    case 'session_export': return handleSessionExport(tenantId, args);
    case 'session_import': return handleSessionImport(tenantId, args);
    case 'session_recall': return handleSessionRecall(tenantId, args);
    case 'context_boot': return handleContextBoot(tenantId, args);
    case 'continuity_stats': return handleContinuityStats(tenantId, args);
    case 'user_savings': return handleUserSavings(tenantId, args);
    case 'activation_funnel': return handleActivationFunnel(tenantId, args);
    case 'perf_stats': return handlePerfStats();
    case 'slo_status': return handleSloStatus();
    case 'canary_status': return handleCanaryStatus();
    case 'fleet_run_start': return handleFleetRunStart(tenantId, args);
    case 'fleet_run_repo_update': return handleFleetRunRepoUpdate(tenantId, args);
    case 'fleet_run_finish': return handleFleetRunFinish(tenantId, args);
    case 'fleet_run_latest': return handleFleetRunLatest(tenantId);
    case 'fleet_run_list': return handleFleetRunList(tenantId, args);
    case 'agents_list': return handleAgentsList(args);
    case 'skills_list': return handleSkillsList(args);
    case 'agents_invoke': return handleAgentsInvoke(tenantId, args);
    case 'skills_invoke': return handleSkillsInvoke(args);
    case 'schedules_list': return handleSchedulesList(tenantId, args);
    case 'schedules_create': return handleSchedulesCreate(tenantId, args, ctx);
    case 'schedules_update': return handleSchedulesUpdate(tenantId, args);
    case 'schedules_run_now': return handleSchedulesRunNow(ctx, args);
    case 'schedules_delete': return handleSchedulesDelete(tenantId, args);
    case 'schedules_seed': return handleSchedulesSeed(args);
    case 'recurring_tasks_list': return handleRecurringTasksList(tenantId, args);
    case 'recurring_tasks_create': return handleRecurringTasksCreate(tenantId, args);
    case 'recurring_tasks_update': return handleRecurringTasksUpdate(tenantId, args);
    case 'recurring_tasks_run_now': return handleRecurringTasksRunNow(tenantId, args);
    case 'recurring_tasks_delete': return handleRecurringTasksDelete(tenantId, args);
    case 'recurring_tasks_sweep': return handleRecurringTasksSweep();
    case 'morning_sweep': return handleMorningSweep(args);
    case 'evening_sweep': return handleEveningSweep(args);
    case 'data_retention_purge': return handleDataRetentionPurge();
    case 'mrr_snapshot_sweep': return handleMrrSnapshotSweep();
    case 'erasure_sweep': return handleErasureSweep();
    case 'cancellation_purge_sweep': return handleCancellationPurgeSweep();
    case 'tenant_suspend': return handleTenantSuspend(ctx, args);
    case 'tenant_reactivate': return handleTenantReactivate(ctx, args);
    case 'task_lease_reap': return handleTaskLeaseReap();
    case 'entitlements_status': return handleEntitlementsStatus(tenantId, ctx);
    case 'budgets_status': return handleBudgetsStatus(tenantId);
    case 'budgets_breakdown': return handleBudgetsBreakdown(tenantId, args);
    case 'budgets_suggestions': return handleBudgetsSuggestions(tenantId, args);
    case 'usage_summary': return handleUsageSummary(tenantId, args);
    case 'health_status': return handleHealthStatus(tenantId);
    case 'provider_health': return handleProviderHealth(args);
    case 'provider_reset': return handleProviderReset(args);
    case 'provider_maintenance_enter': return handleProviderMaintenanceEnter(args);
    case 'provider_maintenance_exit': return handleProviderMaintenanceExit(args);
    case 'fleet_maintenance_enter': return handleFleetMaintenanceEnter(tenantId, args);
    case 'fleet_maintenance_exit': return handleFleetMaintenanceExit(tenantId);
    case 'routing_info': return handleRoutingInfo(args);
    case 'routing_config': return handleRoutingConfig();
    case 'dispatch_cycle': return handleDispatchCycle(args);
    case 'inline_execute': return handleInlineExecute(tenantId, ctx, args);
    case 'fleet_overview': return handleFleetOverview(tenantId);
    case 'pattern_analyze': return handlePatternAnalyze(args);
    case 'standing_agents_status': return handleStandingAgentsStatus(tenantId);
    case 'notifications_send': return handleNotificationsSend(tenantId, args);
    case 'operator_notify': return handleOperatorNotify(tenantId, args);
    case 'notifications_history': return handleNotificationsHistory(tenantId, args);
    case 'notifications_test': return handleNotificationsTest(tenantId, args);
    case 'health_alerts_status': return handleHealthAlertsStatus();
    case 'health_alerts_run': return handleHealthAlertsRun();
    case 'brain_status': return handleBrainStatus(tenantId);
    case 'brain_health': return handleBrainHealth(tenantId, args);
    case 'brain_recall_analytics': return handleBrainRecallAnalytics(tenantId, args);
    case 'brain_manifest': return handleBrainManifest(tenantId);
    case 'brain_bandit_stats': return getBanditStats();
    case 'brain_router_train_readiness': return getRouterTrainReadiness();
    case 'brain_explore': return handleBrainExplore(tenantId, args);
    case 'brain_commit': return handleBrainCommit(tenantId, args);
    case 'brain_observe': return handleBrainObserve(tenantId, args);
    case 'brain_stash': return handleBrainStash(tenantId, args);
    case 'brain_pop': return handleBrainPop(tenantId, args);
    case 'brain_pin': return handleBrainPin(tenantId, args);
    case 'brain_unpin': return handleBrainUnpin(tenantId, args);
    case 'brain_branch': return handleBrainBranch(tenantId, args);
    case 'brain_checkout': return handleBrainCheckout(tenantId, args);
    case 'brain_merge': return handleBrainMerge(tenantId, args);
    case 'brain_log': return handleBrainLog(tenantId, args);
    case 'brain_diff': return handleBrainDiff(tenantId, args);
    case 'brain_delta': return handleBrainDelta(tenantId, args);
    case 'brain_lookup': return handleBrainLookup(tenantId, args);
    case 'brain_blame': return handleBrainBlame(tenantId, args);
    case 'brain_entity': return handleBrainEntity(tenantId, args);
    case 'brain_timeline': return handleBrainTimeline(tenantId, args);
    case 'brain_communities': return handleBrainCommunities(tenantId, args);
    case 'brain_revert': return handleBrainRevert(tenantId, args);
    case 'brain_search': return handleBrainSearch(tenantId, args);
    case 'brain_namespace_share': return handleBrainNamespaceShare(tenantId, args, ctx);
    case 'brain_namespace_unshare': return handleBrainNamespaceUnshare(tenantId, args, ctx);
    case 'brain_namespace_grants': return handleBrainNamespaceGrants(tenantId, args, ctx);
    case 'brain_namespace_read': return handleBrainNamespaceRead(tenantId, args, ctx);
    case 'brain_namespace_write': return handleBrainNamespaceWrite(tenantId, args, ctx);
    case 'brain_host_provision': return handleBrainHostProvision(ctx);
    case 'brain_host_status': return handleBrainHostStatus(ctx);
    case 'brain_host_rotate': return handleBrainHostRotate(ctx);
    case 'brain_template_publish': return handleBrainTemplatePublish(ctx, args);
    case 'brain_template_list': return listStarterPacks();
    case 'brain_template_get': return getStarterPack(args.id as string, args.version as string | undefined);
    case 'brain_seed': return handleBrainSeed(tenantId, args);
    case 'brain_seed_status': return handleBrainSeedStatus(tenantId);
    case 'marketplace_publish': return handleMarketplacePublish(tenantId, ctx, args);
    case 'marketplace_search': return handleMarketplaceSearch(args);
    case 'marketplace_install': return handleMarketplaceInstall(tenantId, ctx, args);
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

// ── MEMORY handlers ───────────────────────────────────────

async function handleMemorySearch(tenantId: string, args: Record<string, unknown>) {
  const results = await searchVectors(tenantId, {
    query: args.query as string,
    repo: args.repo as string | undefined,
    source: args.source as IVector['source'] | undefined,
    tags: args.tags as string[] | undefined,
    limit: (args.limit as number) || 10,
  });

  return results.map(r => ({
    repo: r.repo,
    source: r.source,
    content: r.content,
    tags: r.tags,
    score: Math.round(r.score * 1000) / 1000,
    sessionId: r.sessionId,
    createdAt: r.createdAt,
  }));
}

async function handleRecallSession(tenantId: string, args: Record<string, unknown>) {
  const query = args.query as string;
  if (!query) return { error: 'query is required' };

  let since: Date | undefined;
  const sinceRaw = args.since as string | undefined;
  if (sinceRaw) {
    const d = new Date(sinceRaw);
    if (Number.isNaN(d.getTime())) return { error: `Invalid 'since' date: ${sinceRaw}` };
    since = d;
  }

  const results = await recallSession(tenantId, {
    query,
    k: (args.k as number) || 5,
    since,
    repo: args.repo as string | undefined,
  });

  return { query, count: results.length, results };
}

async function handleMemoryStore(tenantId: string, args: Record<string, unknown>) {
  const stored = await storeVector(tenantId, {
    repo: args.repo as string,
    source: args.source as IVector['source'],
    content: args.content as string,
    tags: args.tags as string[] | undefined,
    sessionId: args.sessionId as string | undefined,
  });

  return { stored, message: stored ? 'Vector stored successfully' : 'Duplicate content — skipped' };
}

async function handleMemoryContext(tenantId: string, args: Record<string, unknown>) {
  const repo = args.repo as string | undefined;
  if (!repo || typeof repo !== 'string') return { error: 'repo is required' };
  const query = (args.query as string) || `current state of ${repo}`;
  const limit = (args.limit as number) || 5;
  const contextStartedAt = Date.now();

  const [stateChunks, handoffChunks, patterns] = await Promise.all([
    searchVectors(tenantId, { query, repo, source: 'state', limit }),
    searchVectors(tenantId, { query, repo, source: 'handoff', limit }),
    searchVectors(tenantId, { query, repo, source: 'pattern', limit }),
  ]);

  const sections: string[] = [`# Context block for ${repo}`, ''];

  if (handoffChunks.length) {
    sections.push('## Recent Handoff');
    for (const c of handoffChunks) sections.push(c.content, '');
  }
  if (stateChunks.length) {
    sections.push('## Relevant State');
    for (const c of stateChunks) sections.push(c.content, '');
  }
  if (patterns.length) {
    sections.push('## Related Patterns');
    for (const p of patterns) sections.push(`- ${p.content}`, '');
  }
  if (sections.length === 2) sections.push('_(no vectors indexed for this repo yet)_');

  const text = sections.join('\n');
  const tokenEstimate = Math.ceil(text.length / 4);
  // Continuity meter: tokens served here are cold-start tokens the operator
  // did not re-teach by hand. Fire-and-forget — never fails the call.
  void recordContextServed(tenantId, {
    repo,
    tool: 'memory_context',
    tokens: tokenEstimate,
    durationMs: Date.now() - contextStartedAt,
    userId: args.userId as string | undefined,
  });
  return {
    repo,
    query,
    text,
    counts: { state: stateChunks.length, handoff: handoffChunks.length, patterns: patterns.length },
    tokenEstimate,
  };
}

async function handleMemoryStats(tenantId: string, args: Record<string, unknown>) {
  const repo = args.repo as string | undefined;
  const sources: IVector['source'][] = ['state', 'handoff', 'commit', 'pr', 'pattern', 'bug', 'code', 'feature', 'archive', 'brain'];

  const stats: Record<string, number> = {};
  let total = 0;

  for (const source of sources) {
    const count = await getVectorCount(tenantId, repo, source);
    if (count > 0) stats[source] = count;
    total += count;
  }

  return { repo: repo || 'all', total, bySource: stats };
}

async function handleMemoryReindex(tenantId: string, args: Record<string, unknown>) {
  const scope = (args.scope as string) === 'all' ? 'all' : 'master';
  const results = scope === 'all' ? await indexAllRepos(tenantId) : await indexMasterRepo(tenantId);
  const totals = results.reduce(
    (acc, r) => ({ stored: acc.stored + r.stored, skipped: acc.skipped + r.skipped, failed: acc.failed + r.failed }),
    { stored: 0, skipped: 0, failed: 0 },
  );
  const grandTotal = await getVectorCount(tenantId);
  return { scope, totals, grandTotal, breakdown: results };
}

// ── STATE handlers ────────────────────────────────────────

function resolveRepoStatePath(repo: string | undefined, file: 'state' | 'handoff'): { path: string; repoName: string } {
  const config = getConfig();
  const fileName = file === 'handoff' ? 'AI_AGENT_HANDOFF.md' : 'STATE.md';

  if (!repo || repo === 'ai_management' || repo === 'AI') {
    return { path: resolve(config.aiRoot, 'state', fileName), repoName: 'ai_management' };
  }

  const reposFile = resolve(config.aiRoot, 'config', 'managed_repos.txt');
  if (!existsSync(reposFile)) {
    throw new Error('managed_repos.txt not found');
  }

  const home = process.env.HOME || '/root';
  const repoLines = readFileSync(reposFile, 'utf-8').split('\n');
  const repoPath = repoLines
    .map(l => l.split('#')[0].trim())
    .filter(Boolean)
    .map(l => l.replace(/^~\//, `${home}/`))
    .find(p => p.endsWith(`/${repo}`) || p.includes(`/${repo}/`));

  if (!repoPath) {
    throw new Error(`Repo "${repo}" not found in managed_repos.txt`);
  }

  return { path: resolve(repoPath, 'AI', 'state', fileName), repoName: repo };
}

async function handleStateRead(args: Record<string, unknown>) {
  const repo = args.repo as string | undefined;
  const fileType = ((args.file as string) || 'state') as 'state' | 'handoff';

  let target;
  try { target = resolveRepoStatePath(repo, fileType); }
  catch (err) { return { error: (err as Error).message }; }

  if (!existsSync(target.path)) {
    return { error: `File not found: ${target.path}` };
  }

  const content = readFileSync(target.path, 'utf-8');
  return { file: target.path, content, length: content.length };
}

async function handleStateUpdate(args: Record<string, unknown>) {
  const repo = args.repo as string | undefined;
  const fileType = ((args.file as string) || 'state') as 'state' | 'handoff';
  const heading = args.heading as string | undefined;
  const content = args.content as string;
  const mode = ((args.mode as string) || 'replace') as 'replace' | 'append';

  if (!content) return { error: 'content is required' };

  let target;
  try { target = resolveRepoStatePath(repo, fileType); }
  catch (err) { return { error: (err as Error).message }; }

  if (!existsSync(target.path)) {
    return { error: `File not found: ${target.path}` };
  }

  const original = readFileSync(target.path, 'utf-8');
  let next: string;

  if (!heading) {
    next = original.trimEnd() + '\n\n' + content.trim() + '\n';
  } else {
    const lines = original.split('\n');
    const headingIdx = lines.findIndex(l => l.trim() === heading.trim());

    if (headingIdx === -1) {
      // Append heading + content to end
      next = original.trimEnd() + '\n\n' + heading + '\n\n' + content.trim() + '\n';
    } else {
      // Find next heading of same or higher level (same # count or less)
      const headingLevel = (heading.match(/^#+/) || [''])[0].length;
      let endIdx = lines.length;
      for (let i = headingIdx + 1; i < lines.length; i++) {
        const m = lines[i].match(/^(#+)\s/);
        if (m && m[1].length <= headingLevel) { endIdx = i; break; }
      }

      const before = lines.slice(0, headingIdx + 1).join('\n');
      const after = lines.slice(endIdx).join('\n');
      const currentBody = lines.slice(headingIdx + 1, endIdx).join('\n').trim();
      const newBody = mode === 'append' && currentBody
        ? currentBody + '\n\n' + content.trim()
        : content.trim();

      next = before + '\n\n' + newBody + '\n\n' + after;
      next = next.replace(/\n{3,}/g, '\n\n');
    }
  }

  writeFileSync(target.path, next, 'utf-8');
  return {
    file: target.path,
    repo: target.repoName,
    heading: heading || '(appended)',
    mode,
    bytesWritten: next.length,
    bytesBefore: original.length,
  };
}

// ── TASK handlers ─────────────────────────────────────────

async function handleTasksList(tenantId: string, args: Record<string, unknown>) {
  const { tasks, nextCursor } = await listTasksPage(tenantId, {
    repo: args.repo as string | undefined,
    status: args.status as TaskStatus | undefined,
    priority: args.priority as TaskPriority | undefined,
    assignedAgent: args.assignedAgent as string | undefined,
    limit: args.limit as number | undefined,
    cursor: args.cursor as string | undefined,
  });
  return { count: tasks.length, tasks, ...(nextCursor ? { nextCursor } : {}) };
}

async function handleTasksCreate(tenantId: string, args: Record<string, unknown>, ctx: ToolContext = SYSTEM_CONTEXT) {
  const repo = args.repo as string | undefined;
  const title = args.title as string | undefined;
  if (!repo || typeof repo !== 'string') return { error: 'repo is required' };
  if (!title || typeof title !== 'string') return { error: 'title is required' };
  // Plan-tier repo hard-cap — mirror the REST POST /api/tasks gate so the cap
  // cannot be bypassed via the MCP surface (the primary tenant interface). Only
  // relevant when `repo` is NEW for the tenant; local-trust / system context is
  // uncapped, exactly as the REST path (ctx.local).
  if (!ctx.local) {
    const known = await tenantRepos(tenantId);
    const verdict = verdictFor('repos', ctx.plan ?? 'free', known.length + (known.includes(repo) ? 0 : 1));
    if (!verdict.allowed) throw new EntitlementError(verdict);
  }
  const task = await createTask(tenantId, {
    repo,
    title,
    description: args.description as string | undefined,
    priority: args.priority as TaskPriority | undefined,
    assignedAgent: args.assignedAgent as string | undefined,
    recommendedModel: args.recommendedModel as string | undefined,
    recommendedModelPreference: args.recommendedModelPreference as boolean | undefined,
    jobClass: args.jobClass as string | undefined,
    source: args.source as TaskSource | undefined,
    sourceId: args.sourceId as string | undefined,
    notes: args.notes as string | undefined,
    dependsOn: Array.isArray(args.dependsOn)
      ? (args.dependsOn as unknown[]).filter((d): d is string => typeof d === 'string')
      : undefined,
  });
  return task;
}

async function handleTasksUpdate(tenantId: string, args: Record<string, unknown>) {
  if (!args.taskId || typeof args.taskId !== 'string') return { error: 'taskId is required' };
  const task = await updateTask(tenantId, {
    taskId: args.taskId as string,
    repo: args.repo as string | undefined,
    status: args.status as TaskStatus | undefined,
    priority: args.priority as TaskPriority | undefined,
    assignedAgent: args.assignedAgent as string | undefined,
    recommendedModel: args.recommendedModel as string | undefined,
    recommendedModelPreference: args.recommendedModelPreference as boolean | undefined,
    jobClass: args.jobClass as string | undefined,
    prUrl: args.prUrl as string | undefined,
    notes: args.notes as string | undefined,
    telegramMessageId: args.telegramMessageId as number | undefined,
    routedProfile: args.routedProfile as string | undefined,
    routedModel: args.routedModel as string | undefined,
    routedComplexity: args.routedComplexity as string | undefined,
    executionLane: args.executionLane as 'claude' | 'agentic-fallback' | 'api-credit' | undefined,
    executionProvider: args.executionProvider as string | undefined,
    workType: args.workType as string | undefined,
    workTypeTier: args.workTypeTier as string | undefined,
    workTypeFailoverHop: args.workTypeFailoverHop as string | undefined,
    supersededBy: args.supersededBy as string | undefined,
    operatorAuthorized: args.operatorAuthorized as boolean | undefined,
    routeExhausted: args.routeExhausted as boolean | undefined,
    noopDispatch: args.noopDispatch as boolean | undefined,
    pacingDefer: args.pacingDefer as boolean | undefined,
    deferSeconds: typeof args.deferSeconds === 'number' ? args.deferSeconds : undefined,
    // Empty array is meaningful (clears the graph) — only omit when absent.
    dependsOn: Array.isArray(args.dependsOn)
      ? (args.dependsOn as unknown[]).filter((d): d is string => typeof d === 'string')
      : undefined,
    outputTokens: typeof args.outputTokens === 'number' ? args.outputTokens : undefined,
  });
  if (!task) return { error: `Task not found: ${args.taskId}` };
  return task;
}

async function handleTasksNext(tenantId: string, args: Record<string, unknown>) {
  const task = await nextTask(tenantId, args.repo as string | undefined);
  if (!task) return { message: 'No pending tasks' };
  const counts = await countTasks(tenantId, { repo: args.repo as string | undefined });
  return { task, queueSummary: counts };
}

async function handleTasksClaim(tenantId: string, args: Record<string, unknown>) {
  const claimedBy = args.claimedBy as string | undefined;
  if (!claimedBy || typeof claimedBy !== 'string') return { error: 'claimedBy is required' };
  const ignoreRepos = Array.isArray(args.ignoreRepos)
    ? (args.ignoreRepos as unknown[]).filter((r): r is string => typeof r === 'string' && r.length > 0)
    : undefined;
  const localModels = Array.isArray(args.localModels)
    ? (args.localModels as unknown[]).filter((m): m is string => typeof m === 'string' && m.length > 0)
    : undefined;
  const task = await claimTask(tenantId, {
    claimedBy,
    taskId: args.taskId as string | undefined,
    repo: args.repo as string | undefined,
    ignoreRepos,
    leaseSeconds: args.leaseSeconds as number | undefined,
    localModels,
  });
  if (!task) return { claimed: false, message: 'No claimable pending task' };
  return { claimed: true, task };
}

async function handleTasksFail(tenantId: string, args: Record<string, unknown>) {
  const taskId = args.taskId as string | undefined;
  const error = args.error as string | undefined;
  if (!taskId || typeof taskId !== 'string') return { error: 'taskId is required' };
  if (!error || typeof error !== 'string') return { error: 'error is required' };
  const task = await failTask(tenantId, { taskId, error });
  if (!task) return { error: `Task not found: ${taskId}` };
  return task;
}

async function handleTasksDelete(tenantId: string, args: Record<string, unknown>, ctx: ToolContext = SYSTEM_CONTEXT) {
  const taskId = args.taskId as string | undefined;
  if (!taskId || typeof taskId !== 'string') return { error: 'taskId is required' };
  try {
    const result = await trashTask(tenantId, { taskId, reason: args.reason as string | undefined }, auditActorFromCtx(ctx));
    if (!result) return { error: `Task not found: ${taskId}` };
    return { deleted: true, trashId: result.trash.trashId, purgeAfter: result.trash.purgeAfter, task: result.task };
  } catch (err) {
    // Working-task refusal (and any store error) surfaces as a structured
    // error, matching this file's handler convention.
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

async function handleTasksRestore(tenantId: string, args: Record<string, unknown>, ctx: ToolContext = SYSTEM_CONTEXT) {
  const trashId = args.trashId as string | undefined;
  const taskId = args.taskId as string | undefined;
  if (!trashId && !taskId) return { error: 'trashId or taskId is required' };
  try {
    const task = await restoreTask(tenantId, { trashId, taskId }, auditActorFromCtx(ctx));
    if (!task) return { error: `No trashed task found for ${trashId ?? taskId}` };
    return { restored: true, task };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

async function handleTasksBulk(tenantId: string, args: Record<string, unknown>, ctx: ToolContext = SYSTEM_CONTEXT) {
  const operations = args.operations;
  if (!Array.isArray(operations) || operations.length === 0) {
    return { error: 'operations must be a non-empty array' };
  }
  // Plan-tier repo hard-cap — mirror handleTasksCreate, evaluated ONCE against
  // the whole batch's distinct NEW repos (a batch of creates must not sidestep
  // the cap one op at a time). A cap breach rejects the batch upfront: nothing
  // is applied, matching the single-create surface's throw-before-write posture.
  if (!ctx.local) {
    const newRepos = new Set<string>();
    for (const op of operations as Array<Record<string, unknown>>) {
      if (op && op.action === 'create' && typeof op.repo === 'string' && op.repo.trim()) newRepos.add(op.repo.trim());
    }
    if (newRepos.size) {
      const known = await tenantRepos(tenantId);
      const addedCount = [...newRepos].filter((r) => !known.includes(r)).length;
      const verdict = verdictFor('repos', ctx.plan ?? 'free', known.length + addedCount);
      if (!verdict.allowed) throw new EntitlementError(verdict);
    }
  }
  try {
    return await bulkTaskOperations(tenantId, {
      operations: operations as BulkTaskOperation[],
      stopOnError: args.stopOnError === true,
    });
  } catch (err) {
    if (err instanceof BulkValidationError) return { error: err.message };
    throw err;
  }
}

// ── MAILBOX handlers (durable swarm messaging — SWARM_MESSAGING P1) ──

async function handleMailSend(tenantId: string, args: Record<string, unknown>) {
  try {
    const msg = await sendMail(tenantId, {
      to: args.to as string,
      from: args.from as string,
      kind: args.kind as string | undefined,
      subject: args.subject as string,
      body: args.body as string | undefined,
      replyTo: args.replyTo as string | undefined,
      swarmId: args.swarmId as string | undefined,
    });
    return { sent: true, message: msg };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

async function handleMailInbox(tenantId: string, args: Record<string, unknown>) {
  const to = args.to;
  if (typeof to !== 'string' && !Array.isArray(to)) return { error: 'to is required (string or array of addresses)' };
  try {
    const { messages, unreadCount } = await inboxFor(tenantId, {
      to: to as string | string[],
      includeAcked: args.includeAcked === true,
      limit: typeof args.limit === 'number' ? args.limit : undefined,
    });
    return { count: messages.length, unreadCount, messages };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

async function handleMailAck(tenantId: string, args: Record<string, unknown>) {
  const id = args.id as string | undefined;
  if (!id || typeof id !== 'string') return { error: 'id is required' };
  try {
    const msg = await ackMail(tenantId, { messageId: id, ackedBy: args.ackedBy as string | undefined });
    if (!msg) return { error: `Message not found: ${id}` };
    return { acked: true, message: msg };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

// ── SWARM handlers (swarm task model — SWARM_MESSAGING P2) ──

async function handleSwarmLive(tenantId: string, args: Record<string, unknown>) {
  try {
    return await buildSwarmLive(tenantId, { host: typeof args.host === 'string' && args.host ? args.host : undefined });
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

async function handleSwarmPlan(tenantId: string, args: Record<string, unknown>) {
  if (!Array.isArray(args.children)) return { error: 'children is required (array of {title, ...})' };
  try {
    return await planSwarm(tenantId, {
      repo: args.repo as string,
      goal: args.goal as string,
      createdBy: args.createdBy as string,
      children: args.children as SwarmChildInput[],
      childCap: typeof args.childCap === 'number' ? args.childCap : undefined,
      parentTaskId: args.parentTaskId as string | undefined,
      consent: args.consent === true,
      notes: args.notes as string | undefined,
    });
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

async function handleSwarmApprove(tenantId: string, args: Record<string, unknown>) {
  const swarmId = args.swarmId as string | undefined;
  if (!swarmId || typeof swarmId !== 'string') return { error: 'swarmId is required' };
  try {
    const result = await approveSwarm(tenantId, swarmId, { approvedBy: args.approvedBy as string | undefined });
    if (!result) return { error: `Swarm not found: ${swarmId}` };
    return result;
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

async function handleSwarmStop(tenantId: string, args: Record<string, unknown>) {
  const swarmId = args.swarmId as string | undefined;
  if (!swarmId || typeof swarmId !== 'string') return { error: 'swarmId is required' };
  try {
    const result = await stopSwarm(tenantId, swarmId, {
      stoppedBy: args.stoppedBy as string | undefined,
      reason: args.reason as string | undefined,
    });
    if (!result) return { error: `Swarm not found: ${swarmId}` };
    return result;
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

const SWARM_STATUSES = new Set(['planning', 'paused', 'active', 'stopped', 'done']);

async function handleSwarmList(tenantId: string, args: Record<string, unknown>) {
  const status = args.status as string | undefined;
  if (status !== undefined && !SWARM_STATUSES.has(status)) {
    return { error: `status must be one of ${[...SWARM_STATUSES].join(', ')}` };
  }
  try {
    const swarms = await listSwarms(tenantId, {
      status: status as 'planning' | 'paused' | 'active' | 'stopped' | 'done' | undefined,
      repo: typeof args.repo === 'string' && args.repo.trim() ? args.repo.trim() : undefined,
      limit: typeof args.limit === 'number' ? args.limit : undefined,
    });
    return { count: swarms.length, swarms };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

async function handleSwarmGet(tenantId: string, args: Record<string, unknown>) {
  const swarmId = args.swarmId as string | undefined;
  if (!swarmId || typeof swarmId !== 'string') return { error: 'swarmId is required' };
  try {
    const result = await getSwarm(tenantId, swarmId);
    if (!result) return { error: `Swarm not found: ${swarmId}` };
    return result;
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

async function handleSwarmUpdateBudget(tenantId: string, args: Record<string, unknown>) {
  const swarmId = args.swarmId as string | undefined;
  if (!swarmId || typeof swarmId !== 'string') return { error: 'swarmId is required' };
  const tokenBudget = args.tokenBudget;
  if (typeof tokenBudget !== 'number') return { error: 'tokenBudget is required (a positive number)' };
  try {
    const result = await updateSwarmBudget(tenantId, swarmId, tokenBudget, {
      by: args.by as string | undefined,
    });
    if (!result) return { error: `Swarm not found: ${swarmId}` };
    return result;
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

// ── AGENT DISPATCH handlers (AGENT_MESSAGING_DISPATCH) ────

async function handleDispatchDelegate(tenantId: string, args: Record<string, unknown>) {
  try {
    return await delegateWork(tenantId, {
      from: args.from as string,
      work: args.work as string,
      description: args.description as string | undefined,
      repo: args.repo as string | undefined,
      mode: args.mode as DelegateInput['mode'],
      to: args.to as string | undefined,
      assignedAgent: args.assignedAgent as string | undefined,
      recommendedModel: args.recommendedModel as string | undefined,
      priority: args.priority as TaskPriority | undefined,
      children: args.children as DelegateInput['children'],
      childCap: args.childCap as number | undefined,
      consent: args.consent === true,
    });
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

async function handleMailClaimAsTask(tenantId: string, args: Record<string, unknown>) {
  const address = args.address as string | undefined;
  const defaultRepo = args.defaultRepo as string | undefined;
  const claimedBy = args.claimedBy as string | undefined;
  if (!address) return { error: 'address is required' };
  if (!defaultRepo) return { error: 'defaultRepo is required' };
  if (!claimedBy) return { error: 'claimedBy is required' };
  try {
    const claimed = await claimMailAsTask(tenantId, address, {
      defaultRepo,
      claimedBy,
      maxPerPoll: args.maxPerPoll as number | undefined,
    });
    return { count: claimed.length, claimed };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

async function handleMailTaskResult(tenantId: string, args: Record<string, unknown>) {
  const taskId = args.taskId as string | undefined;
  const outcome = args.outcome as string | undefined;
  const summary = args.summary as string | undefined;
  const from = args.from as string | undefined;
  if (!taskId) return { error: 'taskId is required' };
  if (outcome !== 'done' && outcome !== 'failed') return { error: 'outcome must be "done" or "failed"' };
  if (!summary) return { error: 'summary is required' };
  if (!from) return { error: 'from is required' };
  try {
    const result = await completeMailTask(tenantId, {
      taskId,
      outcome,
      summary,
      links: Array.isArray(args.links) ? args.links as string[] : undefined,
      from,
    }, args.taskNotes as string | undefined);
    return result ? { sent: true, message: result } : { sent: false, reason: 'task has no mail linkage in notes — not mail-derived' };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

// ── DISTRIBUTED TRACING handlers ──────────────────────────

function handleTracesRecord(args: Record<string, unknown>) {
  const taskId = args.taskId as string | undefined;
  const name = args.name as string | undefined;
  const service = args.service as SpanService | undefined;
  const startMs = args.startMs as number | undefined;
  const endMs = args.endMs as number | undefined;
  if (!taskId || typeof taskId !== 'string') return { error: 'taskId is required' };
  if (!name || typeof name !== 'string') return { error: 'name is required' };
  if (service !== 'gateway' && service !== 'runner' && service !== 'agent') return { error: 'service must be one of gateway|runner|agent' };
  if (typeof startMs !== 'number' || typeof endMs !== 'number') return { error: 'startMs and endMs (epoch ms) are required' };

  const status = args.status as SpanStatus | undefined;
  const span = recordSpan({
    traceKey: taskId,
    name,
    service,
    startMs,
    endMs,
    status: status === 'error' ? 'error' : 'ok',
    parentName: args.parentName as string | undefined,
    attributes: (args.attributes as Record<string, unknown> | undefined) ?? {},
    error: args.error as string | undefined,
  });
  return { recorded: !!span, span };
}

function handleTracesList(args: Record<string, unknown>) {
  const taskId = args.taskId as string | undefined;
  const limit = typeof args.limit === 'number' ? args.limit : 100;
  if (taskId) {
    return { taskId, spans: getSpans({ traceKey: taskId, limit }) };
  }
  return { traceIds: getTraceIds().slice(0, limit) };
}

// ── STRUCTURED REQUEST LOGGING handlers ───────────────────

function handleLogsRecord(tenantId: string, args: Record<string, unknown>) {
  const correlationId = args.correlationId as string | undefined;
  const service = args.service as LogService | undefined;
  const message = args.message as string | undefined;
  if (!correlationId || typeof correlationId !== 'string') return { error: 'correlationId is required' };
  if (service !== 'gateway' && service !== 'runner' && service !== 'agent') return { error: 'service must be one of gateway|runner|agent' };
  if (!message || typeof message !== 'string') return { error: 'message is required' };

  const level = args.level as LogLevel | undefined;
  const entry = recordLog({
    tenantId,
    correlationId,
    service,
    level: level && ['debug', 'info', 'warn', 'error'].includes(level) ? level : 'info',
    message,
    attributes: (args.attributes as Record<string, unknown> | undefined) ?? {},
  });
  return { recorded: !!entry, entry };
}

function handleLogsList(tenantId: string, args: Record<string, unknown>) {
  return {
    entries: getLogs({
      tenantId,
      correlationId: args.correlationId as string | undefined,
      service: args.service as LogService | undefined,
      level: args.level as LogLevel | undefined,
      q: args.q as string | undefined,
      since: typeof args.since === 'number' ? args.since : undefined,
      limit: typeof args.limit === 'number' ? args.limit : undefined,
    }),
  };
}

// ── TASK ARTIFACT handlers ────────────────────────────────

async function handleArtifactsRegister(tenantId: string, args: Record<string, unknown>) {
  const taskId = args.taskId as string | undefined;
  const repo = args.repo as string | undefined;
  const kind = args.kind as ArtifactKind | undefined;
  const filename = args.filename as string | undefined;
  const content = args.content as string | undefined;
  if (!taskId || typeof taskId !== 'string') return { error: 'taskId is required' };
  if (!repo || typeof repo !== 'string') return { error: 'repo is required' };
  if (!kind || typeof kind !== 'string') return { error: 'kind is required' };
  if (!filename || typeof filename !== 'string') return { error: 'filename is required' };
  if (typeof content !== 'string') return { error: 'content is required' };
  const artifact = await saveArtifact(tenantId, {
    taskId,
    repo,
    kind,
    filename,
    contentType: args.contentType as string | undefined,
    content,
  });
  return artifact;
}

async function handleArtifactsList(tenantId: string, args: Record<string, unknown>) {
  const taskId = args.taskId as string | undefined;
  if (!taskId || typeof taskId !== 'string') return { error: 'taskId is required' };
  const artifacts = await listArtifacts(tenantId, taskId);
  return { count: artifacts.length, artifacts };
}

// ── RUNNER JOB HISTORY handlers (task-1873b3be) ───────────

async function handleJobHistoryRecord(tenantId: string, args: Record<string, unknown>) {
  const repo = args.repo as string | undefined;
  const taskId = args.taskId as string | undefined;
  const status = args.status as JobHistoryStatus | undefined;
  if (!repo || typeof repo !== 'string') return { error: 'repo is required' };
  if (!taskId || typeof taskId !== 'string') return { error: 'taskId is required' };
  if (!status || !JOB_HISTORY_STATUSES.includes(status)) {
    return { error: `status must be one of ${JOB_HISTORY_STATUSES.join('|')}` };
  }
  const entry = await recordJobHistory(tenantId, {
    repo,
    taskId,
    status,
    resultLine: typeof args.resultLine === 'string' ? args.resultLine : undefined,
    errorExcerpt: typeof args.errorExcerpt === 'string' ? args.errorExcerpt : undefined,
    exitCode: typeof args.exitCode === 'number' ? args.exitCode : undefined,
    machine: typeof args.machine === 'string' ? args.machine : undefined,
    model: typeof args.model === 'string' ? args.model : undefined,
    logFile: typeof args.logFile === 'string' ? args.logFile : undefined,
    startedAtMs: typeof args.startedAtMs === 'number' ? args.startedAtMs : undefined,
    durationSeconds: typeof args.durationSeconds === 'number' ? args.durationSeconds : undefined,
  });
  return { recorded: true, entry };
}

async function handleJobHistorySearch(tenantId: string, args: Record<string, unknown>) {
  const status = args.status as JobHistoryStatus | undefined;
  return searchJobHistory(tenantId, {
    repo: typeof args.repo === 'string' ? args.repo : undefined,
    taskId: typeof args.taskId === 'string' ? args.taskId : undefined,
    status: status && JOB_HISTORY_STATUSES.includes(status) ? status : undefined,
    q: typeof args.q === 'string' ? args.q : undefined,
    since: typeof args.since === 'number' ? args.since : undefined,
    until: typeof args.until === 'number' ? args.until : undefined,
    limit: typeof args.limit === 'number' ? args.limit : undefined,
  });
}

// ── RUNNER LEASE handlers (ADR-011 slice 3) ───────────────

async function handleRunnerLeaseAcquire(tenantId: string, args: Record<string, unknown>) {
  const holder = args.holder as string | undefined;
  if (!holder || typeof holder !== 'string') return { error: 'holder is required' };
  return acquireLease(tenantId, {
    holder,
    machine: args.machine as string | undefined,
    account: args.account as string | undefined,
    taskId: args.taskId as string | undefined,
    slots: args.slots as number | undefined,
    leaseSeconds: args.leaseSeconds as number | undefined,
  });
}

async function handleRunnerLeaseHeartbeat(tenantId: string, args: Record<string, unknown>) {
  const holder = args.holder as string | undefined;
  if (!holder || typeof holder !== 'string') return { error: 'holder is required' };
  if (typeof args.slot !== 'number') return { error: 'slot is required (number)' };
  return heartbeatLease(tenantId, {
    holder,
    slot: args.slot,
    leaseSeconds: args.leaseSeconds as number | undefined,
    taskId: args.taskId as string | undefined,
    account: args.account as string | undefined,
  });
}

async function handleRunnerLeaseRelease(tenantId: string, args: Record<string, unknown>) {
  const holder = args.holder as string | undefined;
  if (!holder || typeof holder !== 'string') return { error: 'holder is required' };
  if (typeof args.slot !== 'number') return { error: 'slot is required (number)' };
  return releaseLease(tenantId, { holder, slot: args.slot });
}

async function handleRunnerLeaseList(tenantId: string, args: Record<string, unknown>) {
  return listLeases(tenantId, args.slots as number | undefined);
}

async function handleRunnerLeaseHistory(tenantId: string, args: Record<string, unknown>) {
  return { history: await listLeaseHistory(tenantId, {
    limit: args.limit as number | undefined,
    account: args.account as string | undefined,
    slot: args.slot as number | undefined,
  }) };
}

// ── KEYED LEASE handlers (SWARM_COORDINATOR_PLAN phase 1) ─────────────
// Validation lives in the store (KeyedLeaseValidationError); surface it as
// { error } like every other tool's bad-input path. Anything else propagates.

async function keyedLeaseCall<T>(fn: () => Promise<T>): Promise<T | { error: string }> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof KeyedLeaseValidationError) return { error: err.message };
    throw err;
  }
}

async function handleKeyedLeaseAcquire(tenantId: string, args: Record<string, unknown>) {
  return keyedLeaseCall(() => acquireKeyedLease(tenantId, {
    key: args.key as string,
    holder: args.holder as string,
    leaseSeconds: args.leaseSeconds as number | undefined,
    meta: args.meta as Record<string, unknown> | undefined,
  }));
}

async function handleKeyedLeaseHeartbeat(tenantId: string, args: Record<string, unknown>) {
  return keyedLeaseCall(() => heartbeatKeyedLease(tenantId, {
    key: args.key as string,
    holder: args.holder as string,
    leaseSeconds: args.leaseSeconds as number | undefined,
    epoch: args.epoch as number | undefined,
  }));
}

/**
 * force:true is an operator override, so it needs `configure` (plain release
 * needs only `work`, enforced at the dispatch chokepoint via TOOL_CAPS). The
 * RBAC map is per-tool, so the per-argument check lives here. Unlike the
 * shadow-mode chokepoint this is a HARD gate (a new capability, no prior
 * behavior to preserve): the would-be denial is still logged/audited through
 * assertCapability, then refused whatever RBAC_ENFORCE says. Loopback/local
 * and system/operator principals bypass, same as assertToolCapability.
 */
export function canForceReleaseLease(ctx: ToolContext | undefined): boolean {
  if (ctx?.local || ctx?.role === 'system' || ctx?.role === 'operator') return true;
  return ctxHasCapability(ctx, 'configure');
}

async function handleKeyedLeaseRelease(tenantId: string, args: Record<string, unknown>, ctx?: ToolContext) {
  const force = args.force === true;
  if (force && !canForceReleaseLease(ctx)) {
    try {
      assertCapability(ctx, 'configure', { action: 'lease_release:force' });
    } catch {
      // enforce mode throws after recording the denial — refused below either way
    }
    return { error: 'force release requires the configure capability', code: 'FORBIDDEN' };
  }
  return keyedLeaseCall(() => releaseKeyedLease(tenantId, {
    key: args.key as string,
    holder: args.holder as string,
    force,
    epoch: args.epoch as number | undefined,
  }));
}

async function handleKeyedLeaseList(tenantId: string, args: Record<string, unknown>) {
  return keyedLeaseCall(() => listKeyedLeases(tenantId, {
    prefix: args.prefix as string | undefined,
    limit: args.limit as number | undefined,
  }));
}

async function accountUsageCall<T>(fn: () => Promise<T>): Promise<T | { error: string }> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof AccountUsageValidationError) return { error: err.message };
    throw err;
  }
}

async function handleAccountUsageRecord(tenantId: string, args: Record<string, unknown>) {
  const arr = (v: unknown) => (Array.isArray(v) ? v : undefined);
  return accountUsageCall(() => recordAccountUsage(tenantId, {
    buckets: arr(args.buckets), readings: arr(args.readings), assets: arr(args.assets),
  }));
}

async function handleAccountUsageStatus(tenantId: string, args: Record<string, unknown>) {
  const frac = (v: unknown) => (typeof v === 'number' && v >= 0 && v < 1 ? v : undefined);
  return accountUsageCall(() => getAccountUsageStatus(tenantId, {
    account: typeof args.account === 'string' ? args.account : undefined,
    reserveWeekly: frac(args.reserveWeekly),
    reserveFiveHour: frac(args.reserveFiveHour),
  }));
}

async function handleRunnerHeartbeat(tenantId: string, args: Record<string, unknown>) {
  const machine = args.machine as string | undefined;
  const holder = args.holder as string | undefined;
  if (!machine || typeof machine !== 'string') return { error: 'machine is required' };
  if (!holder || typeof holder !== 'string') return { error: 'holder is required' };
  return recordHeartbeat(tenantId, {
    machine,
    holder,
    address: args.address as string | undefined,
    capabilities: Array.isArray(args.capabilities) ? args.capabilities as string[] : undefined,
  });
}

async function handleRunnerLiveness(tenantId: string, args: Record<string, unknown>) {
  return getRunnerLiveness(tenantId, { thresholdMinutes: args.thresholdMinutes as number | undefined });
}

async function handleWorkerLaneStatus(tenantId: string, args: Record<string, unknown>) {
  return getWorkerLaneStatus(tenantId, { thresholdMinutes: args.thresholdMinutes as number | undefined });
}

// ── RUNNER BACKLOG CURSOR handlers (task-e9163eb9) ─────────

async function handleBacklogCursorGet(tenantId: string) {
  return { consumed: await getBacklogCursor(tenantId) };
}

async function handleBacklogCursorSet(tenantId: string, args: Record<string, unknown>) {
  const consumed = args.consumed;
  if (typeof consumed !== 'number' || !Number.isFinite(consumed) || consumed < 0) {
    return { error: 'consumed is required (non-negative number)' };
  }
  return { consumed: await setBacklogCursor(tenantId, Math.floor(consumed)) };
}

async function handleBacklogLedgerGet(tenantId: string) {
  return { titles: await getConfirmedTitles(tenantId) };
}

async function handleBacklogLedgerAdd(tenantId: string, args: Record<string, unknown>) {
  const titles = args.titles;
  if (!Array.isArray(titles) || !titles.every(t => typeof t === 'string')) {
    return { error: 'titles is required (array of strings)' };
  }
  const clean = titles.filter(t => t.length > 0);
  return { titles: await addConfirmedTitles(tenantId, clean) };
}

// ── REPO handlers ─────────────────────────────────────────

async function handleReposList(tenantId: string, args: Record<string, unknown> = {}) {
  // ADR-021: unified roster = managed_repos.txt seed ∪ tenant's DB `repos` table.
  // repos_list is operator-only; `rosterTenant` lets the operator's runner ask
  // for ANOTHER tenant's own rows (no seed) to bind that tenant's task (G5 N-2).
  const rosterTenant = typeof args.rosterTenant === 'string' && args.rosterTenant.trim() ? args.rosterTenant.trim() : '';
  const repos = rosterTenant && rosterTenant !== tenantId
    ? await listTenantRoster(rosterTenant)
    : await listReposUnified(tenantId);
  return {
    total: repos.length,
    withAiFolder: repos.filter(r => r.hasAiFolder).length,
    gitRepos: repos.filter(r => r.isGitRepo).length,
    repos,
  };
}

async function handleReposStatus(args: Record<string, unknown>) {
  const repo = args.repo as string | undefined;
  if (!repo || typeof repo !== 'string') return { error: 'repo is required' };
  return getRepoStatus(repo);
}

async function handleReposCardList(tenantId: string) {
  const cards = await listRepoCards(tenantId);
  return { count: cards.length, cards };
}

async function handlePlanList(tenantId: string, args: Record<string, unknown>) {
  const { days, nextCursor } = await listPlanPage(tenantId, {
    repo: args.repo as string | undefined,
    limit: args.limit as number | undefined,
    cursor: args.cursor as string | undefined,
  });
  return { count: days.length, days, ...(nextCursor ? { nextCursor } : {}) };
}

async function handlePlanSet(tenantId: string, args: Record<string, unknown>) {
  const repo = args.repo as string;
  if (!repo) return { error: 'repo is required' };
  const days = args.days as PlanDayInput[] | undefined;
  if (!Array.isArray(days) || days.length === 0) return { error: 'days[] is required' };
  const result = await setPlan(tenantId, {
    repo,
    startDate: args.startDate as string | undefined,
    fireHourUtc: args.fireHourUtc as number | undefined,
    replace: args.replace as boolean | undefined,
    days,
  });
  if (!result) return { error: 'DB not connected — plan not saved' };
  return { saved: true, ...result };
}

async function handlePlanDelete(tenantId: string, args: Record<string, unknown>, ctx: ToolContext = SYSTEM_CONTEXT) {
  const repo = args.repo as string | undefined;
  if (!repo || typeof repo !== 'string') return { error: 'repo is required' };
  const result = await trashPlanDays(tenantId, { repo, reason: args.reason as string | undefined }, auditActorFromCtx(ctx));
  if (!result) return { error: `No plan days found for repo: ${repo}` };
  return { deleted: true, trashId: result.trash.trashId, days: result.dayCount, purgeAfter: result.trash.purgeAfter };
}

async function handlePlanRestore(tenantId: string, args: Record<string, unknown>, ctx: ToolContext = SYSTEM_CONTEXT) {
  const trashId = args.trashId as string | undefined;
  const repo = args.repo as string | undefined;
  if (!trashId && !repo) return { error: 'trashId or repo is required' };
  const result = await restorePlan(tenantId, { trashId, repo }, auditActorFromCtx(ctx));
  if (!result) return { error: `No trashed plan found for ${trashId ?? repo}` };
  return { restored: result.restoredDays.length > 0, ...result };
}

async function handleTrashList(tenantId: string, args: Record<string, unknown>) {
  const entries = await listTrash(tenantId, {
    kind: args.kind as TrashKind | undefined,
    repo: args.repo as string | undefined,
    limit: args.limit as number | undefined,
  });
  return { count: entries.length, entries };
}

// ── HANDOFF handlers ──────────────────────────────────────

async function handleHandoffWrite(tenantId: string, args: Record<string, unknown>) {
  const repo = args.repo as string;
  if (!repo) return { error: 'repo is required' };
  const content = args.content as string;
  if (!content || !content.trim()) return { error: 'content is required' };
  // The brain atom first: it is what the local stdio server (no Docker) reads,
  // so a handoff written here survives `myai down` (v1 G2 B2, both directions).
  let atom: { path: string; sha8: string } | undefined;
  let atomError: string | undefined;
  try {
    atom = writeHandoffAtom(repo, content, brainEnvEnsured(tenantId));
  } catch (err) {
    atomError = (err as Error).message;
    log.warn({ err, repo }, 'handoff_write: brain handoff atom not written — Mongo only');
  }
  const handoff = await writeHandoff(tenantId, {
    repo,
    content,
    summary: args.summary as string | undefined,
    author: args.author as string | undefined,
    branch: args.branch as string | undefined,
    machine: args.machine as string | undefined,
    sessionId: args.sessionId as string | undefined,
    ...(atom ? { metadata: { atom: atom.path } } : {}),
  });
  if (!handoff && !atom) return { error: `DB not connected and no brain (${atomError}) — handoff not saved` };
  return { saved: true, handoff: handoff ?? undefined, ...(atom ? { atom } : { atomError }) };
}

/**
 * Commit a handoff as a `handoff` atom (slug `handoff`). A rewrite of content
 * that already has an atom would dedup to the OLD file and leave a newer atom
 * as the headline, so a stale dedup is re-written under a stamped slug; and
 * a handoff never shares its second with the previous one (waitForFreshSecond).
 * KEEP IN SYNC with handoffWrite in scripts/lib/mcp_local_stdio.mjs.
 */
function writeHandoffAtom(repo: string, content: string, env: NodeJS.ProcessEnv): { path: string; sha8: string } {
  waitForFreshSecond(repo, env);
  const first = writeAtom({ kind: 'handoff', repo, slug: 'handoff', content, topic: 'continuity' }, env);
  if (first.created || brainHeadline(repo, env)?.path === first.path) return { path: first.path, sha8: first.sha8 };
  const again = writeAtom({ kind: 'handoff', repo, slug: `handoff-${toStamp(new Date())}`, content, topic: 'continuity' }, env);
  return { path: again.path, sha8: again.sha8 };
}

async function handleHandoffRead(tenantId: string, args: Record<string, unknown>) {
  const repo = args.repo as string | undefined;
  if (!repo) {
    const handoffs = await listLatestHandoffs(tenantId, (args.limit as number) || 100);
    return { count: handoffs.length, handoffs };
  }
  return readHandoffReconciled(tenantId, repo, { historyLimit: (args.history as number) || 0 }, brainEnvFor(tenantId));
}

async function handleSessionExport(tenantId: string, args: Record<string, unknown>) {
  const sessionId = args.sessionId as string;
  if (!sessionId) return { error: 'sessionId is required' };
  const bundle = await exportSession(tenantId, sessionId);
  if (!bundle) return { error: `Session ${sessionId} not found` };
  return { exported: true, bundle };
}

async function handleSessionImport(tenantId: string, args: Record<string, unknown>) {
  const bundle = args.bundle as SessionExport | undefined;
  if (!bundle || typeof bundle !== 'object') return { error: 'bundle is required' };
  try {
    const session = await importSession(tenantId, bundle, { preserveId: Boolean(args.preserveId) });
    return {
      imported: true,
      sessionId: session.id,
      agentName: session.agentName,
      messageCount: session.messages.length,
    };
  } catch (err) {
    return { error: (err as Error).message };
  }
}

async function handleSessionRecall(tenantId: string, args: Record<string, unknown>) {
  return recallSessionContext(tenantId, {
    agentName: args.agentName as string | undefined,
    limit: args.limit as number | undefined,
    perSessionMessages: args.perSessionMessages as number | undefined,
  });
}

async function handleContextBoot(tenantId: string, args: Record<string, unknown>) {
  const bootStartedAt = Date.now();
  const bundle = await buildBootBundle(tenantId, {
    repo: args.repo as string | undefined,
    query: args.query as string | undefined,
    expandLimit: args.expandLimit as number | undefined,
    crossProject: args.crossProject as boolean | undefined,
    budget: args.budget as number | undefined,
  });
  // Continuity meter: every boot bundle served is a cold start the agent did
  // not pay for by re-reading state files. Fire-and-forget. The baseline stamp
  // is the measured legacy file-read cost — the today-vs-brain comparator.
  // durationMs is the real wall-clock assembly time — the time-to-context
  // comparator's "brain" side.
  void recordContextServed(tenantId, {
    repo: bundle.parts.activeProject,
    tool: 'context_boot',
    tokens: bundle.tokenEstimate,
    baselineTokens: estimateLegacyBootTokens(),
    durationMs: Date.now() - bootStartedAt,
    userId: args.userId as string | undefined,
  });
  // Activation funnel: first boot bundle = the tenant reached "first brain boot".
  // Idempotent + fire-and-forget (ADR-014 posture) — every boot re-fires, only
  // the first stamps the milestone.
  void recordActivation(tenantId, 'first_brain_boot', { repo: bundle.parts.activeProject });
  // W3.3 live recall telemetry (B-7 logging half): only the lazy `deeper`
  // search actually surfaces atom-level candidates worth scoring — the tight
  // brief with no query runs no search and has nothing to log.
  if (bundle.deeper && bundle.deeper.length > 0) {
    const refFor = (s: { repo: string; source: string; snippet: string }) =>
      `${s.repo}:${s.source}:${s.snippet.slice(0, 40)}`;
    recordRecallEvent({
      tool: 'context_boot',
      repo: bundle.parts.activeProject,
      query: args.query as string | undefined,
      candidates: bundle.deeper.map(refFor),
      chosen: bundle.deeper.slice(0, 1).map(refFor),
    });
  }
  return bundle;
}

async function handleContinuityStats(tenantId: string, args: Record<string, unknown>) {
  return getContinuityStats(tenantId, { repo: args.repo as string | undefined });
}

async function handleUserSavings(tenantId: string, args: Record<string, unknown>) {
  return getUserSavings(tenantId, { userId: (args.userId as string | undefined)?.trim() || undefined });
}

async function handleActivationFunnel(tenantId: string, args: Record<string, unknown>) {
  if (args.dropoff === true) {
    const days = typeof args.sinceDays === 'number' && args.sinceDays > 0 ? args.sinceDays : undefined;
    return getFunnelDropoff({
      granularity: args.cohort === 'week' ? 'week' : 'month',
      since: days ? new Date(Date.now() - days * 86_400_000) : undefined,
    });
  }
  if (args.selfServe === true) {
    return getSelfServeConversion();
  }
  if (args.hostedBrain === true) {
    return getHostedBrainConversion();
  }
  if (args.fleet === true) {
    const days = typeof args.sinceDays === 'number' && args.sinceDays > 0 ? args.sinceDays : undefined;
    const since = days ? new Date(Date.now() - days * 86_400_000) : undefined;
    return getActivationRollup({ since });
  }
  return getActivationFunnel(tenantId);
}

function handlePerfStats() {
  // Process-wide meter (not tenant-scoped): latency is a property of the gateway
  // process, and it carries no tenant content — only tool names + timings.
  return getPerfStats();
}

function handleSloStatus() {
  // Process-wide, like perf_stats — SLOs are a property of the gateway process.
  // Evaluate current breaches live off the perf meter alongside the config.
  return { ...getSloAlertStatus(), currentBreaches: evaluateBreaches(getPerfStats().tools) };
}

function handleCanaryStatus() {
  // Process-wide, like slo_status — the canary probes the gateway process's own
  // control plane; its synthetic tenants never belong to any real tenant.
  return { ...getSyntheticCanaryStatus(), latestRun: getLatestCanaryResult(), history: getCanaryHistory() };
}

async function handleFleetRunStart(tenantId: string, args: Record<string, unknown>) {
  const runId = args.runId as string;
  if (!runId) return { error: 'runId is required' };
  const repos = args.repos as FleetRepoInput[] | undefined;
  if (!Array.isArray(repos) || repos.length === 0) return { error: 'repos[] is required' };
  const run = await startFleetRun(tenantId, {
    runId,
    type: args.type as string | undefined,
    machine: args.machine as string | undefined,
    agent: args.agent as string | undefined,
    repos,
  });
  if (!run) return { error: 'DB not connected — fleet run not saved' };
  return { started: true, run };
}

async function handleFleetRunRepoUpdate(tenantId: string, args: Record<string, unknown>) {
  const runId = args.runId as string;
  const repo = args.repo as string;
  if (!runId || !repo) return { error: 'runId and repo are required' };
  const patch: FleetRepoPatch = {
    decision: args.decision as string | undefined,
    action: args.action as string | undefined,
    actionStatus: args.actionStatus as FleetRepoActionStatus | undefined,
    detail: args.detail as string | undefined,
    prUrl: args.prUrl as string | undefined,
    recommendation: args.recommendation as string | undefined,
  };
  const run = await updateFleetRepo(tenantId, runId, repo, patch);
  if (!run) return { error: 'run/repo not found or DB not connected' };
  return { updated: true, run };
}

async function handleFleetRunFinish(tenantId: string, args: Record<string, unknown>) {
  const runId = args.runId as string;
  if (!runId) return { error: 'runId is required' };
  const status = (args.status as 'completed' | 'aborted' | undefined) ?? 'completed';
  const run = await finishFleetRun(tenantId, runId, status);
  if (!run) return { error: 'run not found or DB not connected' };
  return { finished: true, run };
}

async function handleFleetRunLatest(tenantId: string) {
  const run = await latestFleetRun(tenantId);
  return { run };
}

async function handleFleetRunList(tenantId: string, args: Record<string, unknown>) {
  const runs = await listFleetRuns(tenantId, args.limit as number | undefined);
  return { count: runs.length, runs };
}

async function handleReposCardUpsert(tenantId: string, args: Record<string, unknown>) {
  const repoName = args.repoName as string;
  if (!repoName) return { error: 'repoName is required' };
  const card = await upsertRepoCard(tenantId, {
    repoName,
    description: args.description as string | undefined,
    group: args.group as string | undefined,
    localhostUrl: args.localhostUrl as string | undefined,
    appUrl: args.appUrl as string | undefined,
    apiUrl: args.apiUrl as string | undefined,
    mongo: args.mongo as string | undefined,
    vercelUrl: args.vercelUrl as string | undefined,
    dnsUrl: args.dnsUrl as string | undefined,
    lastStatus: args.lastStatus as string | undefined,
    lastStatusLevel: args.lastStatusLevel as RepoCardLevel | undefined,
    reportedBy: args.reportedBy as string | undefined,
    commitsAhead: typeof args.commitsAhead === 'number' ? args.commitsAhead : undefined,
  });
  if (!card) return { error: 'DB not connected — card not saved' };
  // Activation funnel: registering an app-directory card = a project was
  // connected to myAI ("init"). First card stamps the milestone; every wrap-up
  // re-fires harmlessly. Idempotent, fire-and-forget.
  void recordActivation(tenantId, 'init', { repo: repoName });
  return { saved: true, card };
}

async function handleNewApp(tenantId: string, args: Record<string, unknown>) {
  const idea = args.idea as string | undefined;
  if (!idea || typeof idea !== 'string' || !idea.trim()) return { error: 'idea is required' };
  const result = await createNewApp(tenantId, {
    idea,
    name: args.name as string | undefined,
    group: args.group as string | undefined,
    trigger: args.trigger as boolean | undefined,
  });
  // Product meter (ADR-014): app.generated on success. Fire-and-forget — a
  // meter failure never fails the scaffold. Non-deterministic eventId (not
  // re-emitted). Skip on an error result so we only meter real apps.
  if (!(result && typeof result === 'object' && 'error' in result)) {
    await recordUsage(tenantId, {
      eventId: `usage-app-${randomUUID()}`,
      type: 'app.generated',
      source: 'gateway',
      metadata: { tool: 'new_app', name: args.name },
    });
  }
  return result;
}

// ── CONNECTOR handlers ────────────────────────────────────

async function handleConnectorsList(tenantId: string) {
  const connectors = await listConnectors(tenantId);
  const enabled = connectors.filter((c) => c.enabled).length;
  const needsKey = connectors.filter((c) => (c.requiresEnv?.length ?? 0) > 0).length;
  return { count: connectors.length, enabled, needsKey, connectors };
}

async function handleConnectorsSeed(tenantId: string) {
  const result = await seedDefaultConnectors(tenantId);
  if (!result) return { error: 'DB not connected — connectors not seeded' };
  return { ok: true, ...result };
}

async function handleConnectorsSet(tenantId: string, args: Record<string, unknown>, ctx: ToolContext) {
  const key = args.key as string;
  if (!key) return { error: 'key is required' };
  try {
    const connector = await upsertConnector(tenantId, {
      key,
      label: args.label as string | undefined,
      category: args.category as string | undefined,
      transport: args.transport as ConnectorTransport | undefined,
      description: args.description as string | undefined,
      url: args.url as string | undefined,
      command: args.command as string | undefined,
      args: args.args as string[] | undefined,
      env: args.env as Record<string, string> | undefined,
      requiresEnv: args.requiresEnv as string[] | undefined,
      enabled: args.enabled as boolean | undefined,
    }, auditActorFromCtx(ctx));
    if (!connector) return { error: 'DB not connected — connector not saved' };
    return { saved: true, connector };
  } catch (err) {
    return { error: (err as Error).message };
  }
}

// ── Tenant MCP tool plugins (task-6f9ae8ea, env-gated) ────────────────
// Registry surface only — plugin DISPATCH lives in mcp/handler.ts (the
// tools/call fallthrough after a TOOL_DEFINITIONS miss), so a plugin can
// never shadow a built-in tool. `reservedNames` hands the built-in surface
// to the validator without a plugin-tools → tools import cycle.
const BUILTIN_TOOL_NAMES: ReadonlySet<string> = new Set(TOOL_DEFINITIONS.map((t) => t.name));

async function handlePluginToolsRegister(tenantId: string, args: Record<string, unknown>, ctx: ToolContext) {
  try {
    // Tool arg is `schema` (check_capability_counts.sh derives the shipped
    // tool count from `inputSchema:` occurrences in this file — a property
    // literally named inputSchema would inflate it); the store field stays
    // `inputSchema` to mirror the MCP tools/list shape it feeds.
    const plugin = await registerPluginTool(tenantId, { ...args, inputSchema: args.schema }, {
      reservedNames: BUILTIN_TOOL_NAMES,
      actor: auditActorFromCtx(ctx),
    });
    return { saved: true, plugin };
  } catch (err) {
    return { error: (err as Error).message };
  }
}

async function handlePluginToolsList(tenantId: string) {
  const plugins = await listPluginTools(tenantId);
  return { count: plugins.length, plugins };
}

async function handlePluginToolsRemove(tenantId: string, args: Record<string, unknown>, ctx: ToolContext) {
  try {
    return await removePluginTool(tenantId, args.name, auditActorFromCtx(ctx));
  } catch (err) {
    return { error: (err as Error).message };
  }
}

async function handleConnectorsToggle(tenantId: string, args: Record<string, unknown>, ctx: ToolContext) {
  const key = args.key as string;
  if (!key) return { error: 'key is required' };
  if (typeof args.enabled !== 'boolean') return { error: 'enabled (boolean) is required' };
  const connector = await setConnectorEnabled(tenantId, key, args.enabled, auditActorFromCtx(ctx));
  if (!connector) return { error: 'DB not connected — connector not updated' };
  return { saved: true, connector };
}

async function handleConnectorsRemove(tenantId: string, args: Record<string, unknown>, ctx: ToolContext) {
  const key = args.key as string;
  if (!key) return { error: 'key is required' };
  const result = await removeConnector(tenantId, key, auditActorFromCtx(ctx));
  if (!result) return { error: 'DB not connected — connector not removed' };
  return { ok: true, ...result };
}

async function handleConnectorsMcpConfig(tenantId: string) {
  return buildMcpConfig(tenantId);
}

async function handleReposPriority(tenantId: string) {
  const ranked = await prioritizeRepos(tenantId);
  return { count: ranked.length, ranked };
}

async function handleReposScan(tenantId: string, args: Record<string, unknown>) {
  const path = args.path as string;
  if (!path) return { error: 'path is required' };

  try {
    return await scanDirectory({
      path,
      maxDepth: args.maxDepth as number | undefined,
      register: args.register as boolean | undefined,
      tenantId,
    });
  } catch (err) {
    return { error: (err as Error).message };
  }
}

async function handleReposUpsert(tenantId: string, args: Record<string, unknown>, ctx?: ToolContext) {
  const name = args.name as string;
  const path = args.path as string;
  if (!name) return { error: 'name is required' };
  if (!path) return { error: 'path is required' };
  // G5 NF-1: a non-operator tenant may only register repos under its own root.
  if (!(ctx?.local || ctx?.role === 'system' || ctx?.role === 'operator')) {
    try {
      assertTenantRepoPath(tenantId, name, path);
    } catch (err) {
      return { error: (err as Error).message };
    }
  }

  const repo = await upsertRepo(tenantId, {
    name,
    path,
    gitRemote: args.gitRemote as string | undefined,
    brainNamespace: args.brainNamespace as string | undefined,
    stack: args.stack as string[] | undefined,
    group: args.group as string | undefined,
    source: args.source as 'seed' | 'myai-init' | 'scan' | 'manual' | 'headless-new-app' | undefined,
    enabled: args.enabled as boolean | undefined,
    lastSeenAt: new Date(),
  });
  if (!repo) return { error: 'DB not connected — repo not registered' };
  return { registered: true, repo };
}

// ── CODE-GRAPH / PR IMPACT handlers ───────────────────────

function resolveGraphRepoRoot(repoArg: unknown): string {
  const config = getConfig();
  if (!repoArg || typeof repoArg !== 'string') return config.aiRoot;
  if (existsSync(repoArg)) return repoArg;
  const match = listRepoPaths().find(r => r.name === repoArg || r.path === repoArg || r.path.endsWith(`/${repoArg}`));
  return match?.path ?? config.aiRoot;
}

async function handleGetPrImpact(args: Record<string, unknown>) {
  try {
    const repoRoot = resolveGraphRepoRoot(args.repo);
    const files = args.files as string[] | undefined;
    const base = args.base as string | undefined;
    const head = args.head as string | undefined;
    if ((!files || files.length === 0) && !(base && head)) {
      return { error: 'provide either files, or both base and head' };
    }
    const changed = resolveChangedFiles(repoRoot, { files, base, head });
    const graph = buildCodeGraph(repoRoot);
    return { repo: repoRoot, ...computePrImpact(graph, changed, { maxDepth: args.maxDepth as number | undefined }) };
  } catch (err) {
    return { error: (err as Error).message };
  }
}

async function handleTriagePrs(args: Record<string, unknown>) {
  try {
    const repoRoot = resolveGraphRepoRoot(args.repo);
    const prs = args.prs as PrTriageInput[] | undefined;
    if (!prs || !Array.isArray(prs) || prs.length === 0) return { error: 'prs (non-empty array) is required' };
    const graph = buildCodeGraph(repoRoot);
    const ranked = triagePrs(graph, prs, { maxDepth: args.maxDepth as number | undefined });
    return { repo: repoRoot, count: ranked.length, ranked };
  } catch (err) {
    return { error: (err as Error).message };
  }
}

function parseEdgeTypes(raw: unknown): EdgeType[] | undefined {
  if (!raw) return undefined;
  const arr = raw as string[];
  for (const t of arr) {
    if (!ALL_EDGE_TYPES.includes(t as EdgeType)) {
      throw new Error(`unknown edge type '${t}', must be one of ${ALL_EDGE_TYPES.join(', ')}`);
    }
  }
  return arr as EdgeType[];
}

async function handleGetNeighbors(args: Record<string, unknown>) {
  try {
    const repoRoot = resolveGraphRepoRoot(args.repo);
    const query = args.node as string | undefined;
    if (!query) return { error: 'node is required' };
    const direction = (args.direction as 'out' | 'in' | 'both' | undefined) ?? 'out';
    const edgeTypes = parseEdgeTypes(args.edgeTypes);

    const graph = buildCodeGraph(repoRoot);
    const resolved = resolveGraphNode(graph, query);
    if (resolved.length === 0) return { error: `node/symbol not found: ${query}` };

    const neighbors = resolved.flatMap(file =>
      getNeighbors(graph, file, { edgeTypes, direction }).map(n => ({ from: file, ...n }))
    );
    return { repo: repoRoot, query, resolved, direction, neighbors };
  } catch (err) {
    return { error: (err as Error).message };
  }
}

async function handleShortestPath(args: Record<string, unknown>) {
  try {
    const repoRoot = resolveGraphRepoRoot(args.repo);
    const srcQuery = args.src as string | undefined;
    const dstQuery = args.dst as string | undefined;
    if (!srcQuery || !dstQuery) return { error: 'src and dst are required' };
    const edgeTypes = parseEdgeTypes(args.edgeTypes);

    const graph = buildCodeGraph(repoRoot);
    const srcCandidates = resolveGraphNode(graph, srcQuery);
    const dstCandidates = resolveGraphNode(graph, dstQuery);
    if (srcCandidates.length === 0) return { error: `src node/symbol not found: ${srcQuery}` };
    if (dstCandidates.length === 0) return { error: `dst node/symbol not found: ${dstQuery}` };

    let best: string[] | null = null;
    let bestKey = '';
    for (const s of srcCandidates) {
      for (const d of dstCandidates) {
        const path = shortestPath(graph, s, d, { edgeTypes });
        if (!path) continue;
        const key = `${s}|${d}`;
        if (!best || path.length < best.length || (path.length === best.length && key < bestKey)) {
          best = path;
          bestKey = key;
        }
      }
    }

    return { repo: repoRoot, src: srcQuery, dst: dstQuery, path: best, found: best !== null };
  } catch (err) {
    return { error: (err as Error).message };
  }
}

// ── AGENT / SKILL handlers ────────────────────────────────

async function handleAgentsList(args: Record<string, unknown>) {
  const all = loadAgents();
  const categoryFilter = args.category as string | undefined;
  const items = Array.from(all.values())
    .filter(a => !categoryFilter || a.category === categoryFilter)
    .map(a => ({
      name: a.name,
      category: a.category,
      description: a.description,
      toolCount: a.tools.length,
      tools: a.tools,
    }));
  return { count: items.length, agents: items };
}

async function handleSkillsList(args: Record<string, unknown>) {
  const all = loadSkills();
  const agentFilter = args.agent as string | undefined;
  const items = Array.from(all.values())
    .filter(s => {
      if (!agentFilter) return true;
      // Skills aren't strictly tagged by owning agent — fall back to filename prefix match
      return s.name.toLowerCase().includes(agentFilter.toLowerCase());
    })
    .map(s => ({
      name: s.name,
      description: s.description,
      triggers: s.triggers,
    }));
  return { count: items.length, skills: items };
}

// ── INVOKE handlers ───────────────────────────────────────

async function handleAgentsInvoke(tenantId: string, args: Record<string, unknown>) {
  const agentName = args.agent as string | undefined;
  const message = args.message as string | undefined;
  if (!agentName || typeof agentName !== 'string') return { error: 'agent is required' };
  if (!message || typeof message !== 'string') return { error: 'message is required' };
  const repo = args.repo as string | undefined;
  const includeMemoryContext = (args.includeMemoryContext as boolean) || false;
  const maxTokens = (args.maxTokens as number) || 4096;

  if (!isLlmConfigured()) {
    return { error: 'LLM provider not configured. Set ANTHROPIC_API_KEY, DEEPSEEK_API_KEY, MOONSHOT_API_KEY, or enable bridge/direct/ollama mode.' };
  }

  const agents = loadAgents();
  const agent = agents.get(agentName);
  if (!agent) {
    return { error: `Agent not found: ${agentName}. Use agents_list to see available agents.` };
  }

  let userContent = message;
  if (includeMemoryContext) {
    if (!repo) {
      return { error: 'includeMemoryContext requires repo parameter' };
    }
    const memCtx = await handleMemoryContext(tenantId, { repo, query: message }) as { text: string };
    userContent = `${memCtx.text}\n\n---\n\n${message}`;
  }

  const start = Date.now();
  const response = await llmComplete({
    systemPrompt: agent.instructions,
    messages: [{ role: 'user', content: userContent }],
    maxTokens,
    routingContext: {
      agent: agentName,
      ...(args.tier ? { tier: args.tier as any } : {}),
      ...(args.workType ? { workType: args.workType as any } : {}),
    },
  });
  const elapsedMs = Date.now() - start;

  if (!response) return { error: 'LLM returned no response' };

  // premium=true marks a runner-claimed autonomous agentic session (the
  // billable unit the pricing page sells — same lane signal as
  // task-store.ts's product-meter stamping, ADR-014 follow-up 2). Callers
  // outside the runner (interactive chat) never set this.
  const premium = !!args.premium;

  // Product meter (ADR-014): agent.invoked — the interactive premium surface.
  await recordUsage(tenantId, {
    eventId: `usage-agent-${randomUUID()}`,
    type: 'agent.invoked',
    source: 'gateway',
    repo,
    metadata: { tool: 'agents_invoke', agent: agentName, model: response.model, ...(premium ? { premium: true } : {}) },
  });

  // Cost meter (this change) — agents_invoke previously never wrote a
  // BudgetUsage row, so its $ cost was invisible to the budget guard and to
  // any cost-attribution breakdown. Record it here with the repo/task-type/
  // premium dimensions the breakdown groups by.
  await recordBudgetUsage(
    { systemPrompt: agent.instructions, messages: [{ role: 'user', content: userContent }] },
    response,
    { tenantId, agentName, repo, taskType: agent.category, premium },
  );

  return {
    agent: agent.name,
    category: agent.category,
    content: response.content,
    provider: response.provider,
    model: response.model,
    inputTokens: response.inputTokens,
    outputTokens: response.outputTokens,
    costUsd: response.costUsd,
    elapsedMs,
    memoryContextIncluded: includeMemoryContext,
  };
}

async function handleSkillsInvoke(args: Record<string, unknown>) {
  const skillName = args.skill as string;
  const message = args.message as string;
  const maxTokens = (args.maxTokens as number) || 4096;

  if (!isLlmConfigured()) {
    return { error: 'LLM provider not configured. Set ANTHROPIC_API_KEY, DEEPSEEK_API_KEY, MOONSHOT_API_KEY, or enable bridge/direct/ollama mode.' };
  }

  const skills = loadSkills();
  const skill = skills.get(skillName);
  if (!skill) {
    return { error: `Skill not found: ${skillName}. Use skills_list to see available skills.` };
  }

  const start = Date.now();
  const response = await llmComplete({
    systemPrompt: skill.playbook,
    messages: [{ role: 'user', content: message }],
    maxTokens,
    routingContext: {
      tier: (args.tier as any) || undefined,
      workType: (args.workType as any) || undefined,
    },
  });
  const elapsedMs = Date.now() - start;

  if (!response) return { error: 'LLM returned no response' };

  return {
    skill: skill.name,
    triggers: skill.triggers,
    content: response.content,
    provider: response.provider,
    model: response.model,
    inputTokens: response.inputTokens,
    outputTokens: response.outputTokens,
    costUsd: response.costUsd,
    elapsedMs,
  };
}

// ── SCHEDULE handlers ─────────────────────────────────────

async function handleSchedulesList(tenantId: string, args: Record<string, unknown>) {
  const schedules = await listSchedules(tenantId, {
    enabled: args.enabled as boolean | undefined,
    kind: args.kind as ScheduleKind | undefined,
    status: args.status as ScheduleStatus | undefined,
    limit: args.limit as number | undefined,
  });
  return { count: schedules.length, schedules };
}

async function handleSchedulesCreate(tenantId: string, args: Record<string, unknown>, ctx?: ToolContext) {
  const name = args.name as string | undefined;
  const cronExpr = args.cronExpr as string | undefined;
  const kind = args.kind as ScheduleKind | undefined;
  const target = args.target as string | undefined;
  const message = args.message as string;

  if (!name || typeof name !== 'string') return { error: 'name is required' };
  if (!kind || typeof kind !== 'string') return { error: 'kind is required (agent | skill | tool)' };
  if (!target || typeof target !== 'string') return { error: 'target is required' };
  if (!cronExpr || typeof cronExpr !== 'string') return { error: 'cronExpr is required' };

  if (!isValidCronExpr(cronExpr)) {
    return { error: `Invalid cron expression: "${cronExpr}". Use 5-field format (min hour day month dow), e.g. "0 9 * * *".` };
  }

  // G5 N-1: the schedule may only target a tool its creator can call; it runs
  // as the creator's tenant (scheduler/schedule-auth.ts), never as `system`.
  if (ctx && target && kind && !scheduleTargetAllowed(ctx, kind, target)) {
    return { error: `Tool ${scheduleToolName(kind, target)} is not available to this tenant, so it cannot be scheduled.` };
  }

  // Validate target exists at create-time so callers get fast feedback
  if (kind === 'agent') {
    const agents = loadAgents();
    if (!agents.has(target)) {
      return { error: `Agent not found: ${target}. Use agents_list to see available agents.` };
    }
  } else if (kind === 'skill') {
    const skills = loadSkills();
    if (!skills.has(target)) {
      return { error: `Skill not found: ${target}. Use skills_list to see available skills.` };
    }
  } else if (kind === 'tool') {
    const known = new Set(TOOL_DEFINITIONS.map(t => t.name));
    if (!known.has(target)) {
      return { error: `Tool not found: ${target}. Must be one of the registered MCP tools.` };
    }
    // Tool kind requires message to be JSON-parseable args object.
    const trimmedMessage = typeof message === 'string' ? message.trim() : '';
    if (trimmedMessage) {
      try {
        const parsed = JSON.parse(trimmedMessage);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return { error: 'Tool kind requires message to be a JSON object literal (e.g. \'{"topN":3}\').' };
        }
      } catch (err) {
        return { error: `Tool kind requires message to be valid JSON: ${(err as Error).message}` };
      }
    }
  }

  const schedule = await createSchedule(tenantId, {
    name,
    cronExpr,
    kind,
    target,
    message,
    repo: args.repo as string | undefined,
    includeMemoryContext: args.includeMemoryContext as boolean | undefined,
    enabled: args.enabled as boolean | undefined,
    nextRun: computeNextRun(cronExpr),
  });

  return schedule;
}

async function handleSchedulesUpdate(tenantId: string, args: Record<string, unknown>) {
  if (!args.scheduleId || typeof args.scheduleId !== 'string') return { error: 'scheduleId is required' };
  const scheduleId = args.scheduleId as string;
  const cronExpr = args.cronExpr as string | undefined;

  if (cronExpr !== undefined && !isValidCronExpr(cronExpr)) {
    return { error: `Invalid cron expression: "${cronExpr}".` };
  }

  const updated = await updateSchedule(tenantId, {
    scheduleId,
    name: args.name as string | undefined,
    cronExpr,
    message: args.message as string | undefined,
    repo: args.repo as string | undefined,
    includeMemoryContext: args.includeMemoryContext as boolean | undefined,
    enabled: args.enabled as boolean | undefined,
    nextRun: cronExpr !== undefined ? computeNextRun(cronExpr) : undefined,
  });

  if (!updated) return { error: `Schedule not found: ${scheduleId}` };
  return updated;
}

async function handleSchedulesRunNow(ctx: ToolContext, args: Record<string, unknown>) {
  const tenantId = ctx.tenantId;
  const scheduleId = args.scheduleId as string;

  const schedule = await getSchedule(tenantId, scheduleId);
  if (!schedule) return { error: `Schedule not found: ${scheduleId}` };

  const ranAt = new Date();
  let toolName: string;
  let dispatchArgs: Record<string, unknown>;
  if (schedule.kind === 'agent') {
    toolName = 'agents_invoke';
    dispatchArgs = { agent: schedule.target, message: schedule.message, repo: schedule.repo, includeMemoryContext: schedule.includeMemoryContext };
  } else if (schedule.kind === 'skill') {
    toolName = 'skills_invoke';
    dispatchArgs = { skill: schedule.target, message: schedule.message };
  } else {
    toolName = schedule.target;
    const rawMessage = typeof schedule.message === 'string' ? schedule.message.trim() : '';
    if (!rawMessage) {
      dispatchArgs = {};
    } else {
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawMessage);
      } catch (err) {
        const errMsg = `Tool args not valid JSON: ${(err as Error).message}`;
        const updated = await recordRunResult(tenantId, {
          scheduleId, status: 'error', error: errMsg, nextRun: schedule.nextRun ?? new Date(Date.now() + 60_000), ranAt,
        });
        return { dispatched: false, error: errMsg, schedule: updated };
      }
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        const errMsg = 'Tool args must be a JSON object literal (got array or primitive)';
        const updated = await recordRunResult(tenantId, {
          scheduleId, status: 'error', error: errMsg, nextRun: schedule.nextRun ?? new Date(Date.now() + 60_000), ranAt,
        });
        return { dispatched: false, error: errMsg, schedule: updated };
      }
      dispatchArgs = parsed as Record<string, unknown>;
    }
  }

  // Preserve existing nextRun — run_now is a manual nudge, not part of cadence.
  const nextRun = schedule.nextRun ?? new Date(Date.now() + 60_000);

  try {
    // Re-dispatch under this schedule's tenant context, never cross-tenant.
    const dispatch = await executeTool(toolName, dispatchArgs, ctx) as { content?: string; error?: string };

    if (dispatch && dispatch.error) {
      const updated = await recordRunResult(tenantId, {
        scheduleId, status: 'error', error: dispatch.error, nextRun, ranAt,
      });
      return { dispatched: false, error: dispatch.error, schedule: updated };
    }

    const summarySource = dispatch && typeof dispatch.content === 'string'
      ? dispatch.content
      : JSON.stringify(dispatch ?? {});
    const updated = await recordRunResult(tenantId, {
      scheduleId,
      status: 'success',
      summary: summarySource.slice(0, 200),
      nextRun,
      ranAt,
    });
    return { dispatched: true, content: dispatch?.content, result: dispatch, schedule: updated };
  } catch (err) {
    const errMsg = (err as Error).message;
    const updated = await recordRunResult(tenantId, {
      scheduleId, status: 'error', error: errMsg, nextRun, ranAt,
    });
    return { dispatched: false, error: errMsg, schedule: updated };
  }
}

async function handleSchedulesDelete(tenantId: string, args: Record<string, unknown>) {
  if (!args.scheduleId || typeof args.scheduleId !== 'string') return { error: 'scheduleId is required' };
  const scheduleId = args.scheduleId as string;
  const deleted = await deleteSchedule(tenantId, scheduleId);
  if (!deleted) return { error: `Schedule not found: ${scheduleId}` };
  return { deleted: true, scheduleId };
}

async function handleSchedulesSeed(args: Record<string, unknown>) {
  return seedDefaultSchedules({
    enabled: args.enabled as boolean | undefined,
  });
}

// ── RECURRING RUNNER TASK handlers ────────────────────────

async function handleRecurringTasksList(tenantId: string, args: Record<string, unknown>) {
  const recurring = await listRecurringTasks(tenantId, {
    enabled: args.enabled as boolean | undefined,
    repo: args.repo as string | undefined,
    limit: args.limit as number | undefined,
  });
  return { count: recurring.length, recurring };
}

async function handleRecurringTasksCreate(tenantId: string, args: Record<string, unknown>) {
  const name = args.name as string | undefined;
  const cronExpr = args.cronExpr as string | undefined;
  const repo = args.repo as string | undefined;
  const title = args.title as string | undefined;

  if (!name || typeof name !== 'string') return { error: 'name is required' };
  if (!cronExpr || typeof cronExpr !== 'string') return { error: 'cronExpr is required' };
  if (!repo || typeof repo !== 'string') return { error: 'repo is required' };
  if (!title || typeof title !== 'string') return { error: 'title is required' };

  if (!isValidCronExpr(cronExpr)) {
    return { error: `Invalid cron expression: "${cronExpr}". Use 5-field format (min hour day month dow), e.g. "0 3 * * *".` };
  }
  const overlapPolicy = args.overlapPolicy as RecurringOverlapPolicy | undefined;
  if (overlapPolicy !== undefined && overlapPolicy !== 'skip' && overlapPolicy !== 'stack') {
    return { error: "overlapPolicy must be 'skip' or 'stack'" };
  }

  return createRecurringTask(tenantId, {
    name,
    cronExpr,
    repo,
    title,
    description: args.description as string | undefined,
    priority: args.priority as TaskPriority | undefined,
    assignedAgent: args.assignedAgent as string | undefined,
    recommendedModel: args.recommendedModel as string | undefined,
    jobClass: args.jobClass as string | undefined,
    notes: args.notes as string | undefined,
    overlapPolicy,
    enabled: args.enabled as boolean | undefined,
    nextFireAt: computeNextRun(cronExpr),
  });
}

async function handleRecurringTasksUpdate(tenantId: string, args: Record<string, unknown>) {
  if (!args.recurringId || typeof args.recurringId !== 'string') return { error: 'recurringId is required' };
  const recurringId = args.recurringId as string;
  const cronExpr = args.cronExpr as string | undefined;

  if (cronExpr !== undefined && !isValidCronExpr(cronExpr)) {
    return { error: `Invalid cron expression: "${cronExpr}".` };
  }
  const overlapPolicy = args.overlapPolicy as RecurringOverlapPolicy | undefined;
  if (overlapPolicy !== undefined && overlapPolicy !== 'skip' && overlapPolicy !== 'stack') {
    return { error: "overlapPolicy must be 'skip' or 'stack'" };
  }

  const updated = await updateRecurringTask(tenantId, {
    recurringId,
    name: args.name as string | undefined,
    cronExpr,
    repo: args.repo as string | undefined,
    title: args.title as string | undefined,
    description: args.description as string | undefined,
    priority: args.priority as TaskPriority | undefined,
    assignedAgent: args.assignedAgent as string | undefined,
    recommendedModel: args.recommendedModel as string | undefined,
    jobClass: args.jobClass as string | undefined,
    notes: args.notes as string | undefined,
    overlapPolicy,
    enabled: args.enabled as boolean | undefined,
    nextFireAt: cronExpr !== undefined ? computeNextRun(cronExpr) : undefined,
  });

  if (!updated) return { error: `Recurring task not found: ${recurringId}` };
  return updated;
}

async function handleRecurringTasksRunNow(tenantId: string, args: Record<string, unknown>) {
  if (!args.recurringId || typeof args.recurringId !== 'string') return { error: 'recurringId is required' };
  const recurringId = args.recurringId as string;
  const rt = await getRecurringTask(tenantId, recurringId);
  if (!rt) return { error: `Recurring task not found: ${recurringId}` };

  const outcome = await fireRecurringTask(rt, { preserveNextFire: true });
  const after = await getRecurringTask(tenantId, recurringId);
  return {
    content: `Recurring "${rt.name}": ${outcome}${outcome === 'enqueued' && after?.lastTaskId ? ` (${after.lastTaskId})` : ''}`,
    outcome,
    recurring: after ?? rt,
  };
}

async function handleRecurringTasksDelete(tenantId: string, args: Record<string, unknown>) {
  if (!args.recurringId || typeof args.recurringId !== 'string') return { error: 'recurringId is required' };
  const recurringId = args.recurringId as string;
  const deleted = await deleteRecurringTask(tenantId, recurringId);
  if (!deleted) return { error: `Recurring task not found: ${recurringId}` };
  return { deleted: true, recurringId };
}

async function handleRecurringTasksSweep() {
  const result = await runRecurringTaskSweep();
  // Return .content so the schedule dispatcher's summary extraction (kind=tool)
  // surfaces a readable last-run line in the dashboard instead of raw JSON.
  return {
    content: `Recurring sweep: ${result.due} due, ${result.enqueued} enqueued, ${result.skipped} skipped, ${result.failed} failed`,
    ...result,
  };
}

// ── SWEEP handlers ────────────────────────────────────────

async function handleMorningSweep(args: Record<string, unknown>) {
  const result = await runMorningSweep({
    topN: args.topN as number | undefined,
    agent: args.agent as string | undefined,
    telegramChatId: args.telegramChatId as string | undefined,
    briefMaxTokens: args.briefMaxTokens as number | undefined,
  });
  // Return the report as the .content field so summary extraction works for kind=tool dispatches.
  return {
    content: result.report,
    topN: result.topN,
    agent: result.agent,
    ranAt: result.ranAt,
    reposConsidered: result.reposConsidered,
    briefs: result.briefs,
    delivery: result.delivery,
  };
}

async function handleEveningSweep(args: Record<string, unknown>) {
  const result = await runEveningSweep({
    telegramChatId: args.telegramChatId as string | undefined,
    previewTopN: args.previewTopN as number | undefined,
  });
  // Return the report as the .content field so summary extraction works for kind=tool dispatches.
  return {
    content: result.report,
    ranAt: result.ranAt,
    tasksCompletedToday: result.tasksCompletedToday,
    tasksOpenTotal: result.tasksOpenTotal,
    scheduleRunsToday: result.scheduleRunsToday,
    spendToday: result.spendToday,
    reposWorkedOn: result.reposWorkedOn,
    tomorrowPreview: result.tomorrowPreview,
    delivery: result.delivery,
  };
}

async function handleDataRetentionPurge() {
  return runRetentionPurge();
}

async function handleMrrSnapshotSweep() {
  return runMrrSnapshotSweep();
}

async function handleErasureSweep() {
  const result = await runErasureSweep();
  // Return .content so the schedule dispatcher's summary extraction (kind=tool)
  // surfaces a readable last-run line in the dashboard instead of raw JSON.
  return {
    content: `Erasure sweep: purged ${result.purged.length}, failed ${result.failed.length}`,
    purgedCount: result.purged.length,
    failedCount: result.failed.length,
    purged: result.purged,
    failed: result.failed,
  };
}

async function handleCancellationPurgeSweep() {
  const result = await runCancellationPurgeSweep();
  // Return .content so the schedule dispatcher's summary extraction (kind=tool)
  // surfaces a readable last-run line in the dashboard instead of raw JSON.
  return {
    content: `Cancellation purge sweep: purged ${result.purged.length}, failed ${result.failed.length}`,
    purgedCount: result.purged.length,
    failedCount: result.failed.length,
    purged: result.purged,
    failed: result.failed,
  };
}

async function handleTenantSuspend(ctx: ToolContext, args: Record<string, unknown>) {
  const tenantId = typeof args.targetTenantId === 'string' ? args.targetTenantId : '';
  if (!tenantId) throw new Error('tenant_suspend: targetTenantId is required');
  const reason = typeof args.reason === 'string' ? args.reason : undefined;
  const status = await suspendTenant({ tenantId, reason, actorUserId: ctx.userId, actorRole: ctx.role ?? 'operator' });
  return { content: `Tenant '${tenantId}' suspended`, tenantId, status };
}

async function handleTenantReactivate(ctx: ToolContext, args: Record<string, unknown>) {
  const tenantId = typeof args.targetTenantId === 'string' ? args.targetTenantId : '';
  if (!tenantId) throw new Error('tenant_reactivate: targetTenantId is required');
  const status = await reactivateTenant({ tenantId, actorUserId: ctx.userId, actorRole: ctx.role ?? 'operator' });
  return { content: `Tenant '${tenantId}' reactivated`, tenantId, status };
}

async function handleTaskLeaseReap() {
  const result = await reapStaleLeases();
  // Return .content so the schedule dispatcher's summary extraction (kind=tool)
  // surfaces a readable last-run line in the dashboard instead of raw JSON.
  return {
    content: `Task-lease reap: requeued ${result.requeued.length}, dead-lettered ${result.deadLettered.length}`,
    requeuedCount: result.requeued.length,
    deadLetteredCount: result.deadLettered.length,
    requeued: result.requeued,
    deadLettered: result.deadLettered,
  };
}

// ── BUDGET handlers (read-only) ───────────────────────────

async function handleEntitlementsStatus(tenantId: string, ctx: ToolContext) {
  return loadEntitlementSnapshot(tenantId, { plan: ctx.plan, local: ctx.local });
}

async function handleBudgetsStatus(tenantId: string) {
  return getBudgetStatus(tenantId);
}

async function handleBudgetsBreakdown(tenantId: string, args: Record<string, unknown>) {
  const fromRaw = args.from as string | undefined;
  const toRaw = args.to as string | undefined;

  let from: Date | undefined;
  let to: Date | undefined;
  if (fromRaw) {
    const d = new Date(fromRaw);
    if (Number.isNaN(d.getTime())) return { error: `Invalid 'from' timestamp: ${fromRaw}` };
    from = d;
  }
  if (toRaw) {
    const d = new Date(toRaw);
    if (Number.isNaN(d.getTime())) return { error: `Invalid 'to' timestamp: ${toRaw}` };
    to = d;
  }

  return getBudgetBreakdown(tenantId, { from, to });
}

async function handleBudgetsSuggestions(tenantId: string, args: Record<string, unknown>) {
  const lookbackRaw = args.lookbackDays;
  let lookbackDays: number | undefined;
  if (typeof lookbackRaw === 'number' && Number.isFinite(lookbackRaw) && lookbackRaw > 0) {
    lookbackDays = lookbackRaw;
  }
  return getBudgetCapSuggestions(tenantId, { lookbackDays });
}

async function handleUsageSummary(tenantId: string, args: Record<string, unknown>) {
  const fromRaw = args.from as string | undefined;
  const toRaw = args.to as string | undefined;
  const groupByRaw = args.groupBy as string | undefined;

  let from: Date | undefined;
  let to: Date | undefined;
  if (fromRaw) {
    const d = new Date(fromRaw);
    if (Number.isNaN(d.getTime())) return { error: `Invalid 'from' timestamp: ${fromRaw}` };
    from = d;
  }
  if (toRaw) {
    const d = new Date(toRaw);
    if (Number.isNaN(d.getTime())) return { error: `Invalid 'to' timestamp: ${toRaw}` };
    to = d;
  }

  let groupBy: 'type' | 'day' | 'repo' | undefined;
  if (groupByRaw !== undefined) {
    if (groupByRaw !== 'type' && groupByRaw !== 'day' && groupByRaw !== 'repo') {
      return { error: `Invalid 'groupBy': ${groupByRaw} (must be type|day|repo)` };
    }
    groupBy = groupByRaw;
  }

  return summarizeUsage(tenantId, { from, to, groupBy });
}

// ── HEALTH handlers ──────────────────────────────────────

async function handleHealthStatus(tenantId: string) {
  const config = getConfig();

  // Gateway uptime
  const uptimeSeconds = Math.floor(process.uptime());

  // MongoDB connection
  const mongoConnected = isConnected();

  // Vector corpus size
  let vectorCount = 0;
  try {
    vectorCount = await getVectorCount(tenantId);
  } catch { /* noop — DB may be down */ }

  // Active schedules
  let activeSchedules = 0;
  try {
    const schedules = await listSchedules(tenantId, { enabled: true });
    activeSchedules = schedules.length;
  } catch { /* noop */ }

  // LLM provider status
  const llmConfigured = isLlmConfigured();

  // Channel statuses
  const telegramEnabled = config.channels?.telegram?.enabled ?? false;
  const discordEnabled = config.channels?.discord?.enabled ?? false;

  // Managed repos
  let managedRepoCount = 0;
  try {
    managedRepoCount = listRepoPaths().length;
  } catch { /* noop */ }

  // Memory usage
  const mem = process.memoryUsage();

  // Fleet-wide maintenance kill switch (fleet-maintenance-store.js) — surfaced
  // here so the dashboard can render a maintenance banner without a separate poll.
  let fleetMaintenance: Awaited<ReturnType<typeof getFleetMaintenanceStatus>> = { active: false };
  try {
    fleetMaintenance = await getFleetMaintenanceStatus(tenantId);
  } catch { /* noop — DB may be down */ }

  return {
    gateway: {
      uptimeSeconds,
      uptimeFormatted: `${Math.floor(uptimeSeconds / 3600)}h ${Math.floor((uptimeSeconds % 3600) / 60)}m ${uptimeSeconds % 60}s`,
      nodeVersion: process.version,
      toolCount: TOOL_DEFINITIONS.length,
    },
    mongodb: {
      connected: mongoConnected,
      // Read-side failover (MYAI_DB_FAILOVER=local) — when active the gateway
      // serves READS from the local mirror, writes rejected. Dashboard banner.
      failover: getDbFailoverState(),
    },
    vectors: {
      totalCount: vectorCount,
    },
    schedules: {
      activeCount: activeSchedules,
    },
    llm: {
      configured: llmConfigured,
      providers: getAllProviderHealth(),
    },
    channels: {
      telegram: telegramEnabled,
      discord: discordEnabled,
    },
    repos: {
      managedCount: managedRepoCount,
    },
    fleet: {
      maintenance: fleetMaintenance,
    },
    memory: {
      heapUsedMB: Math.round(mem.heapUsed / 1024 / 1024 * 100) / 100,
      rssMB: Math.round(mem.rss / 1024 / 1024 * 100) / 100,
      externalMB: Math.round(mem.external / 1024 / 1024 * 100) / 100,
    },
  };
}

function handleProviderHealth(args: Record<string, unknown>) {
  const provider = args.provider as string | undefined;
  if (provider) {
    return getProviderHealth(provider);
  }
  // retryBudget/recentDroppedHops (plan §4a remainder) and the live routing-
  // decision feed (plan L5 capacity view) are chain-wide, not per-provider,
  // so only surfaced on the "all providers" response.
  return {
    providers: getAllProviderHealth(),
    retryBudget: { maxHops: getConfig().llm.maxFailoverHops ?? null },
    recentDroppedHops: getRecentDroppedHops(),
    recentRoutingDecisions: getRecentRoutingDecisions(),
  };
}

function handleProviderReset(args: Record<string, unknown>) {
  const provider = args.provider as string;
  if (!provider) throw new Error('provider is required');
  resetProvider(provider);
  return { reset: true, provider, health: getProviderHealth(provider) };
}

function handleProviderMaintenanceEnter(args: Record<string, unknown>) {
  const provider = args.provider as string;
  if (!provider) throw new Error('provider is required');
  assertKnownProvider(provider);
  const reason = args.reason as string | undefined;
  const operator = args.operator as string | undefined;
  return enterMaintenance(provider, { reason, operator });
}

function handleProviderMaintenanceExit(args: Record<string, unknown>) {
  const provider = args.provider as string;
  if (!provider) throw new Error('provider is required');
  assertKnownProvider(provider);
  return exitMaintenance(provider);
}

function handleFleetMaintenanceEnter(tenantId: string, args: Record<string, unknown>) {
  const reason = args.reason as string | undefined;
  const operator = args.operator as string | undefined;
  const resumeInMinutes = args.resumeInMinutes !== undefined ? Number(args.resumeInMinutes) : undefined;
  let resumeAt: Date | undefined;
  if (typeof args.resumeAt === 'string' && args.resumeAt) {
    resumeAt = new Date(args.resumeAt);
    if (Number.isNaN(resumeAt.getTime())) throw new Error(`Invalid 'resumeAt': ${args.resumeAt}`);
  } else if (resumeInMinutes !== undefined) {
    if (!Number.isFinite(resumeInMinutes) || resumeInMinutes <= 0) throw new Error(`Invalid 'resumeInMinutes': ${args.resumeInMinutes}`);
    resumeAt = new Date(Date.now() + resumeInMinutes * 60_000);
  }
  return enterFleetMaintenance(tenantId, { reason, operator, resumeAt });
}

function handleFleetMaintenanceExit(tenantId: string) {
  return exitFleetMaintenance(tenantId);
}

// ── ROUTING / DISPATCH handlers ──────────────────────────

function handleRoutingInfo(args: Record<string, unknown>) {
  // Coerce/validate at the MCP boundary — router.route() validates the tier
  // and ignores invalid ones, but normalize complexity here so NaN never leaks.
  const complexityRaw = args.complexity !== undefined ? Number(args.complexity) : undefined;
  const complexity = complexityRaw !== undefined && !Number.isNaN(complexityRaw) ? complexityRaw : undefined;
  const decision = routeLlm({
    tier: typeof args.tier === 'string' ? (args.tier as any) : undefined,
    workType: typeof args.workType === 'string' ? (args.workType as any) : undefined,
    agent: args.agent as string | undefined,
    channelType: args.channelType as string | undefined,
    tool: args.tool as string | undefined,
    complexity,
    complexityLevel: typeof args.complexityLevel === 'string' ? (args.complexityLevel as any) : undefined,
    mode: typeof args.mode === 'string' ? (args.mode as any) : undefined,
  });
  return decision;
}

function handleRoutingConfig() {
  return getRoutingConfig();
}

async function handleDispatchCycle(args: Record<string, unknown>) {
  // Single source of truth: delegate to the scheduler's dispatch worker so that
  // manual MCP invocation and scheduled runs share identical agent-selection,
  // per-task budget re-check, status-transition, cost-tracking, and result-shape
  // behavior. (Previously this handler had a divergent re-implementation —
  // PR #173 Copilot finding #3 / DISPATCH-DEDUP.)
  //
  // Parse maxTasks once: default only when non-finite (NaN) so an explicit 0
  // clamps to the floor of 1 rather than silently falling back to 3.
  const maxRaw = Number(args.maxTasks);
  const maxTasksPerCycle = Number.isFinite(maxRaw)
    ? Math.min(Math.max(1, Math.floor(maxRaw)), 10)
    : 3;

  // Accept numeric strings for the spend cap (CLI/env callers often pass "5"),
  // not just JSON numbers — otherwise the cap silently fails to apply. Treat
  // empty/null/undefined as "no cap".
  const capProvided =
    args.dailySpendCapUsd !== undefined &&
    args.dailySpendCapUsd !== null &&
    args.dailySpendCapUsd !== '';
  const capRaw = Number(args.dailySpendCapUsd);
  const dailySpendCapUsd = capProvided && Number.isFinite(capRaw) ? capRaw : undefined;

  return runDispatchCycle({
    maxTasksPerCycle,
    dailySpendCapUsd,
    telegramChatId: typeof args.telegramChatId === 'string' ? args.telegramChatId : undefined,
  });
}

async function handleInlineExecute(tenantId: string, ctx: ToolContext, args: Record<string, unknown>) {
  // In-gateway inline execution lane (ADR-018). Runs short deterministic tasks
  // in-process via a whitelisted tool — no CLI-runner fire, no LLM spend. A
  // no-op unless INLINE_EXEC_ENABLED is set, and quota-bounded regardless.
  const maxRaw = Number(args.maxTasks);
  const maxTasks = Number.isFinite(maxRaw) ? Math.min(Math.max(1, Math.floor(maxRaw)), 50) : 10;
  const repo = typeof args.repo === 'string' && args.repo.trim() ? args.repo.trim() : undefined;

  // Delegate tool invocation back through executeTool so the inline lane shares
  // the identical dispatch / perf-metering / tenant chokepoint as every other
  // call. `ctx` is threaded so scoped stores see the same tenant.
  const result = await runInlineCycle(
    tenantId,
    (name, toolArgs) => executeTool(name, toolArgs, ctx),
    { maxTasks, repo },
  );

  return {
    ...result,
    operations: Object.keys(INLINE_OPERATIONS),
    quotaWindow: inlineQuotaUsage(),
  };
}

// ── FLEET / PATTERNS / STANDING AGENTS handlers ───────────

async function handleFleetOverview(tenantId: string) {
  const result: Record<string, unknown> = {};

  // Repos (ADR-021 unified roster: managed_repos.txt seed ∪ DB `repos` table)
  try {
    const repos = await listReposUnified(tenantId);
    result.repos = {
      total: repos.length,
      withAiFolder: repos.filter(r => r.hasAiFolder).length,
      gitRepos: repos.filter(r => r.isGitRepo).length,
    };
  } catch {
    result.repos = { error: 'unavailable' };
  }

  // Task queue totals by status
  try {
    result.tasks = await countTasks(tenantId, {});
  } catch {
    result.tasks = { error: 'unavailable' };
  }

  // Active schedules
  try {
    const schedules = await listSchedules(tenantId, { enabled: true });
    result.schedules = { activeCount: schedules.length };
  } catch {
    result.schedules = { error: 'unavailable' };
  }

  // Today's LLM spend
  try {
    const budget = await getBudgetStatus(tenantId);
    result.spend = { todayUsd: budget.today, monthUsd: budget.mtd };
  } catch {
    result.spend = { error: 'unavailable' };
  }

  // Top 3 repos needing attention
  try {
    const ranked = await prioritizeRepos(tenantId);
    result.topRepos = ranked.slice(0, 3);
  } catch {
    result.topRepos = { error: 'unavailable' };
  }

  return result;
}

async function handlePatternAnalyze(args: Record<string, unknown>) {
  const config = getConfig();
  const patternsDir = resolve(config.aiRoot, 'memory', 'patterns');
  const indexPath = resolve(patternsDir, 'index.json');

  if (!existsSync(indexPath)) {
    return { count: 0, patterns: [], note: 'No pattern index found at memory/patterns/index.json' };
  }

  let index: string[];
  try {
    const parsed = JSON.parse(readFileSync(indexPath, 'utf-8'));
    if (!Array.isArray(parsed)) {
      return { error: 'Pattern index is not an array — expected memory/patterns/index.json to be a JSON array of pattern names.' };
    }
    index = parsed as string[];
  } catch (err) {
    return { error: `Failed to parse pattern index: ${(err as Error).message}` };
  }

  const categoryFilter = args.category as string | undefined;
  const tagFilter = args.tag as string | undefined;
  // Clamp to safe ranges — confidence is a [0,1] probability; limit a positive count.
  const rawConfidence = typeof args.minConfidence === 'number' ? args.minConfidence : 0;
  const minConfidence = Math.min(1, Math.max(0, rawConfidence));
  const rawLimit = typeof args.limit === 'number' ? args.limit : 20;
  const limit = Math.max(1, Math.min(1000, Math.floor(rawLimit)));

  const now = Date.now();
  const MS_PER_DAY = 86_400_000;

  type PatternEntry = {
    name: string;
    confidence: number;
    usageCount: number;
    category?: string;
    tags?: string[];
    lastUsed?: string;
    staleness: number;
    effectiveness: number;
  };

  const patterns: PatternEntry[] = [];

  for (const entry of index) {
    const filePath = resolve(patternsDir, entry.endsWith('.json') ? entry : `${entry}.json`);
    if (!existsSync(filePath)) continue;

    let data: Record<string, unknown>;
    try {
      data = JSON.parse(readFileSync(filePath, 'utf-8')) as Record<string, unknown>;
    } catch {
      continue;
    }

    const confidence = typeof data.confidence === 'number' ? data.confidence : 0;
    const usageCount = typeof data.usageCount === 'number' ? data.usageCount : 0;
    const category = data.category as string | undefined;
    const tags = Array.isArray(data.tags) ? (data.tags as string[]) : [];
    const lastUsed = data.lastUsed as string | undefined;

    if (confidence < minConfidence) continue;
    if (categoryFilter && category !== categoryFilter) continue;
    if (tagFilter && !tags.includes(tagFilter)) continue;

    const lastUsedMs = lastUsed ? new Date(lastUsed).getTime() : 0;
    const staleness = lastUsedMs > 0 ? Math.floor((now - lastUsedMs) / MS_PER_DAY) : -1;
    const effectiveness = confidence * usageCount;

    patterns.push({
      name: (data.name as string) || entry,
      confidence,
      usageCount,
      category,
      tags,
      lastUsed,
      staleness,
      effectiveness,
    });
  }

  patterns.sort((a, b) => b.effectiveness - a.effectiveness);
  const sliced = patterns.slice(0, limit);

  return { count: sliced.length, totalMatched: patterns.length, patterns: sliced };
}

async function handleStandingAgentsStatus(tenantId: string) {
  // Load all agents, filter to standing-* names
  const allAgents = loadAgents();
  const standingAgentNames = Array.from(allAgents.keys()).filter(n => n.startsWith('standing-'));

  // Load all schedules
  let allSchedules: Awaited<ReturnType<typeof listSchedules>> = [];
  try {
    allSchedules = await listSchedules(tenantId, {});
  } catch {
    /* DB unavailable — continue with empty */
  }

  // Filter schedules targeting standing agents
  const standingSchedules = allSchedules.filter(
    s => s.target.startsWith('standing-') || (s.kind === 'agent' && standingAgentNames.includes(s.target)),
  );

  // Build a map from agent name → schedule
  const scheduleByAgent = new Map<string, (typeof standingSchedules)[0]>();
  for (const s of standingSchedules) {
    if (!scheduleByAgent.has(s.target)) {
      scheduleByAgent.set(s.target, s);
    }
  }

  // Also collect any scheduled targets not yet in standingAgentNames (configured in schedules but missing from agents/)
  for (const s of standingSchedules) {
    if (!standingAgentNames.includes(s.target)) {
      standingAgentNames.push(s.target);
    }
  }

  const results = standingAgentNames.map(agentName => {
    const agent = allAgents.get(agentName);
    const schedule = scheduleByAgent.get(agentName);

    return {
      agent: agentName,
      loaded: !!agent,
      category: agent?.category ?? null,
      scheduled: !!schedule,
      scheduleId: schedule?.scheduleId ?? null,
      cronExpr: schedule?.cronExpr ?? null,
      enabled: schedule?.enabled ?? null,
      lastRun: schedule?.lastRun ?? null,
      lastStatus: schedule?.lastStatus ?? null,
      nextRun: schedule?.nextRun ?? null,
    };
  });

  const scheduled = results.filter(r => r.scheduled).length;
  const unscheduled = results.filter(r => !r.scheduled).length;

  return {
    total: results.length,
    scheduled,
    unscheduled,
    standingAgents: results,
  };
}

// ── NOTIFICATION handlers ────────────────────────────────

async function handleNotificationsSend(tenantId: string, args: Record<string, unknown>) {
  const message = args.message as string;
  if (!message) return { error: 'message is required' };

  return sendNotification(tenantId, {
    message,
    channels: args.channels as string[] | undefined,
    chatId: args.chatId as string | undefined,
    level: args.level as 'info' | 'warning' | 'error' | 'critical' | undefined,
    title: args.title as string | undefined,
    source: args.source as string | undefined,
  });
}

/** operator_notify — a "needs you" push (notifications/operator.ts). */
function handleOperatorNotify(tenantId: string, args: Record<string, unknown>) {
  if (!isOperatorKind(args.kind)) throw new Error(`kind must be one of ${OPERATOR_KINDS.join(', ')}`);
  if (typeof args.title !== 'string' || !args.title.trim()) throw new Error('title is required');
  notifyOperator(tenantId, { kind: args.kind, title: args.title, message: typeof args.message === 'string' ? args.message : undefined, url: typeof args.url === 'string' ? args.url : undefined });
  return { ok: true, kind: args.kind };
}

async function handleNotificationsHistory(tenantId: string, args: Record<string, unknown>) {
  const limit = (args.limit as number) || 20;
  const history = await getNotificationHistory(tenantId, limit);
  return { count: history.length, notifications: history };
}

async function handleNotificationsTest(tenantId: string, args: Record<string, unknown>) {
  const channel = (args.channel as string) || 'telegram';
  return sendNotification(tenantId, {
    message: 'Test notification from myAI gateway',
    channels: [channel],
    level: 'info',
    title: 'Connectivity Test',
    source: 'notifications_test',
  });
}

// ── HEALTH ALERTS handlers ──────────────────────────────

function handleHealthAlertsStatus() {
  const latest = getLatestHealthCheckResult();
  const status = getHealthAlertStatus();
  return { latest, alerting: status };
}

async function handleHealthAlertsRun() {
  const result = await runHealthCheck();
  return result;
}

// ── BRAIN handlers (BRAIN B2) ───────────────────────────
//
// The brain is a per-operator git store on the gateway host, not a Mongo
// collection — so ADR-010 scoping here is DIRECTORY isolation, not row
// filtering: the default (local single-operator) tenant uses the machine
// brain (pointer resolution, shared with `myai brain`), while any other
// tenant is confined to <myai home>/brains/<tenantId> and can never reach
// the operator's brain. `tenantId` is the server-derived ctx value —
// executeTool has already stripped any caller-supplied tenant.
// (brainEnvFor lives in core/distill.ts — shared with context_boot.)

/** Env for write ops: auto-inits the store on first use (idempotent). Tenant
 * stores never write the machine-wide brain.path pointer. */
function brainEnvEnsured(tenantId: string): NodeJS.ProcessEnv {
  const env = brainEnvFor(tenantId);
  const dir = resolveBrainDir(env);
  if (!isBrainRepo(dir)) {
    brainInit({ dir, pointer: tenantId === SYSTEM_CONTEXT.tenantId }, env);
    log.info({ dir, tenantId }, 'Brain store auto-initialized');
  }
  return env;
}

function handleBrainStatus(tenantId: string) {
  return brainStatus(brainEnvFor(tenantId));
}

function handleBrainHealth(tenantId: string, args: Record<string, unknown>) {
  const record = typeof args.record === 'boolean' ? args.record : undefined;
  return computeBrainHealth(brainEnvFor(tenantId), record === undefined ? {} : { record });
}

function handleBrainManifest(tenantId: string) {
  return brainManifest(brainEnvFor(tenantId));
}

function handleBrainRecallAnalytics(tenantId: string, args: Record<string, unknown>) {
  return computeRecallAnalytics({
    repo: args.repo as string | undefined,
    topLimit: args.topLimit as number | undefined,
    deadLimit: args.deadLimit as number | undefined,
    minDeadAgeDays: args.minDeadAgeDays as number | undefined,
  }, brainEnvFor(tenantId));
}

async function handleBrainLookup(tenantId: string, args: Record<string, unknown>) {
  return brainLookup(
    {
      repo: args.repo as string,
      query: args.query as string | undefined,
      topic: args.topic as string | undefined,
    },
    brainEnvFor(tenantId),
  );
}

function handleBrainExplore(tenantId: string, args: Record<string, unknown>) {
  const sections = Array.isArray(args.sections)
    ? (args.sections.filter((s): s is BrainSection => s === 'atoms' || s === 'stashes' || s === 'provenance'))
    : undefined;
  return brainExplore({ atomLimit: args.atomLimit as number | undefined, sections }, brainEnvFor(tenantId));
}

function handleBrainCommit(tenantId: string, args: Record<string, unknown>) {
  // Name what's missing instead of failing deep in writeAtom (G2 F9: a bare
  // call errored "Cannot read properties of undefined (reading 'toLowerCase')").
  const missing = (['kind', 'slug', 'content'] as const).filter((k) => typeof args[k] !== 'string' || !(args[k] as string).trim());
  if (missing.length) throw new Error(`brain_commit needs ${missing.join(', ')} (kind: session | handoff | memory)`);
  if (!['session', 'handoff', 'memory'].includes(args.kind as string)) throw new Error(`brain_commit kind must be session, handoff or memory (got "${String(args.kind)}")`);
  const hasProvenance = args.code_repo || args.code_branch || args.code_sha || args.code_commits;
  const result = writeAtom({
    kind: args.kind as AtomKind,
    repo: args.repo as string | undefined,
    slug: args.slug as string,
    content: args.content as string,
    topic: args.topic as string | undefined,
    supersedes: args.supersedes as string | undefined,
    pin: args.pin as boolean | undefined,
    code: hasProvenance ? {
      repo: args.code_repo as string | undefined,
      branch: args.code_branch as string | undefined,
      sha: args.code_sha as string | undefined,
      commits: args.code_commits as string[] | undefined,
    } : undefined,
  }, brainEnvEnsured(tenantId));
  // Session-atom quality lint (non-blocking): the atom is already committed —
  // this only surfaces a nudge to enrich, never a rejection.
  if (result.lint?.warnings.length) {
    log.warn({ path: result.path, warnings: result.lint.warnings }, 'brain_commit: session atom quality lint flagged this write');
  }
  // No git transport in this process by design (the gateway): say so up front
  // — the host's brain push replicates it — instead of letting a later
  // brain_status read the gap as "offline / UNPUSHED".
  const env = brainEnvFor(tenantId);
  const delegated = result.created && brainTransport(brainRemoteUrl(resolveBrainDir(env)), env) === 'delegated';
  return { ...result, deduped: !result.created, ...(delegated ? { push: 'delegated', pushNote: delegatedNote(1) } : {}) };
}

function handleBrainObserve(tenantId: string, args: Record<string, unknown>) {
  return observeAppend({
    repo: args.repo as string,
    session: args.session as string | undefined,
    tool: args.tool as string,
    target: args.target as string | undefined,
    exit: args.exit as 'ok' | 'error' | 'unknown' | undefined,
    files: args.files as string[] | undefined,
  }, brainEnvEnsured(tenantId));
}

function handleBrainStash(tenantId: string, args: Record<string, unknown>) {
  return brainStash({
    slug: args.slug as string,
    content: args.content as string,
    repo: args.repo as string | undefined,
  }, brainEnvEnsured(tenantId));
}

function handleBrainPop(tenantId: string, args: Record<string, unknown>) {
  return brainPop(args.slug as string | undefined, brainEnvFor(tenantId));
}

function handleBrainPin(tenantId: string, args: Record<string, unknown>) {
  return pinAtom(args.ref as string, brainEnvFor(tenantId));
}

function handleBrainUnpin(tenantId: string, args: Record<string, unknown>) {
  return unpinAtom(args.ref as string, brainEnvFor(tenantId));
}

function handleBrainBranch(tenantId: string, args: Record<string, unknown>) {
  const env = brainEnvEnsured(tenantId);
  const slug = args.slug as string;
  const branch = args.kind === 'session' ? sessionStart(slug, env) : ideaBranch(slug, env);
  return { branch, kind: args.kind === 'session' ? 'session' : 'idea' };
}

function handleBrainCheckout(tenantId: string, args: Record<string, unknown>) {
  return { branch: brainCheckout(args.ref as string, brainEnvFor(tenantId)) };
}

async function handleBrainMerge(tenantId: string, args: Record<string, unknown>) {
  const env = brainEnvFor(tenantId);
  const merged = sessionMerge(args.branch as string | undefined, env);
  // Compile-at-write (BRAIN B3): the merge is the write, so regenerate the
  // compiled artifacts on main right here — extractive, zero LLM tokens.
  // (W2.3: distillAfterMergeWithDedup falls straight through to the plain
  // distillAfterMerge when BRAIN_DISTILL_DEDUP is unset — zero extra cost.)
  const distilled = await distillAfterMergeWithDedup(env);
  // Publish-and-reconcile: instead of a bare push (which another machine's
  // concurrent merge would reject, leaving the two mains diverged forever),
  // reconcileMain fetches origin and — if a second device already pushed —
  // does a deterministic 3-way merge, resolving compiled-artifact conflicts by
  // re-distilling from the union atom set (task-da19637c). Bounded + non-fatal;
  // offline stays first-class (BRAIN_OFFLINE.md).
  const sync = reconcileMain(env);
  // BRAIN-2: stamp the delta anchor for every repo this merge touched to the
  // sha main is actually AT now (post-reconcile, so a concurrent-device heal
  // is reflected too) — the next `brain_delta({ repo })` for that repo can
  // resolve `since` server-side with zero file reads instead of a client
  // grepping its own last handoff for the `Brain:` SHA.
  const anchorSha = brainMainSha(env);
  if (anchorSha) {
    for (const d of distilled) writeLastAnchor(d.namespace, anchorSha, env);
  }
  // Mirror each touched namespace's headline atom into the gateway handoff store
  // (`handoff_read`). The brain atom is the PRIMARY continuity record and `wrap
  // up` never called `handoff_write`, so that store had gone dark on 2026-07-26
  // while every reader (dashboard handoff card, context_boot's Mongo fallback,
  // `handoff_read`) kept serving a July entry as "latest". Best-effort: a DB-less
  // gateway returns null, and a store error must never fail the merge.
  for (const d of distilled) {
    try {
      const h = headlineFor(d.namespace, env);
      if (!h) continue;
      const firstLine = h.body.split('\n').find((l) => l.trim()) ?? '';
      void writeHandoff(tenantId, {
        repo: d.namespace,
        content: h.body,
        summary: firstLine.replace(/\s+/g, ' ').trim().slice(0, 240),
        author: 'brain_merge',
        branch: merged,
        machine: hostname(),
        metadata: { atom: h.file, brainSha: anchorSha },
      }).catch((err) => log.warn({ err, namespace: d.namespace }, 'brain_merge: handoff-store mirror failed — continuing'));
    } catch (err) {
      log.warn({ err, namespace: d.namespace }, 'brain_merge: handoff-store mirror skipped — continuing');
    }
  }
  // Activation funnel: the wrap-up merge is the continuity "aha" — a session was
  // folded into the brain, closing the loop the product sells. First one stamps
  // the terminal activation milestone. Idempotent, fire-and-forget.
  void recordActivation(tenantId, 'wrapup_merge', { repo: args.repo as string | undefined });
  // RAG catch-up (task-48b73bd1): embed the session atoms this merge just
  // brought into main for every namespace it touched, so recall_session /
  // memory_search can surface this session immediately — instead of waiting
  // for its STATE.md block to rotate into state/archive/ and the next
  // memory_reindex. Best-effort and fire-and-forget: a RAG hiccup must never
  // fail the merge itself (the atoms are already safely committed to brain
  // main either way).
  try {
    const brainDir = resolveBrainDir(env);
    void Promise.all(distilled.map(d => indexBrainNamespace(tenantId, brainDir, d.namespace)))
      .catch(err => log.warn({ err, namespaces: distilled.map(d => d.namespace) }, 'brain_merge: RAG reindex of touched namespaces failed — continuing'));
  } catch (err) {
    log.warn({ err }, 'brain_merge: RAG reindex kickoff failed — continuing');
  }
  return {
    merged,
    into: 'main',
    distilled,
    pushed: sync.pushed ?? false,
    ...(sync.reason ? { pushSkipped: sync.reason } : {}),
    ...(sync.reason === 'delegated' ? { pushNote: delegatedNote(0) } : {}),
    // Surface a concurrent-device heal so the operator sees it happened.
    ...(sync.strategy === 'merge' || sync.strategy === 'ff'
      ? { reconciled: { strategy: sync.strategy, resolvedArtifacts: sync.resolvedArtifacts ?? [], distilled: sync.distilled ?? [] } }
      : {}),
  };
}

function handleBrainLog(tenantId: string, args: Record<string, unknown>) {
  const entries = brainLog({
    ref: args.ref as string | undefined,
    path: args.path as string | undefined,
    limit: args.limit as number | undefined,
  }, brainEnvFor(tenantId));
  return { count: entries.length, entries };
}

function handleBrainDiff(tenantId: string, args: Record<string, unknown>) {
  return brainDiff({
    from: args.from as string | undefined,
    to: args.to as string | undefined,
    path: args.path as string | undefined,
    patch: args.patch as boolean | undefined,
  }, brainEnvFor(tenantId));
}

function handleBrainBlame(tenantId: string, args: Record<string, unknown>) {
  return brainBlame({
    codeSha: args.code_sha as string | undefined,
    ref: args.ref as string | undefined,
    limit: args.limit as number | undefined,
  }, brainEnvFor(tenantId));
}

function handleBrainRevert(tenantId: string, args: Record<string, unknown>) {
  return brainRevert(args.sha as string, brainEnvFor(tenantId));
}

async function handleBrainSearch(tenantId: string, args: Record<string, unknown>) {
  const query = args.query as string;
  if (!query || !query.trim()) return { error: 'query is required' };

  let since: Date | undefined;
  const sinceRaw = args.since as string | undefined;
  if (sinceRaw) {
    const d = new Date(sinceRaw);
    if (Number.isNaN(d.getTime())) return { error: `Invalid 'since' date: ${sinceRaw}` };
    since = d;
  }

  const result = await federatedBrainSearch(tenantId, {
    query,
    repo: args.repo as string | undefined,
    k: args.k as number | undefined,
    since,
    atomLimit: args.atomLimit as number | undefined,
  }, brainEnvFor(tenantId));

  // W3.3 live recall telemetry (B-7 logging half) — see recall-telemetry.ts.
  if (result.hits.length > 0) {
    const refFor = (h: { kind: string; repo: string; path?: string; sessionId?: string; written: string }) =>
      `${h.kind}:${h.repo}:${h.path ?? h.sessionId ?? h.written}`;
    recordRecallEvent({
      tool: 'brain_search',
      repo: args.repo as string | undefined,
      query,
      candidates: result.hits.map(refFor),
      chosen: result.hits.slice(0, 1).map(refFor),
    }, brainEnvFor(tenantId));
  }
  return result;
}

// ── entity/temporal layer handlers (BRAIN B10) ────────────────────────────
// Read-only, deterministic, no LLM: both build the augmenting entity index by
// scanning the brain atoms (the same read path as brain_explore) and query it.

function handleBrainEntity(tenantId: string, args: Record<string, unknown>) {
  return brainEntity({
    query: args.query as string | undefined,
    kind: args.kind as EntityKind | undefined,
    repo: args.repo as string | undefined,
    limit: args.limit as number | undefined,
    touchLimit: args.touchLimit as number | undefined,
    atomLimit: args.atomLimit as number | undefined,
  }, brainEnvFor(tenantId));
}

function handleBrainTimeline(tenantId: string, args: Record<string, unknown>) {
  return brainTimeline({
    entity: args.entity as string | undefined,
    kind: args.kind as EntityKind | undefined,
    repo: args.repo as string | undefined,
    since: args.since as string | undefined,
    limit: args.limit as number | undefined,
    atomLimit: args.atomLimit as number | undefined,
  }, brainEnvFor(tenantId));
}

function handleBrainCommunities(tenantId: string, args: Record<string, unknown>) {
  return brainCommunities({
    query: args.query as string | undefined,
    repo: args.repo as string | undefined,
    minSize: args.minSize as number | undefined,
    limit: args.limit as number | undefined,
    atomLimit: args.atomLimit as number | undefined,
  }, brainEnvFor(tenantId));
}

// ── per-namespace sharing handlers ────────────────────────────────────────
// Owner-side (share/unshare/grants) act on THIS tenant's own brain, gated by
// the caller's own RBAC role. Grantee-side (read/write) act on ANOTHER
// tenant's brain (`ownerTenantId` from args — sharing requires naming who
// shared with you); the grantee identity is always the server-derived
// `ctx.tenantId`, never a caller-supplied value, so a tenant can only ever
// exercise a grant issued to ITSELF.

function handleBrainNamespaceShare(tenantId: string, args: Record<string, unknown>, ctx: ToolContext) {
  return grantNamespaceAccess(
    args.namespace as string,
    args.granteeTenantId as string,
    args.level as NamespaceGrantLevel,
    ctx.role,
    { grantedBy: ctx.userId },
    brainEnvFor(tenantId),
  );
}

function handleBrainNamespaceUnshare(tenantId: string, args: Record<string, unknown>, ctx: ToolContext) {
  revokeNamespaceAccess(args.namespace as string, args.granteeTenantId as string, ctx.role, brainEnvFor(tenantId));
  return { revoked: true, namespace: args.namespace, granteeTenantId: args.granteeTenantId };
}

function handleBrainNamespaceGrants(tenantId: string, args: Record<string, unknown>, ctx: ToolContext) {
  const grants = listNamespaceGrants(
    args.namespace as string,
    ctx.role,
    { activeOnly: args.activeOnly as boolean | undefined },
    brainEnvFor(tenantId),
  );
  return { namespace: args.namespace, grants };
}

function handleBrainNamespaceRead(tenantId: string, args: Record<string, unknown>, ctx: ToolContext) {
  return readSharedNamespace(
    args.namespace as string,
    tenantId,
    ctx.role,
    { limit: args.limit as number | undefined },
    brainEnvFor(args.ownerTenantId as string),
  );
}

function handleBrainNamespaceWrite(tenantId: string, args: Record<string, unknown>, ctx: ToolContext) {
  return writeSharedNamespaceAtom(
    args.namespace as string,
    tenantId,
    ctx.role,
    { kind: args.kind as 'session' | 'handoff', slug: args.slug as string, content: args.content as string },
    brainEnvFor(args.ownerTenantId as string),
  );
}

// ── Hosted brain remote handlers (ADR-017) ────────────────────────────────
// Plan comes from the server-derived ctx (auth.ts populates it from the tenant
// record), never from args. hosted-brain.ts refuses the local operator tenant
// and any non-entitled plan.

function handleBrainHostProvision(ctx: ToolContext) {
  const result = provisionHostedBrain(ctx.tenantId, ctx.plan ?? 'free');
  // Activation funnel (ADR-023 Slice P3): the tenant's FIRST successful
  // hosted-brain provision is the concrete, countable "cross-machine sync"
  // conversion event — distinct from generic signup. `created` is already
  // exact-once (false on re-adopt, see provisionHostedBrain), so this fires
  // once per genuine upgrade. Fire-and-forget, same posture as every other
  // activation chokepoint (context_boot, brain_delta, wrap-up merge).
  if (result.created) {
    void recordActivation(ctx.tenantId, 'first_hosted_brain', { source: 'gateway' });
  }
  return result;
}

function handleBrainHostStatus(ctx: ToolContext) {
  const info = hostedBrainInfo(ctx.tenantId);
  // Surface the tenant's current plan even when not yet provisioned — the
  // dashboard onboarding upsell (ADR-023 Slice P2) needs it to gate correctly
  // (only un-entitled tenants should see the "upgrade to unlock" nudge; an
  // already-entitled tenant who simply hasn't provisioned yet is a different
  // moment, not this one).
  return info.provisioned ? info : { ...info, plan: ctx.plan };
}

function handleBrainHostRotate(ctx: ToolContext) {
  return rotateHostedToken(ctx.tenantId, ctx.plan ?? 'free');
}

// ── Starter-brain pack handlers (brain templates) ──────────────────────────
// The pack registry is GLOBAL (operator-owned, <myai home>/brain-templates) —
// publish/list/get run against process.env. Seeding is tenant-confined via
// brainEnvFor(ctx.tenantId) (ADR-010): a tenant can only seed its OWN store.

function handleBrainTemplatePublish(ctx: ToolContext, args: Record<string, unknown>) {
  return publishStarterPack(
    {
      id: args.id as string,
      version: args.version as string,
      title: args.title as string,
      description: args.description as string | undefined,
      atoms: args.atoms as StarterPackInput['atoms'],
    },
    ctx.userId,
  );
}

function handleBrainSeed(tenantId: string, args: Record<string, unknown>) {
  return seedBrainFromPack(
    {
      pack: args.pack as string,
      version: args.version as string | undefined,
      force: args.force as boolean | undefined,
    },
    brainEnvFor(tenantId),
  );
}

function handleBrainSeedStatus(tenantId: string) {
  return { seeded: seededStarterPacks(brainEnvFor(tenantId)) };
}

function handleBrainDelta(tenantId: string, args: Record<string, unknown>) {
  const deltaStartedAt = Date.now();
  const result = brainDelta({
    since: args.since as string | undefined,
    repo: args.repo as string | undefined,
    budget: args.budget as number | undefined,
    topic: args.topic as string | undefined,
  }, brainEnvFor(tenantId));
  // Continuity meter: a delta catch-up replaces a full legacy session-start
  // re-read, same as context_boot. Fire-and-forget. durationMs is the real
  // wall-clock assembly time — the time-to-context comparator's "brain" side.
  void recordContextServed(tenantId, {
    repo: args.repo as string | undefined,
    tool: 'brain_delta',
    tokens: result.tokenEstimate,
    baselineTokens: estimateLegacyBootTokens(),
    durationMs: Date.now() - deltaStartedAt,
    userId: args.userId as string | undefined,
  });
  // Activation funnel: first delta catch-up = the tenant reached "first brain
  // delta" — a returning session got the cheap diff. Idempotent, fire-and-forget.
  void recordActivation(tenantId, 'first_brain_delta', { repo: args.repo as string | undefined });
  // W3.3 live recall telemetry (B-7 logging half): the delta's served atoms
  // ARE the refs this recall surfaced — record them so recall-analytics
  // (most-recalled / staleness / dead-atom detection) sees delta traffic, not
  // just brain_search/context_boot. Everything served counts as chosen: a
  // delta has no narrower ranking step. Best-effort, never blocks the delta.
  if (result.atoms && result.atoms.length > 0) {
    const paths = result.atoms.map((a) => a.path);
    recordRecallEvent({
      tool: 'brain_delta',
      repo: args.repo as string | undefined,
      candidates: paths,
      chosen: paths,
    }, brainEnvFor(tenantId));
  }
  return result;
}

// ── MARKETPLACE handlers (ADR-019 checklist #2, ADR-028 §3) ────────────────

function handleMarketplacePublish(tenantId: string, ctx: ToolContext, args: Record<string, unknown>) {
  return publishSubmission(tenantId, {
    manifest: args.manifest,
    artifactContent: args.artifactContent as string,
    // ADR-029 §6's quota gate is skipped for the local single-operator
    // tenant, same "never gated" posture billing.ts/entitlements.ts already
    // apply for that context.
    plan: ctx.local ? undefined : (ctx.plan ?? 'free'),
  });
}

function handleMarketplaceSearch(args: Record<string, unknown>) {
  return searchListings({
    q: args.q as string | undefined,
    kind: args.kind as 'agent' | 'skill' | undefined,
    category: args.category as string | undefined,
    limit: args.limit as number | undefined,
  });
}

function handleMarketplaceInstall(tenantId: string, ctx: ToolContext, args: Record<string, unknown>) {
  return installListing({
    tenantId,
    userId: ctx.userId ?? 'system',
    slug: args.slug as string,
    version: args.version as string | undefined,
  });
}
