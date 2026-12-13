# Agent runtime map

The agent directory owns model orchestration and turn state. Keep provider
protocol details in `model-providers`, tool implementations in `tools`, and UI
state in `cli`/`tui`; this folder coordinates those capabilities.

## Main flow

- `AgentLoop.ts` owns the public session controls, binds dependencies, and
  sequences the run. `AgentRunLifecycle.ts` separates whole-run cancellation
  from an interruptible model step. Only a resumed step receives a new signal.
- `AgentSessionBootstrap.ts` performs the explicit I/O bootstrap for new and
  resumed sessions. Orchestrated children keep Sessions in the main project's
  `.cobun/agent-sessions` even when tools execute in a temporary worktree.
  `AgentLoop` constructors remain assignment-only.
- `orchestration/Orchestrator.ts` coordinates planning, isolated implementation,
  review and merge. `ParallelWorkPlan.ts` validates disjoint scopes and dependency
  declarations. `WriterStage.ts` checks receipts, controls isolated repairs and
  verifies the content digest. `ParallelWorkspace.ts` integrates each stage
  before its dependents fork. `IntegrationReview.ts` checks the combined result
  against the original project's verification rules and guards the review window.
  A failed integrated check with an observed exit code of 1 can use a remaining
  review attempt when automatic repair is enabled and charges are settled.
  Every writer must still contribute a scoped delta after that repair.
- `orchestration/TeamWorkspace.ts` enforces isolation for multi-writer plans
  regardless of concurrency. `StageContinuation.ts` binds a verified stage to
  the original task, settings, project state, Git commits and settled usage.
  `AgentRunTracker.ts` claims the matching record through the Session store.
  Clear the saved boundary before dispatch so an interrupted writer cannot
  be replayed as a completed stage. Pending or unknown costs block resumption.
- `orchestration/AgentRecovery.ts` claims a single interrupted child before opening
  its session. It pins the original branch and commit, restores parent and child
  spending limits and intersects the original tool list with recovery tools.
  An isolated result still needs integration and review. A missing worktree or
  unsettled charge requires inspection. Recovery never redispatches siblings.
- `RequirementChange.ts` matches narrow correction directives to the exact
  requirements being retired. `TaskProgress.ts` checks the instruction boundary
  and preserves other requirements when updating step status.
- `AgentChildRunner.ts` gives all roles the same budget, session binding,
  cancellation and disposal lifecycle. `AgentTeamPresets.ts` selects reviewer
  perspectives. `ReviewVerdict.ts` accepts a single bounded JSON verdict.
- `AgentTaskGraph.ts` snapshots dependencies and scopes and rejects cycles before
  dispatch. `AgentTaskScheduler.ts` blocks dependents of a failed task and
  cancels the graph on timeout. `AgentBatch.ts` defers worktree cleanup while
  an interrupted child is still exiting.
- `orchestration/AgentOwnership.ts` validates logical write scopes and owns all overlap
  semantics; do not reproduce path comparisons in schedulers or orchestrators.
- `Planner.ts` and `StepRunner.ts` turn a task into recoverable execution steps.
- `MessageBuilder.ts` constructs stable model messages and volatile project
  context without exposing internal messages to normal chat history.
- `turn/AgentPrompt.ts` passes the active instruction, runtime configuration and
  model budget to the Context Engine. The original instruction snapshot stays
  stable across model retries. Later tool results describe changes in the same turn.
- `ModelContextWindow.ts` estimates request usage and model headroom.
  `compaction/HistoryCompaction.ts` preserves the recent tail and coordinates
  message reduction and summaries. `ToolEvidence.ts` pairs results within an
  assistant batch and records confirmed edits. `SemanticSummary.ts` optionally
  refines the local summary. `ContextWindowManager.ts` preserves existing imports.
- `ModelRouter.ts` selects an appropriate model while preserving the active
  chat and provider state.
- `AgentInteraction.ts` defines the UI-agnostic prompt, progress, approval, and
  rendering ports consumed by the loop. The core package does not import the
  concrete TUI; CLI/TUI or WebUI adapters are supplied by the composition root.
- `AgentToolApproval.ts` collects tool decisions and argument edits. Cancelling the run withdraws
  pending prompts. The loop checks edited arguments against the current policy and recovery history.
