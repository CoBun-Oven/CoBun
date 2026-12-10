# CoBun architecture map

This map is the review-oriented view of CoBun: where state crosses a trust
boundary, which package owns each decision, and which adjacent files must be
reviewed together. The maintainer guide remains the detailed change handbook.

## Repository boundaries

| Location                         | Responsibility                                                                                                                   |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `packages/`                      | TypeScript runtime, protocols, user interfaces and the distributable CLI. Each package exposes its supported API at its root.    |
| `native/`                        | macOS browser and desktop hosts, plus the Windows AppContainer helper. Platform lifecycle and OS integration live with the host. |
| `editors/`                       | VS Code and Safari integration clients. Shared runtime behavior belongs to the package that implements it.                       |
| `scripts/`, `.github/workflows/` | Local build, verification and packaging commands, and their CI entry points.                                                     |
| `e2e/`, `evals/`                 | Browser workflows and task-level evaluation fixtures. Unit tests live beside the code they exercise.                             |
| `docs/`                          | Maintainer procedures, architecture decisions, user documentation and release guidance.                                          |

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
unknown geometry reserves the full image allowance. Actual provider usage is
authoritative. Projection is an estimate, not a provider billing limit.

`EditReviewTransaction` owns review choices and checkpoint identity. It reads
the actual file, preserves edits made while review was open, atomically applies
selected hunks through the sandbox's replacement primitive, and fails closed on
review errors. The loop then verifies the accepted contents and invalidates
verification evidence after any detected workspace mutation, including failures
and extension executions. This does not provide an OS-wide filesystem writer
lock; external edits still require conflict handling.

`StepRunner` retains execution leases after the caller stops waiting. Extension
processes resolve only after exit; Node permissions restrict declared filesystem
roots and child process creation while the native sandbox remains required.
Trusted host tools and external MCP servers are separate authority boundaries.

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
The browser event filter is a typed pure module;
the rest of the browser still uses the existing assembled-script architecture.
HTTP request Zod schemas live in `WebUiRequestSchemas.ts`, outside the runtime.

`session/src/history/SessionHistoryCache.ts` retains at most four histories and 8 MiB of
serialized payload per store. Snapshot, backup and journal metadata identify a
generation; replacements or writes invalidate it, and returned history is cloned.
Successful saves refresh the cache; failed writes leave it invalidated. This
avoids repeated disk reads and journal replay, not validation, cloning or prefix
comparison. It is not a cross-process writer lock or an exact heap-memory limit.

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
Task ownership is attempt-scoped: every claim receives a non-CLI lease token,
and heartbeat, event, and terminal transitions must present the current token.
Per-record exclusive locks serialize claims/resume/cancel/finish across daemon
processes, while a bounded stale-lock window permits crash recovery. A late
runner cannot finish or append to a newer attempt. A second daemon preserves a live lease. Expired leases become recoverable on inspection, scheduling or mutation. Event replay reads up to the byte offset committed with the task record. Older records use their committed line count until the next append.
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
Full Access. `required` fails closed when the contract is absent; `auto` keeps
the host execution path but reports degradation in tool metadata and doctor.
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
4. Every tool call passes `permissions`; filesystem targets are resolved inside
   the workspace before `tools` or `sandbox` can mutate state.
   Version 2 tool contracts add explicit read-only, idempotency, concurrency,
   cancellation, timeout, and output-schema semantics. Legacy and partially
   declared tools remain exclusive. A batch overlaps only when every call has
   validated input, automatic read permission, an explicit parallel contract,
   and no applicable lifecycle hook. Runtime concurrency is bounded to four,
   and results retain provider call order.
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

`SymbolIndexer` batches embedding and lexical persistence, bounds cache size,
and degrades to BM25 when embeddings are unavailable. `ContextPackBuilder`
bounds file fan-out and concurrency, then reduces excerpts, automatic Skills,
and metadata in a deterministic order. Explicitly requested Skills are never
silently discarded; an impossible hard budget fails visibly. Automatic
retrieval separately caps search matches, symbol references, and the landmark
map, while explicit `@codebase` receives a larger bounded budget. Implicit Skill
activation needs two independent lexical signals unless the Skill name itself
is mentioned, so generic task vocabulary cannot pull unrelated procedures into
the model prefix.

## Parallel writer integration

`ParallelWorkPlan` accepts one safe workspace writer or two to four independent
writers whose normalized scopes do not overlap. `Orchestrator` gives every
writer the same trusted baseline in a separate worktree and verifies its actual
changed paths against declared ownership. `WorktreeManager` applies each
binary-safe writer delta to a dedicated integration worktree. Reviewers inspect
that combined state; only an accepted integration is merged into the user's
workspace. A conflict resets the integration target and preserves writer state
when cleanup cannot be proven, while the main workspace and user-staged state
remain untouched.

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
