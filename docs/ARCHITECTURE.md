# CoBun architecture map

This map is the review-oriented view of CoBun: where state crosses a trust
boundary, which package owns each decision, and which adjacent files must be
reviewed together. The maintainer guide remains the detailed change handbook.

## Repository boundaries

| Location                         | Responsibility                                                                                                                                           |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/`                      | TypeScript runtime, protocols, user interfaces and the distributable CLI. Each package exposes its supported API at its root.                            |
| `native/`                        | macOS, Windows and Linux desktop hosts, the macOS browser and the Windows AppContainer helper. Platform lifecycle and OS integration live with the host. |
| `editors/`                       | VS Code and Safari integration clients. Shared runtime behavior belongs to the package that implements it.                                               |
| `scripts/`, `.github/workflows/` | Local build, verification and packaging commands, and their CI entry points.                                                                             |
| `e2e/`, `evals/`                 | Browser workflows and task-level evaluation fixtures. Unit tests live beside the code they exercise.                                                     |
| `docs/`                          | Maintainer procedures, architecture decisions, user documentation and release guidance.                                                                  |

## Desktop conversation ownership

The Swift and WebView2 shells start `native/cobun-desktop/launch.mjs`. Its private
ready pipe reports one authenticated loopback URL. The shell owns the window.
`DesktopService` owns that origin, credentials, the Windows update lifecycle and
the conversation directory. Headless CLI and terminal sessions can still run an
independent WebUI server with their own lifetimes.

| Owner                          | Lifetime and responsibility                                                                                                                                                                                                                            |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ConversationDirectory`        | One desktop service. Prepare a destination by canonical project path and session ID. Commit on an accepted navigation response. Retire unsuccessful preparations.                                                                                      |
| Hosted Chat                    | One live conversation in the desktop process. An event needs matching session and run IDs. Each conversation has its own model, history, cancellation and replay state.                                                                                |
| `TaskProcess` and `TaskWorker` | One isolated agent environment per live Task. Typed child IPC carries control messages. A private Unix socket or Windows named pipe carries authenticated requests and streamed replies.                                                               |
| `WebUiTurns`                   | One admitted turn. Bind the receipt before execution. Explicit cancellation targets the owning session and turn. Reconnection reads the snapshot and receipt without resubmission.                                                                     |
| `WorkspaceWriter`              | One authorized serial mutation. A SQLite writer lock keyed by the canonical checkout covers checkpoint capture, dispatch and review. It releases on owner exit. External edits, independent hooks and detached programs still require conflict checks. |

Navigation detaches stream subscribers while the underlying turn runs. The client
reconciles the new stream, status and history before enabling submission. The
sidebar can expand multiple project groups independently of the active conversation.
A crashed Task releases its process resources and the desktop returns to Chat.
Application shutdown requests cancellation and drains workers with a bounded grace
period. A process restart uses durable session recovery. It never replays a paid request
merely because its stream disconnected. The Mac host gives the local service five
seconds to drain workers on quit. If the workspace renderer exits while the service
is healthy, the host reloads the validated entry on the same port twice at most
within a minute before requesting a user decision. It never repeats a form submission.

The Mac shell reads the semantic version from its bundle. Swift and the packaged
terminal command invoke the sibling Rust helper in `native/mac-updater` for
stable and preview updates. Only the helper writes the desktop download cache.
It accepts no remote URLs, compares signed catalogs, locks the cache, measures
each mirror and resumes by signed content digest. A signed map of content-defined
blocks allows the helper to reuse ranges from one previous image. It verifies
the entire disk image before mounting it read-only. The helper stages a verified
Apple silicon bundle on the destination volume, swaps directories and waits for
the new workspace to connect. A failed health check triggers a reverse swap.
No user data or update credentials enter that transaction. A preview follows newer
previews of its own version and graduates to a stable release at or above that version.
Stable installations skip previews. Checking and staging apply the same channel policy.

Windows and CLI updates normally read GitHub release metadata. A network outage or
rate limit enables a second signed catalog on GitHub and CNB. Its signature covers
a distinct format identifier, issue time, stable tag, current Setup assets and up
to sixteen stable CLI versions for recovery. A missing tag, invalid checksum or
untrusted asset redirect stops the update. On transport failure Windows can fetch
the same Setup from CNB and the CLI can fetch the corresponding npm tarball.
Both paths check the original size and SHA-256 before installation.

File reads share coverage only at the same content digest. Out-of-order reads
report the first missing line range. Redacted or clipped pages cannot authorize
a whole-file replacement. Repeated evidence is condensed only in the model prompt.
The transcript retains actual tool results.

The listener assigns a private request ID after authentication. Only a validated
navigation acquires the foreground. A layout save can therefore overlap with a
switch. The Task process echoes the ID on preparation and acknowledgement.
Disconnects cancel uncommitted preparation. A late response from an earlier
visit cannot select a workspace, even when the same process is foreground again.

`ConversationSelection` holds session and model changes during preparation.
Activation publishes just that cursor. Background workers cannot replay a stale
language, search configuration or permission mode when they become visible.
The local state writer serializes read, validation, merge and atomic replacement
across processes under a short, separate SQLite lease. A permission change first
validates the complete draft, then stages a revision in private host storage and
publishes that revision in project state. A mismatched revision cannot grant access.
Provider metadata has its own writer lease. A fixed account/model pair stays
independent of recent selections. An explicit model rejected by catalog or
policy checks cannot silently select another model during a provider switch.

`DesktopResources` samples CPU count, memory limits and available memory at
dispatch. Per-desktop ceilings range from 2 to 24 active Chats and 1 to 8 Tasks.
Low memory reduces new admissions without evicting running turns. Navigation,
receipt replay and cancellation remain available at capacity. One idle Task may
stay warm for 30 seconds after returning to Chat when there is enough headroom.
Other idle conversations retire on navigation. Task startup waits if two
endpoints are already opening or draining. Cancelling a pending switch removes
its waiter. Worker API requests skip loading the UI shell.

`SessionRecovery` uses the same canonical checkout writer as normal edits.
Recovery fails promptly when another session owns that writer. Queued serial tools
recheck their implementation and permissions after acquiring the writer and before
capturing a checkpoint. JS/TS indexing loads the compiler on a cache miss.
The CLI, desktop and worker entry points share build chunks, all of which must
travel with the installation.

The session, provider and tool contracts stay in TypeScript so both desktop platforms
and the CLI use the same implementations. Native window and update integration stays
in Swift and C#. Pure, CPU-bound operations can run inside the owning process
without a second service, event protocol or copy of a conversation.

Run `pnpm exec playwright test --project=webkit e2e/webui-concurrent.spec.ts`
to exercise concurrent streams against the desktop entry with a local provider.
`scripts/smoke-cobun-desktop.mjs` checks the packaged runtime and worker transition.

## Retrieval ownership

Search reads one complete index generation. A matching embedding space permits
a semantic request alongside the lexical scan. Failure or timeout of that request
leaves lexical matches available. BM25 readers share a cold postings build
through `search/SharedIndexTask`. Cancelling the last waiter stops that build.
Postings and vector scans yield to the event loop and check for mutations before
resuming. An index mutation invalidates pending queries, so a document that reuses
an ID cannot inherit a previous document’s score. Reciprocal rank fusion combines
both rankings in one map and returns only text, metadata, ID and rank score.

## Context accounting across Chat and Task