- `AgentInputQueueController.ts` owns atomic queue mutation, ordering, and the
  content-free lifecycle event protocol. `AgentLoop` retains the safety decision
  for when steering may enter conversation history.
- `PromptCacheSlab.ts` keeps the reusable DeepSeek system prefix stable,
  fingerprints the exact canonical native-tool schema catalog separately,
  and records measured cache telemetry. A schema-only tool change therefore
  creates a new cache identity without duplicating schemas in the system text.

## Turn execution

`turn/` is private to the runtime. Each phase declares its own dependencies,
using shared types from `AgentRunPorts.ts`. Import domain modules directly.
The architecture check rejects direct imports of the loop and core barrel.

1. `AgentPrompt.ts` prepares the request and snapshots available tools.
   `AgentModelPolicy.ts` owns model selection, fallback expiry and retry limits
   for the run. A successful request clears retry counters and keeps the lane.
2. `AgentModelTurn.ts` journals streamed content, normalizes proposals and
   persists the assistant reply before handing off its batch.
3. `AgentToolBatch.ts` tracks dispatch and closes unanswered calls. Parallel
   reads use `ParallelToolBatchExecutor.ts`. For serial calls,
   `AgentToolAdmission.ts` validates and authorizes each edited proposal.
   `SerialToolExecution.ts` manages the checkpoint, effects and result.
4. After a reply without calls, the loop reconciles background work.
   `AgentCompletion.ts` then decides whether to verify, repair, request
   missing evidence or finish. Automatic tests share the same `StepRunner`
   as explicit tools, including its timeout and pending execution checks.
5. `AgentCommit.ts` prepares explicit commits and publishes verified changes
   through an isolated index. Both paths send only a bounded change summary
   to the model. Automatic publication rechecks inputs after generation.

## Model and tool boundaries

- `@cobun-oven/model-providers` owns model-family adaptation. Use
  `resolveModelThinkingPolicy()` and `resolveModelCanonicalName()` for thinking
  budgets and identity; do not key DeepSeek behavior off a provider hostname.
- `@cobun-oven/tools` keeps the built-in tool list in `defaultRegistry.ts`.
  Prefer `createDefaultToolRegistry()` when a caller needs an isolated registry;
  the exported process-wide registry is retained only for compatibility.

## Execution boundary owners

- `AgentToolCatalog.ts` snapshots the tools enabled for one model request. The
  same allow/deny policy gates execution, including parallel and XML fallback
  calls. A model proposal keeps its original arguments for provider history.
- `../tool-runtime/ToolInvocation.ts` binds validated input to the call ID,
  original arguments, implementation and execution contract. Policy, checkpoint
  selection and execution use that same normalized input. An edit creates a
  fresh invocation and re-enters policy evaluation. `StepRunner.ts` supplies
  Task-specific read roots and checkpoints and rechecks the binding after
  workspace waits and immediately before execution.
- `../tool-runtime/ToolRuntime.ts` runs validated tools for both Task and Chat.
  It owns result validation, cancellation and final receipts. `ToolDeadline.ts`
  bounds execution time. `ToolScheduler.ts` admits at most four compatible
  reads per runtime and holds each slot until its settlement callback finishes.
  A cancelled paid Chat tool keeps the session lock until the final usage update.
  The architecture check prevents this runtime from importing agent orchestration.
- `AgentReplyDraft.ts` records text and reasoning before publishing deltas and
  commits the assistant message before tool execution. The session store recovers
  complete records for the same parent after a process exit.
- `ParallelToolBatchExecutor.ts` admits policy-approved independent reads into
  up to four execution slots. `AgentToolResult.ts` commits the result to the
  conversation before writing its audit entry and publishing its event. The
  same result path serves ordinary serial tool completions.
- `AgentToolTurn.ts` persists each completed result and closes unanswered calls
  on every batch exit. Completed results survive cancellation of later calls.
  A started write-capable call with an unresolved outcome is recorded in the
  transcript so another model turn cannot silently replay it.
- `AgentToolEffects.ts` tracks workspace changes and rollback receipts for one
  tool execution. If a writer outlives cancellation, `ToolRuntime` holds the
  workspace through the final scan. Late receipts can refine an unknown
  outcome while the turn stays interrupted and replay protection stays active.
