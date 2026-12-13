# CoBun Context Engine

`ContextPackBuilder.build(files, query, options)` assembles evidence for one instruction. Hosts should pass the active configuration, model budget and cancellation signal. Standalone callers can omit the configuration to load workspace defaults.

## Ownership

| Area              | Responsibility                                                                                                           |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `assembly/`       | Admit files, preserve order and read-only markings, and fit sources to a single estimated token limit.                   |
| `skills/`         | Discover catalogs, resolve explicit and automatic activation, and report diagnostics. Only discovery results are cached. |
| `search/`         | Store and rank chunks with BM25 and vectors. Share the persisted chunk format with reference extraction.                 |
| `indexing/`       | Select source files and package manifests, parse symbols, publish generations and enrich embeddings.                     |
| `retrieval/`      | Pin a snapshot, coordinate refreshes, resolve references and render evidence for a query.                                |
| `core/src/agent/` | Select the active instruction, manage model limits and compress conversation history.                                    |

Keep the dependency direction from retrieval to indexing to search. Both readers and writers can import search primitives. Assembly and Skills stay independent of the index lifecycle. The public package exports are defined in `src/index.ts`.

## Request and cache behavior

- File admission checks workspace containment and protected paths. Up to 64 distinct paths are read by at most eight workers. Cancellation prevents new reads. File summaries omit binary data and limit each read to 2 MiB.
- Project instructions and explicit Skills have priority under pressure. The budget includes JSON escaping and uses CoBun's token estimator. Mandatory metadata that cannot fit produces an error. Provider framing, history, tools and images are checked separately in core.
- Skill discovery is shared for equal discovery settings. Its 30 second lifetime begins at completion. A failed discovery can be retried immediately. Activation runs for each query.
- `@no-codebase` takes precedence over `@codebase`. A disabled request does not start a scan. Enabled requests include repository landmarks in the retrieved evidence once.
- Repository policy includes ignores, protected paths, limits and the embedding space. A policy or checkout change discards the active snapshot. A superseded load cannot republish it into memory. An observed workspace mutation invalidates evidence. Diagnostics may use the previous same-policy snapshot during refresh.
- A generation pins symbols, chunks and reference text together. Index version 3 rebuilds older generations on demand so new chunks use redacted source. The first retrieval after an upgrade may take longer.
- Call `invalidateCodebaseRetrieval()` after a workspace change. `settleBackgroundWork()` waits for requested indexing. `drainBackgroundWork()` permanently releases a builder when its workspace closes.

## Verification

From the repository root, run `pnpm verify:architecture` and
`node scripts/testing/run.mjs packages/context-engine/ packages/core/src/agent/AgentContextIntegration.test.ts packages/core/src/agent/ContextWindowManager.test.ts packages/core/src/agent/compaction/`.
The integration fixture uses a temporary workspace and captures requests with a local model stub.