The Rust kernel in `native/context/kernel.rs` scans bounded UTF-16 blocks with
WebAssembly SIMD. The module has no imports. Each JS isolate creates one instance
on demand, clears the scratch buffer after use and uses the scalar TypeScript
implementation for short strings or unavailable WebAssembly. No model credentials,
network or repository access are part of the kernel interface.

`shared/contextKernel` measures exact sixteenths of a **local estimate**. Every ASCII
character costs five units. Other code points cost sixteen. A JSON field pays
for its escapes, including unpaired surrogates. `shared/tokens` clips by measuring
only the added spans at each end, keeping surrogate pairs together. The common
projection leaves long strings out of intermediate JSON and accounts for their
content separately. Chat sums exchange costs from the end and preserves system
instructions at every cutoff. Round only at the request projection boundaries.
The provider receipt remains authoritative for billing.

BM25 also uses the kernel for identifier normalization. Each block supplies its
previous UTF-16 unit so camel-case boundaries survive chunking. Concatenating
normalized blocks before splitting preserves long identifiers. A scalar reference
defines punctuation, CJK and minimum word length behavior.

The checked-in `packages/shared/src/context.wasm` ships with the shared package
and the CLI, including both desktop distributions. Ordinary builds need only
the packaged module. To rebuild from the Rust source and verify parity, run

```sh
rustup toolchain install 1.100.1 --profile minimal --target wasm32-unknown-unknown
node scripts/build-context-kernel.mjs
node scripts/build-context-kernel.mjs --check
pnpm test textCost.test identifierWords.test tokens.test RequestProjection.test ChatRequestBudget.test ContextBudget.test
```

CI recompiles the module and compares its bytes with the checked-in copy.
The parity tests invoke the actual module directly so a missing accelerator
cannot pass unnoticed via the scalar fallback. Run `node scripts/bench-context.mjs`
to compare warmed scalar and SIMD medians on the same machine, including buffer
copying and cleanup. The timings cover only local text accounting.

## Harness ownership in 2.0

The agent loop composes focused owners rather than keeping their state machines
inline. `AgentToolCatalog` snapshots the admitted tools for one model request;
`AgentToolTurn` journals each call/result pair. `AgentModelRequest` and
`AgentToolRequest` reserve costs before dispatch through `SessionUsageLedger`.
An orchestrated run owns the parent ledger, persists it in `AgentRunStore`, and
passes allocated child ledgers to planner, writer, and reviewer sessions. A
failed budget write stops paid dispatch. Ambiguous remote charges retain their
reservation; unknown prices are explicitly incomplete, not zero-cost guarantees.

`RequestProjection` supplies common input accounting to request admission and
context compaction. Providers can estimate image tokens without counting base64
as text. DeepSeek reads bounded image headers and applies its published grid;
unknown geometry reserves the full image allowance. A provider's final usage receipt settles the priced request before the
next stream event. Partial counters record the known subtotal and keep the remaining
reservation. Transport loss after an ambiguous POST or an accepted response prevents
automatic replay and model fallback. A received text fragment remains in session
history as an interrupted assistant reply. Chat Completions prefers the final usage-only frame over a snapshot on
the finishing choice. A mid-stream snapshot alone keeps the cost estimate incomplete.
Chat Completions and Messages reject a tool batch when content arrives after its stop reason.
Responses executes tool calls only from a successful terminal response and rejects a batch
if the final output omits a proposed tool. Actual provider usage is authoritative. Projection is an estimate, not a provider billing limit.

`EditReviewTransaction` owns review choices and checkpoint identity. It reads
the actual file, preserves edits made while review was open, atomically applies
selected hunks through the sandbox's replacement primitive, and fails closed on
review errors. The loop then verifies the accepted contents and invalidates
verification evidence after any detected workspace mutation, including failures
and extension executions. This does not provide an OS-wide filesystem writer
lock; external edits still require conflict handling.

Tool registration validates each contribution batch before publishing it. A request binds
the registration identity, implementation, risk and execution contract. An argument edit
keeps that binding and validates the new input. The parallel and serial paths both check
the normalized input again after workspace admission without running schema transforms twice.
A task-wide prompt can grant repeated use of one web tool during that run. An individual
host approval covers one proposal. Permission hooks still run for each matching request.

`ToolOperation` combines declared capabilities with built-in requirements. `PermissionEngine`
applies hard restrictions before `PathPolicy` evaluates protected targets and command paths.
A new restriction during approval, a hook or workspace admission stops dispatch. Command
owners check again after their own workspace wait. The interactive shell shares the agent
shell resolver, child environment, sandbox and timeout policy while retaining terminal I/O.
Automatic verification passes through the same admission checks as an explicit test call.
A disabled or denied verifier stops completion without triggering repair or rollback.
With automatic repair enabled and no explicit contract, configured `context.testCommands`
run in order. Each command needs separate admission and all must verify the same revision.
A failed check stops the sequence. Repair receives locally selected, redacted diagnostics
from both the exit error and captured output. After repair the sequence restarts at the first check.
The last eight failure fingerprints survive history compaction within the current instruction.
Comparison ignores recognized runner timing fields while feedback retains the redacted output.
Steering starts a fresh comparison window without replenishing the repair budget.

Project preferences are attached only to the current task root in the model request.
Budget estimation uses the same projection. If all preferences fit, ranking skips file
lookup. Otherwise the last 64 messages of the task can contribute up to eight successful
workspace reads alongside edited and promised paths. Common terms carry less weight.
The ranking process uses paths only and never writes to project memory.

The task prompt keeps the first large local read in a sequence and references it for
identical repeats. Every call still executes and the session stores the full tool results.
The budget estimate uses the same projection. The runtime tracks up to 32 fingerprints of
read-only batches. Eight unchanged repetitions of a one-to-four-batch cycle pause the
run at a resumable boundary. New steering and notifications reset detection and active
background work defers the pause.

Model stream consumers detach on cancellation even when an adapter stops responding.
A missing final usage receipt leaves the unresolved balance reserved. A task reply with
neither tool calls nor visible answer text cannot commit a successful result.
Trusted lifecycle hooks have an independent enablement policy so a project cannot turn off
a host guard by hiding the shell tool. Hook commands still require permission and isolation.

`StepRunner` retains execution leases after the caller stops waiting. Extension
processes resolve only after exit; Node permissions restrict declared filesystem
roots and child process creation while the native sandbox remains required.
Trusted host tools and external MCP servers are separate authority boundaries.
Session shutdown attempts background receipt persistence and MCP teardown independently.
MCP start and stop requests run in order. Shutdown retires catalog registrations,
cancels pending stdio host interactions and retains failed transport handles for retry.
Catalog replies from a retired connection cannot replace the tools of a new connection.
Each server session serializes discovery and recovery. The catalog stages a complete
refresh before replacing owned registrations. Calls wait for a valid snapshot and
check the approved definition again after recovery. Cancelling one caller leaves
other waiters connected. Stdio and HTTP share pagination, resource subscriptions
and task deadlines. Each transport owns its connection and wire dispatch evidence.

In `tools/runtime/background`, `CommandAdmission` snapshots the command, arguments,
session, environment and sandbox options before waiting for the workspace.
It rechecks live authorization after the wait. `CommandProcess` owns the stop
reason and timeout until the process group retires. `TaskOutput` bounds both
pipes under one byte budget. `TaskHistory` validates recovery batches before
publication. `TerminalReceipts` retains each session lease through write retries.

