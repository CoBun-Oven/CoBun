# Security & Architecture Audit Matrix

## 1. Input, Path & Credential Boundaries

- **External schemas**: Are IPC payloads, HTTP params/bodies, and disk snapshots validated with strict schemas before use?
- **Filesystem containment**: Are paths resolved canonically and checked against workspace roots, symlinks, hardlinks, and protected dotfiles (`.env`, `.git`, credentials)?
- **Execution & rendering**: Are shell arguments passed as arrays without shell interpolation? Is untrusted text rendered via safe DOM APIs (`textContent`) and restricted CSP/origins?
- **Secrets**: Are API keys, bearer tokens, and OAuth fragments stripped from logs, URLs, error traces, and exported artifacts?

## 2. Concurrency, Cancellation & Resource Lifecycle

- **Stale async completions**: If a session switches, a turn is cancelled, or a view closes mid-request, can an in-flight promise overwrite newer state?
- **Bounded resources**: Are caches, queues, diagnostic buffers, child processes, file descriptors, and observers bounded and cleaned up on both normal exit and error paths?
- **Atomic persistence**: Are critical local state writes atomic or lock-coordinated so concurrent workers cannot corrupt state?
