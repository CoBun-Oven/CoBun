# Session persistence

The session package serves both interactive tasks and local chat. The public
entry points remain `SessionManager` for an active task and `SessionStore` for
operations by ID. A store has one workspace root and one ownership registry.
Constructors perform no I/O.

| Owner                                               | Responsibility                                                                                             |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `SessionManager.ts`                                 | Activate or detach a session, hold its task writer lease, and publish detached metadata to callers.        |
| `SessionStore.ts`                                   | Compose repositories, expose the existing public operations, and invalidate caches on deletion.            |
| `storage/SessionStorage.ts`                         | Resolve workspace paths at access time and bind database access to the writer.                             |
| `storage/SessionCatalog.ts`                         | Publish new sessions and forks, enumerate sessions, and merge metadata or usage fields under ownership.    |
| `history/SessionHistory.ts`                         | Commit and replay history, recover streaming replies, and invalidate transcript projections.               |
| `runs/SessionRunState.ts`                           | Persist run and plan snapshots and serialize read-modify-write transitions.                                |
| `runs/SessionRecovery.ts`                           | Repair interrupted tool exchanges, reconcile accepted inputs, reset plan items, and mark interrupted runs. |
| `audit/SessionAudit.ts` and `audit/SessionTrace.ts` | Persist local evidence and project a redacted export and metrics from the same event list.                 |

The root also contains public schemas, project discovery and retention policy.
`storage/` owns filesystem layout, snapshot replacement, publication and writer
locks. `history/` owns message storage and projections. `runs/` owns execution
state, input queues, turn receipts, background tasks and instruction changes.
`audit/` owns redaction, evidence and support exports.

## Writer rules

Acquire the session writer before modifying files. The task runtime retains
its lease across steps. Short mutations reuse the existing lease or acquire a
temporary one. An open streaming reply or background journal is bound to the
specific lease that created it. Reopening the same ID creates a new lease.
Queue and instruction database handles acquire ownership again on each mutation.
SQLite still owns the transaction for a queue update and its submission receipt.

Use `updateMetadata` for display and lifecycle edits and `updateUsage` for
accounting. Both merge against the current snapshot under the writer lease.
Use full snapshot replacement only when the caller owns the entire read and
write operation. Listing and read-only transcript access must work alongside
an active writer.

## Recovery protocol

1. Acquire the destination writer while retaining the previous active session.
   Read the run, plan and queue before applying repairs.
2. Recover complete streaming frames for the last committed parent. Save
   history before removing the reply journal.
3. Reconcile missing tool results without running the tools. Remove only queue
   entries whose IDs already occur in accepted user messages.
4. Reset interrupted plan items and publish the interrupted run marker last.
   Publish the active session to the caller after successful recovery.

Recovery spans files and SQLite transactions. Each repair must be safe to
repeat after a process exit between operations. A history delta depends on
every preceding delta. Replay ends at the first malformed record. After an
external change or restart, the next writer checkpoints the validated prefix
and atomically rotates the journal. A future schema version blocks replacement.
Audit rows are independent, so malformed or foreign rows can be skipped.

Run `pnpm test packages/session/src/` for the session suite and `pnpm verify`
for all consumers. The architecture check prevents repositories from importing
the public facades or package barrel.