Background commands inherit the task turn that launched them. Cancellation closes
admission for that turn and waits for process termination before publishing its
outcome. Completed turns may leave services running. The session's SQLite journal
records a terminal receipt and its pending notification in the same transaction.
Output retention and notification delivery are independent. Recovery reads notices
in batches of 64 and acknowledges them after committing their IDs and outcomes
to history. Before compaction drops a delivered notice it confirms the receipt in the journal.
The destructive read API resolves each output snapshot before acknowledging its batch.
A failed terminal write keeps the exact receipt and session lease for retry with capped backoff.
An identical retry preserves existing acknowledgements. The durable output window rotates by
completion order. Version-one journals migrate pending terminal receipts on first access.
An embedded runtime without a journal can reserve up to 256 outstanding
notifications per session. Reading or acknowledging them frees those slots.

The versioned offline catalog runs through the real loop, including 26 turns of
tool-history recovery. It is a deterministic harness regression gate, not evidence
of general coding capability. See [2.0 migration](UPGRADING_2.0.md) for runtime
requirements, compatibility, and recovery limits.

## Runtime remediation boundaries

Project-owned post-edit tools, pre-commit tests and verification suites now use
`core/agent/ProjectCommandExecutor.ts`. It requires project trust and shell-tool
policy (except explicit Full Access), requests execution approval, and delegates
environment filtering, sandboxing, timeout and process ownership to the managed
background runtime. Cancellation waits for the runtime's kill operation. Local
package binaries retain literal argv instead of rebuilding a shell command.
`PostEditVerifier.ts` owns formatting/lint checks; dependency installation and
source repair must use ordinary approved agent tools, not hidden post-edit writes.
Lifecycle hooks retain their separate approval, environment and sandbox policy,
but `ManagedHookProcess.ts` now owns their process tree through the managed
background runtime. Abort waits for termination before returning; extension hooks
keep their required sandbox and read-only roots. Stop hooks intentionally remain
non-abortable cleanup with a bounded timeout.

`EventBus.runWithContext` attaches immutable session/run identity to asynchronous
event envelopes. AgentLoop uses `runWithRunContext`, which closes run-owned event
delivery on success or failure: detached callbacks cannot publish into a later
run in the same session. Session-owned background process lifecycle events remain
deliverable after their originating turn ends. WebUI rejects other sessions;
REPL/TUI streaming, thinking, cost and model subscriptions use `subscribeSession`
and follow session switches with explicit cleanup. Legacy unscoped events and
payload-only listeners remain compatible. `AgentRunLifecycle` rejects overlapping
starts of the same loop and provides cancellation before the first model step,
including startup hooks. Event fencing does not guard arbitrary detached state
writes; callers must still serialize settings changes with active runs.
WebUI keeps up to 256 sanitized event frames (4 MiB) for the selected workspace
and session. Switching either starts a new cursor epoch, including for slow
subscribers. A fresh connection or an expired cursor receives the active turn's
bounded text, thinking and up to 64 tool cards. The client reconciles that
snapshot with HTTP status and history before applying subsequent frames in order
and enabling actions. Native desktop commands are delivered only on a live connection.

The authenticated WebUI depends on a connected runtime. Each surface owns a different part of a request.

| Capability              | Web client                                                      | Connected runtime or host                                                                                                       |
| ----------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Chat                    | Compose messages, choose a model and display history.           | Standalone Chat calls the provider and configured web tools. Ordinary conversation needs no desktop browser.                    |
| Task                    | Submit work, show progress, approve and cancel.                 | AgentLoop and the workspace host own file access, command execution, policy and verification.                                   |
| Recovery                | Reconnect with the event cursor and reconcile the turn receipt. | WebUiTurns binds the session and turn to durable state. Expired cursors require a fresh snapshot.                               |
| Native site interaction | Request the browser through an explicit user action.            | A supported local browser or desktop bridge must be present. Site access follows the current grant. Switching chats revokes it. |

A connected web client alone cannot supply a native browser grant. Keep native commands out of
event replay. If delivery is uncertain, inspect the current site state before initiating another action.

The browser event filter is a typed pure module;
the rest of the browser still uses the existing assembled-script architecture.
HTTP request Zod schemas live in `WebUiRequestSchemas.ts`, outside the runtime.
Shutdown waits for an in-progress bind and releases the listening port. It closes idle connections
and incomplete HTTP uploads while allowing connections with fully received requests to deliver their responses.

`WebUiTurns` handles HTTP admission, cancellation and completion for Chat and Task.
Clients send a stable `turnId` and pin the active `sessionId`. `TurnReceiptStore` commits the request
fingerprint before execution and commits the outcome before the completion event. Repeating the same
request returns its receipt, even after its uploaded attachments have been consumed. Reusing the ID
with different input returns HTTP 409. `GET /api/turn` returns the latest receipt in the active
session and accepts an optional `turnId` for a specific request. A local writer lock distinguishes
live work from an interrupted process. An interrupted turn retains its ID so clients can inspect
its history and side effects before explicitly starting another turn. Receipts live with the session
and contain identifiers, timestamps, status and a request hash. Versioned receipt databases
also carry a session digest. Legacy databases remain readable and acquire their binding in
the next successful admission transaction. A terminal update must match the running turn
and its fingerprint. Queue, change tracking, background receipts and turn admission share
the synchronous transaction helper in `SessionDatabase`. A current background journal
serves notification and receipt reads from shared snapshots, even during a pending write. A failed turn commits its bounded,
redacted display message with the outcome. After a replay gap the client retrieves its exact receipt,
including during a handoff between hosts. Status distinguishes a task running on another host so
that an observer can follow it without directing cancellation at a different executor. Existing
receipts remain readable without a stored failure message. Replaying a terminal turn reads
its stored outcome before any schema migration or recovery write. A new submission that
cannot acquire the SQLite writer returns HTTP 503 and can retry with the same turn ID. When SQLite is busy during
completion, the host retains turn ownership and retries the outcome transaction for
up to about five seconds. During this interval a reconnect sees a running receipt and
the host rejects late cancellation. If the write still fails, recovery reports interruption.

`WebUiWorkspaceActions` coordinates session navigation, project changes, file restoration, settings,
provider credentials and capability creation within a host. Its admission check runs after the
request body arrives and stays in effect until the action settles. A status snapshot carries the
scope of the event replay window. Browser actions send that scope with the request so a delayed
action from a previous workspace or session receives HTTP 409. Older API clients without the
header are checked against the scope at request arrival. Layout-only saves can run during a task.

Before submitting Chat or Task, the web client binds the request to an ID in tab-scoped session
storage. The storage key is a digest of the workspace, session, operation and exact input,
including attachment order. Matching HTTP receipts and scoped stream events confirm acceptance.
If the acknowledgement and receipt lookup are both lost, resubmitting the same input in that tab
reuses the ID across reloads. Confirmed submissions release their IDs, so intentionally repeating
a prompt starts a new turn. When browser storage or secure hashing is unavailable, the same page
can still retry using its in-memory ID.

