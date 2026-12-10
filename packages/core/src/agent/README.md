# Agent runtime map

The agent directory owns model orchestration and turn state. Keep provider
protocol details in `model-providers`, tool implementations in `tools`, and UI
state in `cli`/`tui`; this folder coordinates those capabilities.

## Main flow

- `AgentLoop.ts` owns one persisted chat's execution lifecycle, approvals,
  checkpoints, verification, context compaction, and public session controls.
- `AgentSessionBootstrap.ts` performs the explicit I/O bootstrap for new and
  resumed sessions. Orchestrated children keep Sessions in the main project's
  `.cobun/agent-sessions` even when tools execute in a temporary worktree.
  `AgentLoop` constructors remain assignment-only.
- `orchestration/Orchestrator.ts` coordinates higher-level task execution: one isolated
  writer followed by a bounded reusable team of read-only reviewers.
- `orchestration/AgentTeamPresets.ts` resolves the provider-neutral fast, balanced, and
  thorough reviewer recipes from validated configuration.
- `orchestration/AgentTaskScheduler.ts` runs one dependency DAG with bounded concurrency,
  normalized scope ownership, and graph-wide cancellation after timeout or
  failure. Scheduler instances are deliberately single-use.
- `orchestration/AgentOwnership.ts` validates logical write scopes and owns all overlap
  semantics; do not reproduce path comparisons in schedulers or orchestrators.
- `Planner.ts` and `StepRunner.ts` turn a task into recoverable execution steps.
- `MessageBuilder.ts` constructs stable model messages and volatile project
  context without exposing internal messages to normal chat history.
- `ContextWindowManager.ts` calculates model-aware budgets and compacts history.
- `ModelRouter.ts` selects an appropriate model while preserving the active
  chat and provider state.
- `AgentInteraction.ts` defines the UI-agnostic prompt, progress, approval, and
  rendering ports consumed by the loop. The core package does not import the
  concrete TUI; CLI/TUI or WebUI adapters are supplied by the composition root.
- `AgentInputQueueController.ts` owns atomic queue mutation, ordering, and the
  content-free lifecycle event protocol. `AgentLoop` retains the safety decision
  for when steering may enter conversation history.
- `PromptCacheSlab.ts` keeps the reusable DeepSeek system prefix stable,
  fingerprints the exact canonical native-tool schema catalog separately,
  and records measured cache telemetry. A schema-only tool change therefore
  creates a new cache identity without duplicating schemas in the system text.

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
  calls; replacement after approval is rejected by `StepRunner`.
- `AgentToolTurn.ts` persists each completed result and closes unanswered calls
  on every batch exit. Completed results survive cancellation of later calls.
- `AgentModelRequest.ts` and `AgentToolRequest.ts` own admission and settlement
  for primary, summarization, MCP sampling, and paid built-in tool requests.
- `SessionUsageLedger.ts` owns token totals, pending reservations, and the known
  cost subtotal. Orchestrated children share a durable parent budget and retain
  their individual allocation. Missing pricing does not discard known charges;
  ambiguous usage retains its hold. Fees settle before hooks replace results.
- `EditReviewTransaction.ts` owns edit review, pinned-checkpoint rejection,
  conflict checks and atomic partial acceptance. The loop verifies the final
  accepted content and invalidates older verification evidence after mutations.
- `AgentMcpInteractionHost.ts` owns elicitation, root disclosure, nested sampling,
  cancellation, and the current interaction/provider ports.
- `AgentHookExecutor.ts` owns hook approval, environment isolation, native sandbox
  selection and managed-process cancellation. The loop still decides hook ordering.
- `AgentRunOutcome.ts` owns outcome types and bounded, redacted failure presentation.
- `AgentRunEvidence.ts` builds immutable run receipts and detects successful
  workspace mutations. The loop retains verification revision authority.

## Focused support modules

- `AgentToolProtocol.ts`: native/XML tool instructions and XML fallback parsing.
- `LifecycleHooks.ts`: typed lifecycle selection, safe glob matching, legacy
  edit-hook compatibility, and metadata-only Hook environments.
- `AgentTextTransforms.ts`: SEARCH/replace parsing, path extraction, and bounded
  verification-log cleanup.
- `AgentAudit.ts`: file-mutation classification, hashes, and bounded audit diffs.
- `LocalPackageBinary.ts`: safe resolution and execution of workspace-local
  formatter, linter, and test binaries.
- `McpRuntimeManager.ts`: owns loop-scoped MCP process lifetimes, prompt and
  resource discovery, and ownership-safe dynamic registrations. Connections
  survive individual turns and are removed only when the loop is disposed.

Parsing helpers are stateless; catalog, tool-turn and usage owners have explicit,
run- or session-scoped state. Add pure parsing and formatting logic to helpers
instead of extending `AgentLoop.ts`. Keep filesystem, approval, session,
and model lifecycle decisions in the loop so their ordering remains explicit.
Do not split the loop solely because it is long: split only when a new module
owns an independent boundary and can be tested without reproducing the loop's
ordering state.

## Verification

```powershell
pnpm test packages/core/src/agent
pnpm --filter "@cobun-oven/core..." build
pnpm verify
```

New behavior needs a colocated `*.test.ts`. Preserve `.js` suffixes on internal
ESM imports and avoid exporting support helpers unless another package has a
real use for them.
