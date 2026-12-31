---
name: security-architecture-review
description: Audit diffs, pull requests, and modules for security boundaries, injection and traversal vectors, concurrency races, resource leaks, and architectural regressions. Use for 安全审计、架构审查、PR 深度审查、security audit、threat modeling、permission boundary review、or concurrency bug hunting.
---

# Security & Architecture Review

Perform a high-signal, zero-noise engineering audit focused on real exploitability, state invariants, and failure recovery.

## Workflow

1. **Map trust boundaries and entry points**: Trace every external input crossing into the changed code — HTTP routes, IPC messages, CLI flags, file paths, URLs, environment variables, model tool arguments, and persisted state.
2. **Audit against critical classes of defects**: Read [references/audit-matrix.md](references/audit-matrix.md) via `skill://security-architecture-review/references/audit-matrix.md` and evaluate each applicable category:
   - Schema validation, path canonicalization (`realpath` / symlink escapes), command & DOM injection, and secret redaction.
   - Async lifecycle hazards: stale callbacks after cancellation/navigation, TOCTOU races, lock starvation, and uncleaned timers/listeners/processes.
   - Architectural layering: dependency direction, constructor purity, bounded memory/disk growth, and backwards compatibility.
3. **Verify claims against code**: Trace callers and callees before reporting an issue. Discard stylistic nitpicks already enforced by formatters/linters unless they mask a real bug.
4. **Report actionable findings**:
   - Order findings by severity (`Critical`, `High`, `Medium`, `Low`).
   - For each finding, provide exact `file:line` location, concrete trigger/attack scenario, impact, and a minimal safe fix.
   - State residual risks and any verification gaps clearly at the end. Do not modify files during a review unless explicitly asked to apply fixes.