Task follow-ups and steering use a session-owned SQLite queue. Admission inserts an ordered item
and a content-free receipt in one transaction. Consumption, edits, removal and reordering also
use transactions. Consuming an item leaves its receipt available for retries, including requests
with already-consumed attachment IDs. When the task has ended and the user presses Send on an
unconfirmed queue draft, settlement returns its accepted item ID or retires the missing request ID
before a normal turn starts. This prevents a delayed enqueue from duplicating that turn. The first
write migrates the previous JSON queue or its last valid backup, preserving item order.
SQLite queue version 2 separates message headers from image bodies. Status and recovery read
headers, steering selects only steering items, and follow-ups load the next item in order.
A v1 database remains readable until a successful write migrates it in the same transaction.
Earlier binaries that only understand v1 cannot write upgraded queues. Retain a consistent
backup before downgrading. The active model and execution mode are checked again before a
queued image enters history. An incompatible message stays queued with its successors.
After saving history, the agent acknowledges the selected batch in one transaction. If this
write fails it retries acknowledgement before selecting more work in the same session.

Chat and Task publish new sessions and forks with a single directory rename. During creation,
the session metadata and copied history are private to the publisher under `.ownership/creating`.
Session lists and project backups omit that area. The next creation reclaims abandoned copies after
acquiring their writer locks. Forking an open session reads its committed history and rechecks source
metadata around that read. Each fork starts its own usage ledger.

History commits use the session writer lock. Metadata edits take the same lock before merging
changes into the current record. A competing web edit receives HTTP 409. Task updates its active session snapshot after
persistence so a later status or usage write retains the edit. Standalone Chat displays the usage
from the selected session’s stored snapshot, including receipts committed by another process.

Standalone Chat holds the session writer lock from history recovery through completion. Before sending
each text delta to subscribers, it appends that delta to a private recovery file anchored to the user
message and turn. On the next history read or resume after process exit, the new owner replays complete
records, saves a single assistant message marked `interrupted`, then removes the file. A concurrent
reader leaves a live writer alone. The first delta and subsequent batches also sync to disk. The
process-crash regression kills a running host after receiving SSE text and checks the next model request.

Agent task replies use the same writer lock and recovery file. Each draft belongs to the last
persisted message for its model request, including a tool result in a multi-step task. Agent records
also retain reasoning and signature fragments. History commits before the draft is removed and
before tool execution. Resuming sends the recovered answer text and the prior committed tool
results to the model. Unfinished reasoning stays in local history. The outbound request includes
a continuation instruction when the interrupted reply ends the conversation.

Before an assistant tool batch enters history, the run journal records its message ID and an
empty dispatch cursor. Reading a rollback snapshot and waiting for approval leave the cursor in
place. For a serial call the runtime advances it before dispatching the first approved hook, project
command, commit-message model request, or tool. Parallel reads advance it individually. On restart, calls beyond the cursor can be retried. Calls
within it retain their recorded outcomes, and missing outcomes require inspection before
repeating an action with side effects. Compaction preserves unresolved call fingerprints on the
originating user instruction. Built-in write, edit and patch tools also fingerprint the
operation using workspace-relative lexical paths. Edits normalize line endings and default
options, writes retain exact content and preconditions, and patches retain operation and hunk order.
Symlink targets and external command effects are outside this comparison. An older archive
containing only argument hashes retains its original matching precision.
When a tool schema is unavailable, its arguments remain in local
session storage so the runtime can compare validated inputs once the tool is available again.
The model receives the recovery result without the local comparison records.

Task verification follows the original user instruction through steering, compaction, and
restart. The session records observed workspace paths by instruction in a SQLite transaction.
The run receipt and automatic Git commit use that instruction's paths. Resuming a modified
task checks the current workspace again. During recovery, an interrupted write with no confirmed
path requires verification and contributes no file to the commit list.

On restart or a user correction, the prompt marks declared files with previously
observed edits. Only a verified snapshot can confirm delivery. Sending just the plan
steps preserves requirements. Replacing a requirement needs a later instruction,
`replaceRequirements`, an explanation and the complete latest short correction
in `supersededBy`. `RequirementChange` accepts explicit English or Chinese removal
directives with matching targets. An exclusive list of remaining files can drop
other deliverables only. Ambiguity keeps the original requirements in force.
This limited grammar cannot grant tool permission. After a failed check, pending user corrections
take precedence over automatic repair or rollback once hook and input checks pass.

If some files are missing, the loop saves their path hashes on the instruction. Another
reminder requires a strict subset of those gaps and verified edits for every closed gap.
Restarting cannot replenish reminders. The provider sees outstanding work, while review
bookkeeping stays local.

A verification result carries a digest of the working files. The runtime compares the inputs
before and after a check, before an automatic commit, and before recording completion. Staging
or committing identical contents preserves the digest. Git workspaces cover tracked and visible
untracked files plus explicitly edited paths. A contract also binds declared delivery files after
its checks succeed, including ignored build outputs. Standalone workspaces walk local files, skipping Git
and CoBun state, dependency directories and Python bytecode caches. A trusted delivery finalizer
binds its result to the files present when it returns. Restarting restores report-only mode after
matching that digest. A stale result requires another check and does not grant ownership of
concurrent edits.

During a run the step runner tracks whole-file digests across reads, writes, edits and
patches. A conflicting mutation must be retried after reading the current file. For Git-visible
uncommitted paths, whole-file writes and patches require a prior observation or an explicit
matching write hash. Ordered Git snapshots also track whether a file started clean and remained
under the agent's control. If any selected path lacks that evidence, including edits restored
without ownership history, automatic publication is skipped and the working tree stays intact.

A `read_file` query finds the first literal occurrence in the selected lines and returns
up to five surrounding lines on either side. Partial responses report the visible range.
The runner combines pages only at the same digest. Hidden, clipped or unread lines prevent
a whole-file replacement, deletion or approximate edit. Exact edits and targeted patches
remain available. Approximate text matching has a bounded work budget and applies only to
plain text, Markdown and reStructuredText. For JavaScript, TypeScript and Python the fallback
requires a unique matching syntax tree. Python receives the source on standard input.

Automatic commits pin the original HEAD, branch and selected Git tree. The commit preview
releases its temporary index before requesting a message. After rechecking the selected tree,
a separate local publisher reserves HEAD with a Git reference transaction. It merges the two
trees containing only the affected paths into the real index and publishes the commit. A parent
agent crash after admission lets the publisher finish. The run receipt reports the confirmed
commit ID, an empty change set, or the reason publication could not be confirmed. The publisher
honors Git commit signing and gives message and post-commit hooks isolated staging. Guarded file
checkpoints bind the original backup to the single-file writer's before-and-after byte digests.
They retain their guard when a persisted edit fingerprint is missing.

A multi-file patch validates its text preimages and pins each target directory before editing.
The task runner stores a workspace checkpoint before each file operation and confirms the
resulting digest or deletion immediately afterward. One patch invocation shares a group ID, so
undoing the last patch checks all group members before restoring any. A failed patch compensates
completed operations in reverse order and reports paths it could not restore. After a process
crash, a pending checkpoint with the original bytes and permissions needs no write. A pending
checkpoint with different contents retains the backup and requires inspection. Standalone tool
calls and Full Access edits outside the workspace use live compensation only.

When a reopened session already has a history journal, the first write checkpoints the preceding
history and atomically replaces the journal with the new delta. Both journals apply to that checkpoint.
History and transcript readers retry if the files rotate during a read.

Standalone Chat resolves the model's effective context and output reservation using the same
configuration as Task. Before each provider call, including tool follow-ups, the Chat runtime
projects the request with system instructions, tool schemas and model-specific image estimates.
It removes older exchanges as units to meet the configured compaction threshold, allowing the
current exchange to use the remaining input window. If that exchange exceeds the input allowance,
tool observations may be shortened with an explicit marker. An oversized required prompt fails
locally. These adjustments affect the outbound request only.

