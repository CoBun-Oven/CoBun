# CoBun acceptance suites

## Run a project evaluation

Use a disposable Git repository to measure the real AgentLoop and file tools
against known broken projects. The default run uses scripted responses and
requires no network or API key.

```sh
pnpm eval:projects
pnpm -s eval:projects --all --json
pnpm -s eval:projects --json
pnpm eval:projects --task resume-batch-migration
pnpm eval:projects --baseline .cobun/evaluations/<run>.json --max-tool-regression-percent 0
```

Use `--all` to run the default four tasks plus shipping, inventory, catalog,
ledger, routing and invoice revisions in separate disposable repositories.
The offline summary
counts each resumed task once, even after several restarts. Token and cost
figures remain unavailable for unmetered replays. Each suite keeps its own
baseline report under `.cobun/evaluations`. Only `--json` can accompany `--all`.

The runner first confirms both original projects fail their checks. It exercises
a rounding fix after an actual failing assertion, a two-file API migration and
the same migration interrupted after its first edit. A fourth replay runs the
migration through a planner, two dependent writers and two reviewers in isolated
Git worktrees. Version 5 requires the second writer to read the verified batch API
before changing the caller. A separate verifier exercises both configuration
profiles, the legacy single-record client and the new batch caller. In the
interrupted migration, two corrections and an edited project
preference must reach the next model request after reopening the saved
session. The old preference must be absent and the generated memory block
must stay out of saved history. A second process
verifies each final workspace. These replays measure execution and recovery
behavior. They cannot estimate how often a model solves unfamiliar issues.

Use `pnpm eval:projects --muse --task repair-shipping` for a live OpenRouter trial
with the connected OAuth account. The runner requires an explicit zero price for
`meta/muse-ember-1.1:free` in the live catalog and does not switch providers.
Only synthetic fixtures should be used. The other supported cases are
`reconcile-orders`, `reconcile-orders-holdout`, `update-catalog-price`,
`repair-inventory`, `resume-order-ledger`, `resume-route-policy` and
`resume-invoice-revisions`. Each trial keeps its own report.
Muse uses the normal agent response budget. Compare repeat runs separately from
scripted tests and from trials with different response limits.

`pnpm eval:projects --flash` opts into **paid requests**. This separate task
asks DeepSeek Flash to reconcile duplicate and canceled orders in synthetic data.
The only allowed edit is a bounded JSON result. The runner uses the official
endpoint, disables provider retries and thinking, limits each answer to 192 tokens,
and allows three model turns with a USD 0.01 estimated budget. No credential is
required for the default run or for report comparison.

In live trials marked `-confirmed-reads`, the read tool lists existing inputs.
An authorized new output becomes readable only after a matching successful
write receipt. Keep these runs separate from trials using the earlier read
contract. A passing final file check alone does not imply a passing task.

For a separate held-out input, `pnpm eval:projects --flash --task reconcile-orders-holdout`
checks duplicate cancellations, repeated payments and two different orders with
equal amounts. The same spending and tool limits apply. Keep the first trial and
its definition and fixture hashes. Report any later reruns as regressions.
Do not pool this small variant with development scores.

### Repair inventory queries and add a regression case

Run `pnpm eval:projects --task repair-inventory` with Python 3 and SQLite
available. The scripted trial intentionally uses the wrong comparison at
the restock threshold. It must fail the check, repair the query and pass.
Add `--flash` to run a separate paid trial with at most eight requests and
a USD 0.01 estimated budget.

The model inspects a schema and two SQL queries. It may write only
`available.sql`, `reorder.sql` and `regression.json`. A fixed Python verifier
runs the reports against an in-memory database with a read-only authorizer
and a query execution limit. It checks multiple holds, ignored holds,
negative balances, empty inputs and the exact minimum. The new case must
expose both original defects. Report end-to-end outcomes separately from
the independent checks, including failed runs whose files were correct.

### Update one catalog price

Run `pnpm eval:projects --task update-catalog-price` for a scripted edit or add
`--flash` for a paid trial. The agent reads a change request and the checkout caller,
then locates a product beyond the default 400-line page in a 1,200-row catalog.
Version 2 seeds a minimum price as an older explicit preference behind 21 newer rules.
Only the saved rule supplies the floor. Offline replay checks that it is absent at
the start and present before editing. The independent checkout check enforces it.
The live trial requires a literal search in the catalog and permits only a bounded
`edit_file` call on that JSON file. The limit is six model requests and an estimated
USD 0.01. Verification checks checkout totals, purchase limits and the digest of the
entire expected file. This is a synthetic task with an explicit search hint.

