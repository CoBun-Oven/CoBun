# `@cobun-oven/daemon`

The daemon package owns CoBun's authenticated, durable task-control protocol.
It is intentionally independent from the CLI and WebUI so a future desktop,
editor, or remote client can use the same lifecycle contract.

The default listener is loopback-only and requires a bearer token. Non-loopback
listeners require TLS and an explicit caller opt-in. Task records and bounded
event journals are private, schema-validated, resumable, and never treat a
dead daemon process as a successful task. Hosts may provide scoped principals
(`read`, `submit`, `control`, `admin`) for desktop/editor integrations; the
legacy token-file principal remains a full local-admin capability.

For deployments that already own an identity provider, `JwtDaemonAuthenticator`
verifies short-lived RS256 bearer tokens against an administrator-supplied
offline JWKS, issuer, audience, scope/role mapping, and clock-skew policy. The
CLI exposes this as `daemon start --jwks <file> --issuer <url> --audience <id>`.
It is an identity verification adapter, not an OAuth login or hosted SSO
service; key rotation and IdP lifecycle remain deployment responsibilities.

## Lifecycle

The v1 API exposes authenticated health, task submission/list/inspection,
bounded SSE event replay, cancellation, explicit resume, terminal-record
removal, and shutdown. The CLI maps these to:

```text
cobun daemon start|status|submit|tasks|inspect|events|cancel|resume|remove|stop
```

Non-CLI hosts should use the exported `DaemonClient` instead of reimplementing
HTTP or SSE parsing. It validates every response against the v1 schemas,
bounds response/frame size, supports replay and follow callbacks, and keeps
the bearer token out of diagnostics.

The CLI exposes the same remote boundary for operational handoff:
`cobun daemon status|submit|tasks|inspect|events|cancel|resume|remove|stop
--url https://host:port --token-env COBUN_DAEMON_TOKEN`. `start` remains a
local lifecycle operation. Plain HTTP is accepted only for loopback, while
non-loopback clients must use HTTPS; the token is never accepted as a command
line argument or printed in results. Remote `submit` requires an explicit
`--cwd` because a client-side absolute path cannot safely be assumed to exist
on the daemon host.

Clients retrying a submission can send an `idempotencyKey` in the v1 task body
or use `daemon submit --idempotency-key <key>`. Choose one key per intended task
and reuse it if the response is lost. Keys accept 1–128 letters, digits, dots,
underscores, colons or hyphens. While the record is retained, the same caller,
workspace, prompt and options return its current task and attempt, including
after a daemon restart. Replays include `replayed: true` and return HTTP 202
for queued or running work and 200 for a settled attempt. Changing the request
under a retained key returns HTTP 409. Explicit removal retires the task ID.
Submitting again after removal gets a new ID. Unkeyed submissions remain independent.

The typed client generates a fresh key for each new submission unless the
caller supplies one. Generated keys travel in the `Idempotency-Key` header,
which keeps the original request body compatible with older v1 daemons.
Current daemons retain that key and expose `POST /v1/task-receipts` for an
authenticated lookup using the same workspace, prompt, run options and key.
After an interrupted response the client checks this receipt for up to
2.5 seconds. A confirmed pre-admission `storage_busy` response can retry
the original request using the same key. A persistence error after a
publication attempt returns `admission_unconfirmed` and triggers a receipt check.
If admission remains uncertain,
the client returns `submission_unconfirmed` with the recovery key.
Use `daemon submit --receipt-only --idempotency-key <key>` with the
original prompt and options to check again without starting a task.

A daemon claims queued work with a lease and renews it with heartbeats. Each
attempt must present its current lease to publish events or finish. A SQLite
writer lock serializes record transitions across daemon processes. A separate
task-specific lock keeps the current runner and its managed child supervisors
in the same execution generation until they exit.

Live daemons discover tasks committed by peers through storage notifications
and periodic reconciliation. Each host checks its configured workspace roots
before claiming a task. During brief storage failures the scheduler backs off
and resumes from the durable queue. Transition lock contention returns HTTP 503.
The runner keeps its lease while retrying a completed outcome for up to five
seconds. Graceful shutdown allows up to two seconds for active work and requests
to drain, preserving any outcome the runner already returned.

Clients can bind a cancel or resume request to the attempt shown in its receipt
with `{"expectedAttempt": 1}` or CLI `--attempt 1`. Reuse the observed number
when retrying. If the task has advanced, the server returns HTTP 409 and preserves
the newer attempt. An empty request targets the attempt observed by the server
when it begins handling the operation.

Cancellation revokes the lease and initiates process shutdown. An explicit
resume queues a new attempt. It can start once the old execution drains, and
other queued tasks can run in the meantime. If the daemon exits unexpectedly,
its task becomes `orphaned` when the lease expires. The managed CLI reserves a session and instruction ID before writing the prompt.
It confirms the binding before starting hooks or calling the model. An explicit retry
finishes a partial reservation and continues the same instruction, including when
the daemon missed the first CLI event. A completed run returns its recorded completion
without starting another model turn. If the session has since moved to a different
instruction, the retry reports a conflict. Older records without an instruction
binding use the original prompt. Inspect partial work after an interrupted external
operation. Terminal records
remain inspectable until an authenticated caller selects one with `remove`.