When older exchanges drop out, Chat reserves up to one eighth of the preferred window
(capped at 1,536 estimated tokens) for up to six matching user statements. Recall
and explicit Task memory use the same identifier and Han word boundaries. Chat
scans at most 4,096 recent turns with a 256 KiB character budget. It skips mixed
attachments, generated context and statements changed by secret redaction. Quoted
excerpts stay in chronological order in a user message. They never enter system
instructions or durable memory. A final projection includes the cost of the quotes,
tool definitions and images. The current exchange and its immediately preceding
exchange have priority over recalled history.

Chat and Task share the session ledger for model calls and metered built-in web tools. Each model
call resolves its current configured rate and records the reservation before network I/O. A known
charge settles once, including cache reads. A transport interruption with uncertain usage leaves
the reservation in the session across restarts. Older Chat histories keep their previous token
counts and indicate incomplete historical cost.

`session/src/history/SessionHistoryCache.ts` retains at most four histories and 8 MiB of
serialized payload per store. Snapshot, backup and journal metadata identify a
generation; replacements or writes invalidate it, and returned history is cloned.
Successful saves refresh the cache; failed writes leave it invalidated. This
avoids repeated disk reads and journal replay, not validation, cloning or prefix
comparison. It is not a cross-process writer lock or an exact heap-memory limit.

The browser history reader keeps a positional index for the active session and
history revision. Status uses the merged row count. A page reads its source
rows plus any later tool results belonging to those rows, and applies current
redaction rules when rendering. Standalone Chat tracks the on-disk snapshot,
backup and journal, including changes made by another process. Its separate
display cache keeps up to 4 MiB of serialized transcript data for one session
and omits image bytes. Larger transcripts can reuse a bounded page. Task
invalidates readers when live history changes and reuses its token estimate
for the same revision, model and provider. A new revision rebuilds the index.

The hotspot budgets for AgentLoop and WebUiRuntime are reduced alongside these
extractions. Further decomposition should preserve these boundaries rather than
move orchestration into new monolithic modules.

## Dependency direction

The allowed package dependencies are defined in
[`PackageGraph.mjs`](../scripts/architecture/PackageGraph.mjs).
`pnpm verify:architecture` checks source imports against this graph and each
package's public entry point. The architecture tests also reject cycles in the
allowed graph. A new dependency belongs in the consuming package manifest and
in the graph when its responsibility justifies that edge.

| Responsibility            | Owner and boundary                                                                                                                                                                          |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Foundation                | `shared` supplies general primitives. `config` owns settings, credentials and extension manifests. `workspace` reads project manifests and lockfiles for tools, context and initialization. |
| Execution and persistence | `permissions` decides approvals, `sandbox` owns isolation and recovery, `tools` exposes tool operations, and `session` persists conversations and run records.                              |
| Models and context        | `model-providers` implements provider protocols. `context-engine/indexing` builds code indexes and import graphs. `context-engine/retrieval` ranks and retrieves evidence.                  |
| Agent and chat            | `core` coordinates coding runs. Its `verification` domain owns workspace revision evidence. `chat` runs standalone conversations with host-granted tools.                                   |
| External protocols        | `mcp`, `acp` and `daemon` own their respective transports and contracts. The daemon's `fleet` domain manages distributed work.                                                              |
| Presentation and assembly | `tui` supplies terminal components. `cli` composes the running application, including WebUI routes, shared workspace request contracts, and browser panel bindings.                         |

For example, changing package-manager detection starts in `workspace` and is
exercised by project indexing, the tool adapter and CLI initialization. Changing
how a verification suite is approved or executed starts in `core`. Browser
panels send requests through the CLI transport and leave these decisions to the
runtime.

`packages/daemon` owns the cross-process task-control protocol independently of
the CLI and WebUI. It persists task state and bounded event journals, enforces
loopback/TLS and bearer-token policy at the HTTP boundary, and accepts an
injected runner so the CLI can own child execution without making the daemon
package depend on presentation code. `DaemonClient` is the typed consumer
boundary for desktop, WebUI, editor, and remote hosts: it shares response
schemas, bounds, cancellation, replay, follow, and redacted error semantics.
Local CLI discovery and remote authentication select the same typed client for all controls.
The HTTP adapter checks the exact operation and scope before inspecting a task.
`DaemonTaskService` owns admission, workspace policy, lookup and control. `DaemonApi`
defines the public projection shared with the client. The client refuses task ID
mismatches, duplicate records and redirects. Followers bound the initial connection
and reconnect after three missed 15-second heartbeats. Time spent in a subscriber
does not consume the heartbeat budget.

Clients can request a per-response byte limit using `pageBytes`. The first task list page fixes
membership and order, returning unserved IDs in `remainingIds`. Continuations request up to 32
of those IDs at a time. Records reflect the latest state at read time. Removal during listing
fails the request so a new list can be requested. Bounded event replay pins its original
sequence boundary using `X-CoBun-Event-Through`. A broken replay body can resume twice from
the last complete event without including later appends. A single record must fit the client
limit. Older hosts and clients can continue using single-response v1 reads.

Authenticated `GET /v1/health` responses can include `diagnostics`. Queue passes,
failures, guard waits, runner starts, event write errors, terminal retries, failed
finalizations and observer failures are process counters. Concurrency, active streams
and the invalid record count from the last scan are gauges. Older v1 hosts may omit
the entire object. No diagnostics field contains prompts, paths, IDs or error text.

Daemon admission recovery reads the caller's original receipt using the
submission key and matching inputs. After an interrupted response the client
queries receipts only. A verified contention response before admission can
retry the submit request with its original key. Current daemons accept keys
in both the body and the `Idempotency-Key` header.
Task ownership is attempt-scoped: every claim receives a non-CLI lease token,
and heartbeat, event, and terminal transitions must present the current token.
A short SQLite writer transaction serializes record updates across daemon processes.
`DaemonTaskStorage` owns that lock, directory identity checks, record encoding and cleanup.
Scheduling skips unchanged terminal files using a bounded index of file identities. Claims
always reread the current record under the lock. Removing a record commits deletion before
journal and guard cleanup. Startup retries orphan cleanup under the same lock.
`DaemonTaskRuntime` owns runner attempts and terminal publication. Its scheduler
follows committed task records from any peer and reconciles the
queue when filesystem notifications are missed. Each host rechecks its
workspace scope at claim time. Transient failures back off and leave the
durable queue eligible for the next pass. A settled runner retains its lease
while retrying the same terminal result. Shutdown gives cooperative runners
and requests a bounded drain period. Existing event followers can receive the
terminal event during that period. Queued tasks are retained for a later host.
The local CLI holds a process-lifetime lock on its discovery directory. The
listener publishes its address under that lock before running queued tasks.
Background startup returns after the child confirms publication. The local CLI
clears its own discovery record before releasing the lock on shutdown.
Each running task also holds a shared read transaction on its own execution database.
The CLI process supervisors join the same generation before launching work and hold it
through shutdown. A resumed task stays queued until the previous runner and its
managed supervisors release their readers. Other queued tasks can proceed. Process
exit releases these locks. Under the session writer lock, the managed CLI reserves the session, history revision
and instruction ID in the daemon task record. It saves the user message and run journal
and commits both IDs before starting hooks or calling the provider. Each daemon write
checks the execution generation, workspace and live lease. After a crash, an explicit
retry can finish the reservation in the same session, even if no start event was received. An instruction-bound retry takes the session writer lock,
checks both IDs and continues the saved history. A completed journal can supply
the terminal acknowledgement again without running tools, hooks or the model.
Sessions from older clients retain prompt-based retry behavior.

