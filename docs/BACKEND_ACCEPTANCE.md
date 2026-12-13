# Backend acceptance

Run `pnpm verify:backend` from the repository root. The command runs the
standard repository checks with coverage thresholds, CLI smoke tests, runtime budgets and ten rounds of
offline project replays. It does not opt into paid evaluations. For a shorter
feedback loop during development use `pnpm test:harness:offline`.

## Evidence required for a backend change

| Area               | Acceptance check                                                                                                     | Failure condition                                                                                                   |
| ------------------ | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Architecture       | Check workspace dependencies, package boundaries, docs, formatting, lint, builds and source types with `pnpm verify` | A new dependency cycle, boundary violation or failed check                                                          |
| Task completion    | Run an execution plan, interrupt it, reopen the instruction, then start an unrelated request                         | A missing step or promised file silently succeeds, a proposal triggers work, or the next task inherits the old plan |
| Cross-file context | Retrieve a repeated call alongside another symbol and a test within three references                                 | Duplicate calls crowd out the test or another symbol, excluded paths or credentials appear                          |
| Context and memory | Steer a task after a failed check and after history compaction. Disable project memory and inspect provider input    | Steering loses the original goal, repair counts reset or generated preference blocks reappear                       |
| Verification       | Replay a deliberately failing assertion and a change to a protected verifier                                         | Repairs skip the check, stale evidence authorizes success or the changed verifier is trusted                        |
| Multiple agents    | Use isolated writers and independent reviewers. Change a file during review and reject a finding with evidence       | Ownership escapes, stale approval succeeds or the repair prompt loses the original constraints or findings          |
| Cost and recovery  | Pin the model, exercise provider fallback and resume a two-file ledger with the same instruction                     | The model lock changes, spending resets, plan requirements disappear or the independent totals disagree             |
| Runtime lifetime   | Run `pnpm eval:soak 10` and retain each sample                                                                       | Any replay fails or a tracked class retains instances above baseline after cleanup                                  |

The [evaluation guide](../evals/README.md) describes selections, reports,
retries, per-task limits and opt-in Flash trials. Use
`pnpm test:coverage:critical` for coverage thresholds. Record the revision,
dirty state, operating system, Node version, failures, retries and skips with
the results. Compare like-for-like task definitions and model selections.
Report actual costs separately from local estimates and scripted runs.

## Evidence that requires separate runs

- Run unseen tasks with independent acceptance checks before estimating model
  success rates. Include unsuccessful trials in the denominator.
- For extended operation, measure wall time, memory, file descriptors, worker
  processes and session storage during a sustained workload. Include forced
  stops, network interruptions, restarts and cancellation during writes.
  A short repeated run only checks the measured lifetimes.
- Exercise each supported platform and Node version in CI. Check the packaged
  CLI from a clean installation. Follow the
  [release checklist](COMMERCIAL_RELEASE_CHECKLIST.md) for native Safari,
  platform and provider checks before release.

A passing run applies to the tested revision, tasks and environments. Keep
missing evidence visible when recording release decisions.