All bodies, records, prompts, errors, task catalogs, events, and client counts
are bounded. Event followers receive keepalives; slow or excessive followers
are disconnected instead of creating unbounded memory pressure. Token creation
is exclusive and atomic, metadata is schema-validated, journal symlinks are
rejected, and task workspaces must resolve beneath an allowed root.

A follower acknowledges each event after its callback finishes. On a transport
interruption the client reconnects from that sequence, with up to three retries
without progress. The server also accepts the SSE `Last-Event-ID` header. Current
servers advertise `X-CoBun-Event-End: 1` and close completed responses with a
comment frame. Older v1 servers use a clean EOF. Reaching a retention limit
sets `eventsTruncated` on the task. A reader receives the retained prefix followed
by `resync_required` and can inspect the task for its current state. An unexpected
event write failure stops the runner and records a failed attempt when storage
can accept the terminal state.

Hosts may attach `DaemonAuditLog` to persist a bounded, fsynced JSONL audit
chain. Each record binds principal, authentication method, action, outcome,
request/task identifiers, redacted metadata, and a SHA-256 predecessor digest.
A process-owned lock serializes writers sharing the same log. A separate
`.head.json` checkpoint retains the acknowledged chain tip and the bytes of an
in-flight append. Recovery can adopt a complete staged line or discard its
matching partial tail. Changes to acknowledged entries and tails that fail to
match the staged bytes stop writes. Preserve the checkpoint with the JSONL
file when copying a live installation. Existing version 1 JSONL files are
verified and adopted before the first new write.

Normal appends reuse the verified checkpoint while the file revision
matches. Startup and explicit audit reads verify the chain from the beginning.
`requireAudit` makes the server refuse work when the sink is absent or an
audit entry cannot be recorded. The log is a local tamper-evident export
primitive. Central audit retention remains deployment-owned.

`FleetCoordinator` and `FleetProtocol` provide the provider-neutral offload
contract: signed job envelopes, worker leases, stale-worker recovery, bounded
retry, explicit patch ownership, result digests, cancellation, and durable
persistence injection. The persistence port runs a transition against the
current snapshot and commits its changes atomically. Custom adapters implement
`FleetCoordinatorPersistence.transact()`; the provided `FleetFilePersistence`
uses a process-owned SQLite lock around its existing version 1 JSON snapshot.
Stop older coordinators before upgrading hosts that share that file.
An expired batch is recovered in one commit, and a busy store returns HTTP 503
with `storage_busy` before applying the operation. Read, list, and submission
replies show the worker and expiry. Existing Fleet clients that require a
lease ID on read responses should upgrade together with the server. The
assigned worker receives its lease ID on claim and renewal.
`FleetHttpClient.claim()` sends a fresh `Idempotency-Key` for each claim unless
the worker passes its own key for that operation. The server binds the key to
the authenticated principal and worker. An interrupted claim is reconciled by
a receipt lookup that can return the original lease while it is live. A key
from an expired, canceled, or completed claim cannot acquire more work.
Empty claims return 204 and create no receipt.

Completion commits a receipt with the result in the same transaction. A
worker can recover the result using the original job, lease, and exact
completion payload. After an interrupted response the client only looks up
the receipt. It reports `FleetReceiptUnconfirmed` if it cannot establish the
outcome. Custom storage adapters preserve the receipt fields in
`FleetStoredJob`. Existing records without those fields remain readable.

`FleetHttpClient.listPage()` reads jobs in descending creation order and
returns a `nextCursor` when the response reaches its job count or byte limit.
`list()` follows those pages up to the requested count. A change to a job's
state does not change its position. Pages read current state, and jobs
inserted ahead of a cursor appear on a fresh first page. Raw requests without a
cursor retain the recent-update order and return the prefix that fits.

The local snapshot reserves space for each queued or leased job's lease,
retries, and a minimal completion with its receipt. Admissions that would
exceed the budget return HTTP 507 with `storage_capacity`. Full version 1
snapshots remain readable and can retire accepted work while their
previously allocated capacity is above the new admission budget.

`FleetHttpServer` and `FleetHttpClient` provide the
typed transport boundary for a local or hosted adapter: signed submission with
idempotent job IDs, read/submit/worker/control/admin scopes, bounded JSON,
HTTPS-or-loopback policy, lease/heartbeat/complete/cancel endpoints, optional
worker-principal `workerIds` binding, and optional fail-closed hash-chain audit.
Concurrent calls to `FleetHttpServer.start()` share the listening address, and
the same server object can start again after a stop or a bind failure.
Shutdown stops new submissions and claims immediately, with up to two seconds
for existing requests to finish. In-flight completions, renewals, cancellations
and receipt reads can finish during that window. Authenticators receive a
cancellation signal, and an authentication attempt is bounded to five seconds.
Hosted deployments should enable `requireWorkerBinding` unless their external
authenticator enforces an equivalent worker identity constraint. The transport
never transfers workspace bytes or grants execution trust; deployment owners
still provide storage, patch transfer, tenancy, key rotation, and rollback
policy.