The tool turn persists the status of potentially side-effecting serial calls
before edit review and post-execution checks. Final results replace provisional
records before result events are published. Recovery preserves a returned status
and distinguishes a later, unstarted serial call from an operation with an
unknown outcome. While continuing the saved instruction the runner checks
unresolved calls against the tool name and canonical JSON arguments before
dispatch. For an unresolved shell launch, the command text and workspace identify
the operation across changes to the timeout or foreground/background mode.
Compaction preserves distinct recovery fingerprints and background task IDs.
Recovery combines archived and live evidence, and releases each background
launch only when its own task has a recorded outcome.
Read-only inspections and unstarted calls remain available. Existing
results stay in model call order.
A late runner cannot finish or append to a newer attempt. A second daemon preserves a live lease. Expired leases become recoverable on inspection, scheduling or mutation. Event replay reads up to the byte offset committed with the task record. Older records use their committed line count until the next append.
A process-local offset index lets readers seek to the next event without retaining payloads.
Followers resume at the last sequence their consumer acknowledged. Task state records a
truncated journal so clients can recover the retained prefix and then inspect the task.
The control plane also supports host-provided scoped principals. Read-only
clients can inspect health/tasks/events, submitters can enqueue work, control
clients can cancel/resume, and only admins can remove records or shut down the
daemon. The default token-file principal remains full local-admin for backward
compatibility. `JwtDaemonAuthenticator` adds an optional offline RS256/JWKS
identity adapter with issuer/audience, expiry, scope/role mapping and clock
skew validation; it can bridge an existing IdP without pretending to be an
OAuth login or central SSO service. `DaemonAuditLog` provides a local fsynced
SHA-256 hash chain, and `FleetCoordinator` provides signed job envelopes,
worker leases, stale-worker recovery, explicit patch ownership and rollback-
safe result digests. Hosted transport, centralized retention and organization
identity lifecycle remain deployment-owned adapters.

Review publication stays in the CLI command boundary because it is an optional
external side effect, not part of the persisted finding model. The provider-
neutral review exporter writes local JSON/SARIF; GitHub Checks, inline comments,
and workflow dispatch each validate their own request, default to dry-run, read
tokens only during explicit apply, enforce HTTPS/custom-host policy, and use
bounded/redacted responses. This keeps review evidence reproducible and makes
CI integration replaceable without coupling `core` or `session` to GitHub.

ACP registry files are discovery artifacts, not runtime authorization. Their
canonical unsigned document produces a stable SHA-256 digest; an optional
Ed25519 signature binds that document and digest to a configured trust root.
Invalid or unknown-key signatures are rejected, and signed-only deployments
can fail closed with `--require-signature`. Entry-level `trust: trusted` remains
a separate execution decision so signature provenance cannot silently grant
process authority. Hosted fetch adds a separate HTTPS transport contract:
registry ID, owner, monotonic revision, issue/expiry timestamps, ETag, bounded
body, cancellation, and atomic local pinning are verified before the document
enters the local discovery path. The transport still does not provide a central
index or organization identity service.

Process sandboxing is a separate execution boundary rather than a permission
mode. `sandbox` owns backend discovery and argv construction; `tools`, hooks,
and the background runtime pass the same mode/network/root policy into it.
macOS and Linux select only detected native tools. On Windows, the optional
`windows-appcontainer-helper` backend is selected only after the helper is a
regular non-symlink file whose actual SHA-256 matches the explicit environment
claim and whose Ed25519 signature verifies against the dedicated
`security.windowsSandboxTrustRoots` domain. A valid signature authenticates the
published helper artifact, not arbitrary extensions, MCP servers, providers, or
Full Access. `required` fails closed when the contract is absent. Under ordinary
permissions, `network: deny` also requires native isolation, including in `auto` mode.
Combining that restriction with sandbox mode `off` blocks launch. With inherited
networking, `auto` can still run on the host and report degradation.
CoBun passes roots and the original process argv as separate arguments and
never assembles a shell command for the helper. The repository now includes a
source/CMake implementation under `native/windows-appcontainer-helper`; a
release still has to compile, review, sign and install the binary before the
contract can be selected. Its native gate performs a real AppContainer launch,
accepts disjoint roots only after the TypeScript boundary has canonicalized
them against explicit authorities, rejects relative executables, and treats
temporary ACL/profile cleanup failures as sandbox failures. Doctor identifies
the failing helper contract field instead of collapsing every condition into
one generic unavailable state.

Unrestricted Full Access is deliberately not a process-sandbox profile. Normal
foreground, background, verification, and project-hook commands disable the
optional native wrapper when the complete Full Access preset is active so the
runtime matches the UI's host-authority contract. Signed extension tools and
extension-owned hooks remain separate untrusted-code boundaries and therefore
still require native isolation even when the user grants CoBun Full Access.

## Configuration and runtime ownership

`config/ConfigLoader` composes a fresh draft per workspace. The loading modules
own bounded file reads, record merging, project trust, environment settings,
legacy migrations and host policy inputs. They cannot import credential stores
or extension execution. User YAML precedes saved profiles. Project YAML can
only narrow execution privileges unless the host or user explicitly trusts it.
Environment settings and pricing precede invocation overrides. Provider-specific
model variables apply to the selected provider. The generic gateway settings
include `COBUN_PROVIDER_TOTAL_TIMEOUT_MS` for the whole logical request.

An explicit policy path or a signature requirement makes a missing policy fatal.
Policy runs before extension activation and again on the resulting contributions.
Installation and activation validate the same capability declarations. Each extension
publishes hooks, servers and tools together after all contributions validate.
To sign an extension with Ed25519, sign canonical JSON of `{manifest, digest}` with
the parsed unsigned manifest and `hashExtensionSigningTree(root, manifestFile)`.
The signing digest binds the manifest path and other files. The registry stores a
separate digest of the entire installed tree including the signature (`sha256-v2`,
or `sha256-v1` for old registries). Extension hooks and process tools recheck that
digest before launch. Read-only tools receive no writable workspace roots.

Only the validated result receives live credentials. A supplied credential
resolver owns missing results too. Chat, completion and vector clients share
`model-providers/ProviderRuntime` and resolve secrets at request time. Cloning
or serializing a configuration drops its live key bindings. Pass the original
configuration to clients. On endpoint changes, enter a dedicated key. A failed
activation restores the previous live profile and compensates the saved change.

`ModelDiscovery` queries API endpoints. OAuth discovery and inference share the
same profile checks in `ProfileSession`. Both catalog paths normalize model IDs
and capabilities in `ModelCatalogEntries`. `RefreshCatalog` coalesces requests
per profile and discards results if the source or policy changes before completion.

`RuntimeSelection` restores compatible provider and model pairs for Task and Chat.
The model catalog filters discovered and fallback candidates using administrator
policy. Interactive `/config` edits are limited to menu settings. Dedicated
provider operations own credential changes. Task permission choices are matched
to the workspace identity in the user's private `.cobun/workspace-permissions`
directory. Legacy project state alone cannot grant Full Access. Selecting a mode
again records the user choice for that checkout.