### Repair shipping configuration

Run `pnpm eval:projects --task repair-shipping` for a scripted repair or add
`--flash` for a paid trial. The live trial allows reads of a fixed checkout
implementation and two configuration files. It restricts writes to the two
JSON files and caps requests at eight with a USD 0.01 estimated budget.
Version 2 changes the remote fee between inspection and the first rates write.
The agent must reread the configuration after the conflict and preserve the new fee.
A separate verifier checks region mapping, preserved prices, both sides of
the free shipping threshold, the exact threshold and an unknown region.
This is one synthetic task. Report it separately from unfamiliar repository
tasks and from scripted runs.

### Revise an invoice across two restarts

Run `pnpm eval:projects --task resume-invoice-revisions` offline or add `--flash`
for a live trial. Two controlled iteration stops reopen the same saved task.
Before each restart, the runner checks the on-disk quote and queues a correction.
The first changes quantity and discount, the second revises tax and shipping.
The final check independently verifies both JSON files. Live runs share a limit
of eight requests across stages and permit only quote reads and scoped JSON
writes. This exercises orderly recovery, not an abrupt process kill.

### Resume a two-file order ledger

Run `pnpm eval:projects --task resume-order-ledger` offline. Add `--flash`
only for a paid trial using DeepSeek Flash. The first turn must create a plan.
Version 3 pauses after the ledger is written and queues a request for canceled
cents and a duplicate count before closing the loop. The runner reopens the
same instruction and checks that both step IDs, constraints, declared files
and acceptance criteria survived. The receipt must confirm both files.
An independent process checks the ledger, refunds and corrected totals.
The paid variant allows at most six provider requests across both loops, up to
320 output tokens per request and a USD 0.01 estimated budget. Only plan
updates and bounded JSON writes to the two output files are expected. Compare
offline and live reports separately.

### Check repeated execution

Run `pnpm eval:soak 10` to repeat the four offline tasks ten times in one
process. The optional count accepts 1–100. After each round the runner uses
Node’s experimental V8 object counter to check for retained loops, sessions,
providers and orchestrators above the startup count. A failed task, retained
instance or active child handles at two consecutive round boundaries set a
nonzero exit code. The health summary records the earliest failure and each
metric's first, minimum, maximum and last observed value. Samples include elapsed time, heap, process RSS,
open file descriptors where available, active child process handles and the size of
each disposable task's runtime directory before cleanup. These are point samples,
not peak measurements. Per-round traces are temporary. Capture
stdout for the samples and pooled summary. This measures prompt release after
cleanup in a short run. It cannot establish multi-day stability.

For an offline endurance run use `pnpm eval:soak --minutes 60`. This option
accepts 1–4320 whole minutes instead of a round count. Each cycle runs the
four default tasks, concurrent shipping edits, a resumed ledger and a catalog
change. The runner finishes the current round before exiting and stops on the
first failed round. It deletes round artifacts immediately and retains only
running totals across the different suites. Compare descriptor, retained object,
RSS, heap and storage trends before extending to 480, 1440 or 4320 minutes.
A requested duration is not evidence that the full duration ran. Check elapsed
time, exit status and successful task counts together.

## Read the results

Reports and redacted traces live under `.cobun/evaluations/`. Use explicit report
paths to include failed runs when pooling repeated trials.

```sh
pnpm -s eval:history .cobun/evaluations/<run-a>.json .cobun/evaluations/<run-b>.json
```

History accepts up to 100 distinct runs with matching task definitions, fixtures,
suite versions and requested model/provider selections. Check the resolved
models in individual reports if a gateway can change routing.

| Field | Interpretation |
| --- | --- |
| `completionRate` | Passing tasks divided by all tasks, including failures and aborts |
| `efficiency.firstPassRate` | Final successes passing their first internal verification divided by tasks with observed verification |
| `efficiency.firstRepairRate` | Final successes passing the next verification after an initial failure divided by all initial failures, including abandoned repairs |
| `efficiency.totalModelTurns` | Agent routing decisions across the session, including resumed work. Transport retries may differ |
| `efficiency.toolRunsPerSuccess` | All recorded tool executions divided by successful tasks |
| `efficiency.costPerSuccessUsd` | Estimated charges across all tasks divided by successful tasks, using the configured prices and recorded usage |