- Foreground shell and verification commands run under the shared process
  supervisor. On interruption, `ToolRuntime` waits for command cleanup within a
  bounded deadline and retains the workspace lease while execution is pending.
  After a managed command settles, the loop records captured output and checks
  Git-visible file changes even when the user has already cancelled the turn.
- Background tasks retain their original session's writer lock across chat switches.
  Their completion event is recorded before the lock is released. Session deletion
  waits for its tasks to stop and clears their retained output before removing
  the session. Foreground and background commands share a streaming process
  supervisor and preserve the worker exit code independently of supervisor exit.
  A per-session SQLite journal commits launch intent before dispatch. Reopening
  a chat restores recorded exits and up to 8192 characters of redacted output
  per stream. A launch without a final receipt becomes `outcome_unknown`.
  The original process handle cannot be resumed. Notifications are acknowledged
  after saving chat history, and resuming the same instruction checks previous
  background launches before permitting an identical command.
  Each managed command also has a workspace-local guardian outside its process
  group. After owner loss, session reads stay available while new runs and
  checkpoint writes wait for the previous command group to release its resources.
  Another healthy owner can continue working. This guarantee applies to commands
  launched with a guardian.
- `AgentModelRequest.ts` and `AgentToolRequest.ts` own admission and settlement
  for primary, summarization, MCP sampling, and paid built-in tool requests.
- `SessionUsageLedger.ts` owns token totals, pending reservations, and the known
  cost subtotal. Orchestrated children share a durable parent budget and retain
  their individual allocation. Missing pricing does not discard known charges;
  ambiguous usage retains its hold. Fees settle before hooks replace results.
- `EditReviewTransaction.ts` owns edit review, pinned-checkpoint rejection,
  conflict checks and atomic partial acceptance. Cancelling an open review restores the pinned
  edit when its contents still match, and preserves concurrent changes. The loop verifies the final
  accepted content and invalidates older verification evidence after mutations.
- `AgentMcpInteractionHost.ts` owns elicitation, root disclosure, nested sampling,
  cancellation, and the current interaction/provider ports.
- `AgentHookExecutor.ts` owns hook approval, environment isolation, native sandbox
  selection and managed-process cancellation. The loop still decides hook ordering.
- `AgentRunOutcome.ts` owns outcome types and bounded, redacted failure presentation.
- `AgentRunEvidence.ts` builds immutable run receipts and detects successful
  workspace mutations within the active instruction. Session storage retains its changed paths
  across compaction and restart. Each resumed run gathers fresh verification evidence.

## Focused support modules

- `AgentToolProtocol.ts`: native/XML tool instructions and XML fallback parsing.
- `LifecycleHooks.ts`: typed lifecycle selection, safe glob matching, legacy
  edit-hook compatibility, and metadata-only Hook environments.
- `AgentTextTransforms.ts`: SEARCH/replace parsing, path extraction, and bounded
  verification-log cleanup.
- `AgentAudit.ts`: file-mutation classification, hashes, and bounded audit diffs.
- `LocalPackageBinary.ts`: safe resolution and execution of workspace-local
  formatter, linter, and test binaries.
- `McpRuntimeManager.ts` serializes loop-scoped startup and shutdown across turns.
  `mcp/ServerSession.ts` owns one server's notifications, health, refresh and
  recovery budget. `mcp/ServerCatalog.ts` publishes validated snapshots and
  retires registrations only while it still owns them. `mcp/RuntimeContracts.ts`
  defines the ports for clients, host callbacks and health reporting.
  MCP transports track dispatch through response validation. An unresolved
  effectful call is recorded in the session so the agent can inspect its
  effects before retrying. HTTP session renewal may repeat a tool call only
  when the caller has explicitly classified it as read-only.

Parsing helpers are stateless; catalog, tool-turn and usage owners have explicit,
run- or session-scoped state. Add pure parsing and formatting logic to helpers
and keep phase ordering visible in the run driver. New phases should own a
distinct decision and be testable without constructing the entire loop.

## Verification

```powershell
pnpm test packages/core/src/agent
pnpm --filter "@cobun-oven/core..." build
pnpm verify
```

New behavior needs a colocated `*.test.ts`. Preserve `.js` suffixes on internal
ESM imports and avoid exporting support helpers unless another package has a
real use for them.