`RuntimeScope` owns interactive host lifetimes. Register each resource immediately
after acquisition. A failed startup aborts pending work and drains releases in
reverse order, preserving both startup and cleanup errors. A local Chat server
also signals closure to release process hooks after a workspace handoff.

## One agent turn

1. `cli` validates command/config input and opens one interaction adapter.
2. `core/AgentLoop` consumes the durable queue at a safe boundary and asks
   `context-engine` for a hard-budget context pack.
3. `model-providers` resolves model-family semantics independently from the
   configured wire protocol, then canonicalizes normalized messages and tools
   at the selected transport boundary. One official DeepSeek product boundary
   owns isolated Chat, Responses, and Anthropic adapters; `auto` uses Chat
   unless a schema-constrained response benefits from Responses, while
   Anthropic is an explicit choice. Both compatible transports use the shared
   recursive tool/schema canonicalizer, so equivalent inputs produce the same
   capability view and cache-stable bytes. A DeepSeek model on TokenDance or
   another OpenAI/Anthropic-compatible gateway receives DeepSeek semantics but
   retains the gateway's exact model ID and wire contract. Legacy official
   `openai-compatible` profiles are upgraded at composition time.
   The [provider transport](../packages/model-providers/README.md) owns deadlines,
   cancellation, HTTP delivery evidence and SSE framing. Protocol readers validate
   their own terminal events. The agent owns retry admission and settles usage
   through the session ledger, including receipts from interrupted responses.
4. Every tool call passes `permissions`; filesystem targets are resolved inside
   the workspace before `tools` or `sandbox` can mutate state.
   Version 2 tool contracts add explicit read-only, idempotency, concurrency,
   cancellation, timeout, and output-schema semantics. Legacy and partially
   declared tools remain exclusive. A batch overlaps only when every call has
   validated input, automatic read permission, an explicit parallel contract,
   and no applicable lifecycle hook. Up to four reads run concurrently. A free
   slot admits the next call in provider order after the preceding result is
   recorded. Cancellation, a result-recording exception, or a timeout with an
   unsettled execution stops new admissions. Started reads retain their
   execution leases until they settle. Serial and parallel tools commit results
   before publishing diagnostics. Recovery fills gaps in a partial tool reply
   in provider order, preserving completed results and the original message ID.
5. Structured, redacted events feed TUI and WebUI. Tool output sent back to the
   model is separately bounded; failed commands retain a compact stderr/stdout
   diagnosis instead of collapsing to an exit code.
6. `session` persists the recoverable state. History uses an atomic snapshot
   plus a fsynced tail journal and periodically compacts back to a snapshot.
7. Verification contracts run before a successful modified task or commit is
   reported.
8. Every initialized run returns one structured receipt with relative changed
   paths, verification state, plan progress, usage, and cost availability. The
   receipt is also carried by `agent_completed` for JSONL and UI consumers.

The initial task is persisted as the new Session's durable goal before provider
work begins. Resume prompts restore history without overwriting that objective.

## Agent project and capability scaffolding

`workspace/src/VerificationCandidates.ts` reads bounded, well-known manifests
and infers candidate commands without executing project scripts.
`cli/src/runtime/ProjectScaffolder.ts` consumes those candidates for `cobun init`.
It creates a disabled-by-default verification contract and starter workflows
using exclusive file creation inside the canonical workspace.

`cli/runtime/CapabilityScaffolder.ts` owns WebUI-created Skills and workflows.
Names and fields cross a Zod boundary; Skill bundles are assembled in a private
staging directory and atomically renamed into visibility. Workflows use an
exclusive final write. Both paths reject traversal, symbolic-link escapes, and
existing targets.

`config/AgentProfiles.ts` owns user/project Agent Profile discovery and
resolution. It parses bounded YAML/JSON manifests, applies deterministic
first-directory-wins precedence, rejects duplicate or unsafe files, and checks
provider/model/permission/iteration requests against managed policy before a
profile reaches `AgentLoop` or `Orchestrator`. Tool allow/deny lists are
enforced at the final tool-definition boundary, after global feature flags and
before prompt construction.

## Trust boundaries

| Boundary                        | Required invariant                                                                                                                                                                                                 | Primary owners                            |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------- |
| Configuration and credentials   | Zod validation, encrypted/native storage, corruption fails closed, no plaintext diagnostics                                                                                                                        | `config`, `shared/redaction.ts`           |
| Administrator policy provenance | Optional signed policy bundles bind canonical policy bytes, owner/id/revision and expiry to a dedicated Ed25519 trust domain; signature acceptance never creates organization identity                             | `config`, `shared/canonicalJson.ts`       |
| ACP registry provenance         | Dedicated `acpRegistryTrustRoots`, canonical digest/signature verification, signed-only policy, and separate entry execution trust                                                                                 | `acp`, `config`, `cli`                    |
| Extension executable hooks      | Integrity-matched, explicitly trusted manifest hooks carry extension provenance and run from a read-only extension root in a required native sandbox with network denied; managed policy can remove them           | `config`, `cli`, `core`, `sandbox`        |
| Native process isolation        | Backend capability is detected without optimistic claims; Windows requires a separately signed helper contract, and root/network policy is carried as structured argv with required-mode fail-closed behavior      | `sandbox`, `tools`, `core`, `cli`         |
| Daemon identity and audit       | Static local principals or optional verified RS256/JWKS identities; bounded fsynced hash-chain audit with configurable fail-closed mode                                                                            | `daemon`, `config`, `shared`              |
| Fleet/offload ownership         | Signed job envelope, idempotent job IDs, worker lease/heartbeat, stale recovery, bounded retry, explicit patch owner/base revision/digest, bounded authenticated HTTP transport, and injected persistence boundary | `daemon`, hosted adapter                  |
| Workspace child process         | Normal modes remove credential-bearing entries; explicit Full Access inherits a detached copy of the process environment                                                                                           | `shared/childProcess.ts`, `tools`, `core` |
| Filesystem mutation             | Normal modes enforce canonical workspace/protected-path policy; explicit Full Access resolves against host-account authority                                                                                       | `tools`, `permissions`, `sandbox`         |
| Provider HTTP/SSE               | Bounded bodies/frames, schema validation, abort and timeout propagation, sanitized errors                                                                                                                          | `model-providers`                         |
| UI event stream                 | Serializable allowlisted events, opaque WebUI capability token, no raw secret/tool payload leakage                                                                                                                 | `core/events`, `cli/runtime/webui`        |
| Local persistence               | Private permissions, bounded reads, atomic replacement, recoverable journal/snapshot formats                                                                                                                       | `session`, `shared`                       |
| Release                         | Immutable action revisions, clean exact tag, verified tarball, provenance, SBOM, registry reinstall check                                                                                                          | `.github/workflows`, release checklist    |

## Retrieval and context

`LanguageParser.ts` is the only language dispatch point. TypeScript/JavaScript
use the compiler frontend, Python has a declaration-aware parser, and Go,
Rust, Java, C#, C/C++, and SQL use conservative declaration extraction. Text
formats can participate in lexical/vector retrieval without inventing symbols.
Configuration formats are deliberately excluded from the default glob because
they commonly contain credentials.