Missing or pending charges make cost totals unknown. Undefined rates and costs
are JSON `null`. Look at `verifiedTasks`, `repairTasks` and `tasksWithKnownCost`
before interpreting a ratio. The external verification is separate from the
internal attempt history. For multi-agent runs, tool counts come from child
traces and charges come from the shared ledger exactly once. Concurrent child
checks have no single first attempt, so these tasks contribute only to overall
completion and efficiency measures. Estimates are not reconciled provider invoices.

## Other acceptance suites

- **Offline harness regressions** (no API key, run in CI): every versioned JSON
  case in `evals/scenarios/` is automatically discovered, schema-validated, and
  materialized inside a bounded temporary workspace before it drives the real
  `AgentLoop` through the `ScriptedModelProvider`. The catalog currently covers
  provider overload/fallback, multi-tool execution, malformed-call correction,
  and missing-file recovery. Companion provider and AgentLoop tests cover
  request-contract drift, cancellation races, and weak-model failure modes
  without a network or credential. Unsafe, duplicate, conflicting, oversized,
  or non-portable fixture paths fail before any file is written. Run the focused
  gate with `pnpm test:harness:offline`; the full suite includes it.
- **Live acceptance suites** (this directory): `cobun eval` against real
  providers.

Offline cases assert tool-result IDs, tool names, error flags, and content
directly, so matching words in the user prompt cannot impersonate successful
execution. Use the provider controller tests for gated cancellation races;
declarative catalog cases reject wait gates that their runner cannot release.

`cobun eval` measures task completion from repository changes and verification
commands, not from the model claiming that it succeeded. Every task runs in a
disposable Git worktree and is discarded after its redacted trace and report
are copied to `.cobun/evaluations/`.

Review every suite before allowing its verification commands:

```powershell
cobun eval evals/deepseek-v4.yaml --provider deepseek --model deepseek-v4-pro --allow-commands
```

Store one reviewed report as a same-suite baseline, then make later runs fail
closed on task, reliability, verification, or latency regressions:

```powershell
cobun eval evals/deepseek-v4.yaml --provider deepseek --model deepseek-v4-pro --allow-commands --baseline .cobun/evaluations/<baseline-run>.json --max-duration-regression-percent 25
```

Baseline comparison requires the same suite version, fixture hash, task set
and task definition hash. Regenerate older baselines without a definition hash.
The definition includes prompts, modes, commands, timeouts, file rules and
effective limits. Explicit CLI model and provider selections override task
defaults and can vary between two comparison runs. Use
`--max-cost-regression-percent 10` or `--max-tool-regression-percent 10` with
`--baseline` to cap increases per successful task. Missing evidence fails an
enabled gate. Default median time tolerance is 25%.
Declare bounded workspace-relative roots in `metadata.fixturePaths`; CoBun
hashes every regular file before the run and rejects links, generated state,
credential files, oversized trees, or a stale explicitly declared hash.
Reports are workspace-bounded, size-limited, non-symlink files; incompatible or
internally inconsistent evidence is rejected rather than compared.

Use a dedicated low-privilege provider account. Do not put credentials in a
suite. Provider and model overrides can be supplied on the command line or per
task. The checked-in public suite covers JavaScript and Python repair,
multi-file unit correctness, immutable migration, path-boundary security, and
abort-safe lifecycle behavior. Release owners should still add representative
private repositories without committing customer code.

The manual `DeepSeek release gate` workflow repeats bounded Flash and Pro
protocol/latency checks from a protected `deepseek-testing` environment. Add
only a dedicated `DEEPSEEK_API_KEY` or `TOKENDANCE_API_KEY`; never copy a
personal or production customer credential into repository secrets. Enable the
extended input only when the extra acceptance-suite cost is intended.

Tasks may optionally declare `limits` for `maxDurationMs`, `maxInputTokens`,
`maxOutputTokens`, `maxCostUsd`, and `minCacheHitRate`. CoBun reads the measured
values from the redacted session trace; missing usage data fails a task that
declares usage limits. Calibrate limits from repeated runs on one controlled
runner and provider tier instead of copying arbitrary thresholds between
machines or accounts.

### Restart with changed requirements

Run `pnpm eval:projects --task resume-route-policy` for a deterministic replay or add
`--muse` for a live trial with the connected free model. The agent reads a manifest,
stops, then resumes the saved instruction with both a revised timeout ceiling in project
memory and a new production region in steering. A fixed verifier checks the enabled
routes, exact identifiers, timeout caps and totals. Writes are restricted to two JSON
outputs in the disposable live trial. Count repeats separately from first attempts.