`SymbolIndexer` publishes symbols and BM25 before requesting missing vectors.
Vector enrichment reads the published chunks and holds a separate cross-process
lease during provider calls. It can publish only while the source generation
and checkout are current. Tasks that requested retrieval wait for lexical changes to settle.
Each background pass has at most eight batches with up to three seconds per
request. Subsequent retrievals can fill the remaining batches. Cached vectors are bound
to the selected embedding provider, endpoint, and model. While that profile
changes, lexical results remain usable and mismatched vectors are skipped.
A failed embedding batch leaves a retry marker on its files. Later refreshes
retry those files after a cooldown even if their content is unchanged.
Embedding responses must map one vector to each input in a batch. Foreground
semantic queries have a one-second budget before they fall back to BM25.
Turn cancellation and workspace disposal release their background requests.
The last caller's departure cancels in-flight transport.
Each lexical snapshot records its repository landmark ordering and the package
names used to resolve local imports. Refreshes check only manifests that contain
indexed source files and reuse the ordering when imports and package names are
unchanged. The task prompt receives the map once through the budgeted retrieval
section. Index version 3 rebuilds earlier generations on the next lexical
refresh to apply source redaction before storing or embedding new chunks.
Automatic reference excerpts use the code chunks from that same generation.
The explicit symbol-reference tool reads the current workspace files so it can
see changes between publications. Both use literal matching at Unicode
identifier boundaries and keep the original source line numbers.
BM25 keeps term-to-document postings and updates corpus statistics when a
document is added, moved or removed. Both search stores track documents by
file and ID. Each ranker retains only the requested number of scored hits.
Vector search reuses document norms while preserving exact cosine ranking.
Search stores share the persisted chunk format in `search/ChunkFormat.ts`.
Each completed generation records the source and package manifest fingerprints
alongside the filesystem identities of its search artifacts. An unchanged
checkout can reuse that generation without staging or opening the search
payloads. An altered artifact forces a verified rebuild. Older generations
gain a receipt after validation through the normal publication path.
Git branch names and
detached commit IDs identify separate disk caches. Existing branch indexes in
the older naming scheme are rebuilt on demand. A checkout change
invalidates the in-memory snapshot and prevents the old scan from publishing
across the switch. Repository maps and search results share one generation. Each Git generation
records its checkout, including changes to the active ref from a commit, merge,
or reset. A reader waits for a matching generation after such changes. The
indexer can reuse the preceding generation as input for incremental refresh.
Subdirectory workspaces discover their nearest Git checkout while keeping
their own index paths. Symbol and reference tools reject results spanning a
checkout change, and Web UI file completions invalidate immediately on checkout.

The reverse import map uses the same symbol snapshot and module resolver as
file ranking. Exact, unambiguous identifiers can anchor a definition and its
direct dependencies. A named source file can bring in direct callers and tests up to
three imports away, even when a query has no lexical matches. Each hop passes
the active path policy. These links suggest where to verify a change and never
authorize a tool call. Search results share the prompt budget across distinct
files before drawing more chunks from the same file.

[`ContextPackBuilder`](../packages/context-engine/README.md) resolves the active
configuration once. A policy change drops the previous snapshot and prevents
an earlier load from installing stale data. While diagnostics can show a stale
same-policy snapshot, prompt retrieval checks the workspace revision again
after the search. An explicit `@no-codebase` skips the scan.

`assembly/ContextFiles.ts` bounds read concurrency and deduplicates paths.
`assembly/ContextBudget.ts` reserves capacity for project guidance and explicit
Skills before optional sources, accounts for JSON escaping and checks the final
estimated size. An impossible metadata budget fails visibly. Automatic
retrieval separately caps search matches, symbol references, and the landmark
map, while explicit `@codebase` receives a larger bounded budget. Implicit Skill
activation needs two independent lexical signals unless the Skill name itself
is mentioned, so generic task vocabulary cannot pull unrelated procedures into
the model prefix.

## Parallel writer integration

An orchestration is single-use. Validate the complete dependency graph before
starting any writer. Timeout cancels the batch. After the bounded grace period
the scheduler can report failure while a child is still shutting down. Keep its
worktree until the callback and child disposal actually settle. A terminal run
closes outstanding child records in the same write. A failed integration never
triggers a second implementation attempt in the main workspace.

`ParallelWorkPlan` accepts a single workspace writer or two to four disjoint writers.
Both planner validation and scheduling use the same dependency ordering. Optional
`dependsOn` edges group the writers into stages. Missing prerequisites, cycles and
duplicate dependencies stop the plan before dispatch. The integration worktree snapshots
the user workspace once. Writers in a stage fork the same pinned commit. Each isolated
writer must pass verification, produce a nonempty delta within its scopes and account for
every changed path in its receipt. A frozen Git revision must still match the
verified workspace digest. An outstanding deliverable prevents handoff.

With automatic repair enabled, one existing repair attempt can be reserved for
a new writer in the failing worktree. A failed verification with settled usage
and a remaining allocation is eligible. Completed siblings stay in place.
Cancellation, unknown cost, unsettled tools and a failed second attempt stop
the batch. This recovery lives within one orchestration process.

The integration branch records a checkpoint between stages. Downstream worktrees inherit
that checkpoint without adding upstream changes to their own deltas.

The parent pins the trusted verification contract before planning.
`IntegrationReview` checks the full worktree delta including intermediate
commits, runs the contract under the current command policy and confirms the
reviewed revision, including required outputs. Without a contract, explicitly
configured project tests can run when automatic repair and project trust are
enabled. The parent and child share the project command executor.
A conflict preserves writer state. All patches in a stage apply together.
A changed destination branch, moved HEAD or unfinished Git operation stops
promotion. Cleanup never aborts the user's merge.
No failure after dispatch can fall back to a second implementation in the main workspace.
Worktree ID collisions preserve the existing directory. The original merge baseline stays
fixed throughout, including when the user has uncommitted changes.

## Review neighborhoods

| If this changes             | Review together                                                                                                                      |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Agent tool/history protocol | `AgentLoop`, `ParallelToolBatchExecutor`, `StepRunner`, tool contracts, provider mappers, session schemas, WebUI/TUI event consumers |
| DeepSeek V4 profile         | `DeepSeekV4`, Responses/OpenAI adapters, catalog, diagnostics, benchmark workflow                                                    |
| Compatible provider wire    | `openai-compatible`, `anthropic-compatible`, canonical request and transport helpers                                                 |
| Credential handling         | storage backend, redaction registry, child-process environment, diagnostic/event tests                                               |
| Session format              | schema, snapshot/journal recovery, backup/export, resume and delete flows                                                            |
| Context index               | language parser, ignore rules, vector/BM25 persistence, token fitting, retrieval tests                                               |
| Parallel writer plan        | ownership normalization, scheduler cancellation, worktrees, integration and review merge                                             |
| WebUI behavior              | typed client fragment, page copy, responsive styles, keyboard/focus behavior, Playwright                                             |
| Review publication          | review artifact schema, SARIF export, GitHub Checks/comments/dispatch adapters, token redaction, CLI smoke                           |
| CUMCM Skill                 | `SKILL.md`, referenced rules, templates, validator/finalizer, deterministic workflow eval                                            |
| Release workflow            | package contents, notices, audit, smoke install, provenance, SBOM and rollback notes                                                 |

## Generated and runtime data

`dist/`, `coverage/`, `test-results/`, `node_modules/`, temporary worktrees, and
project/user `.cobun/` directories are outputs, not source modules. Never patch
them to implement behavior. A source change should be reviewable through its
owning module, colocated tests, and the relevant documentation or workflow.
