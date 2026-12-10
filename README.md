<div align="center">

# CoBun

### Local-first AI coding, with the work left visible.

CoBun is one agent runtime for your terminal, browser, and editor. It can inspect
a repository, make changes, run verification, recover checkpoints, and keep the
entire task understandable while it works.

[![CI](https://github.com/CoBun-Oven/CoBun/actions/workflows/ci.yml/badge.svg)](https://github.com/CoBun-Oven/CoBun/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/%40cobun-oven%2Fcobun?color=cb3837)](https://www.npmjs.com/package/@cobun-oven/cobun)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A524-43853d)](https://nodejs.org/)
[![License](https://img.shields.io/badge/license-Apache--2.0-3b82f6)](LICENSE)

Windows · macOS · Linux · English · 简体中文 · 繁體中文

[Quick start](#quick-start) · [How it works](#one-runtime-four-ways-to-work) ·
[Safety](#security-and-data-boundaries) · [Documentation](#documentation) ·
[Contributing](CONTRIBUTING.md)

</div>

![CoBun WebUI with Chat, Task, and the conversation composer](docs/assets/cobun-webui.png)

## Quick start

Install the CLI globally from [npm](https://www.npmjs.com/package/@cobun-oven/cobun) (requires Node.js 24 or newer — the installed executable command is `cobun`), or download the macOS Desktop `.pkg` preview from [GitHub Releases](https://github.com/CoBun-Oven/CoBun/releases/latest). To install from source, [build locally](#develop) and run `node scripts/install-global.mjs`.

The macOS installer preview installs the native CoBun Desktop app and `cobun` CLI together (separate Apple silicon and Intel downloads, bundled Node.js, not notarized).

For the npm CLI below, Git is recommended for richer checkpoints, rollback, and isolated agent work; CoBun degrades cleanly to filesystem recovery and the main workspace when Git is unavailable. Then:

```bash
npm install --global @cobun-oven/cobun
cobun login
cd path/to/your/project
cobun init
cobun
```

`cobun init` establishes a reviewable Agent contract without overwriting
project files. It creates `COBUN.md`, detects safe verification candidates in
`.cobun/verification.json`, and adds starter `/implement` and `/review`
workflows. Review generated commands before enabling
`security.trustProjectExecutables`; use `cobun init --minimal` when only the
contract file is wanted, or `--json` from automation.

Describe the outcome you want:

```text
Find the cause of the failing tests, fix it, and verify the change.
```

Or use `/` to discover controls:

```text
/model                  Switch provider or model without losing the chat
/goal ship this safely  Keep a durable objective across a long task
/plan                   Inspect or update the recoverable task plan
/webui                  Open the synchronized browser workspace
```

`cobun login` supports DeepSeek, TokenDance, OpenAI, Anthropic,
OpenAI-compatible services, and local Ollama. Credentials use native OS
protection when available and are redacted from configuration, diagnostics,
events, and sessions.

User and project data live under `~/.cobun` and `.cobun`, respectively.

### Chat & Task Dual-Mode Workspace & Built-in AI Browser

Run `cobun webui` (or `cobun webui --chat`) for a synchronized browser workspace alongside the terminal UI, or use the macOS Desktop app (`CoBun.app`). Switch instantly in place between **Chat** (lightweight conversation with live web search enabled by default when supported) and **Task** (full project engineering runtime with `Changes`, `Verify`, `Run` telemetry, and an embedded smart browser workbench).

On macOS 14+, the bundled **CoBun Browser** (`CoBun Browser.app` and the Desktop split view) gives the active chat opt-in, revocable automation across Shadow DOM and same-origin iframes—including Set-of-Mark annotations, visual element picking with localhost React/Vue/Svelte source attribution, an inline Console & Network diagnostics drawer with 1-click **Fix with CoBun**, multi-tab browsing, Find (`⌘F`), and responsive viewport presets.

## One runtime, four ways to work

| Surface     | Start with               | Use it for                                                   |
| ----------- | ------------------------ | ------------------------------------------------------------ |
| Terminal UI | `cobun`                  | focused, keyboard-first interactive work                     |
| Web UI      | `/webui`                 | chats, projects, images, Skills, tasks, approvals, and diffs |
| Automation  | `cobun exec "…" --jsonl` | CI, scripts, schemas, and deterministic exit codes           |
| Editor      | VS Code extension        | diagnostics and editor-adjacent completion                   |

The TUI and authenticated local Web UI share the same model, history, active
task, approval state, durable follow-up queue, and cancellation flow. You can
steer a running task at a safe model/tool boundary without throwing away the
work already completed. Queued work can be edited, reordered, removed, or
promoted to steering from the Web UI or the terminal `/queue` command.
`/webui` prints a local authenticated URL before any optional remote model
refresh, so a slow provider cannot delay local startup. Keep its owning
terminal open while you use it.
`/webui` also opens the authenticated page in Safari on macOS. Use
`/webui --no-open` to only start the service, or `cobun webui --open` to open
the browser workspace directly from a shell.

On macOS, [CoBun for Safari](editors/safari/README.md) can draft a form from the tab you choose and let you review the values before filling it.

## Why CoBun feels different

### Context stays deliberate and cache-aligned

CoBun combines PageRank landmark repository maps, symbols, references, BM25 and
vector retrieval, selected files, project instructions, and opt-in memory into a
bounded context pack. Index publication tracks explicit freshness states
(`ready`, `unchanged`, `stale`, `unavailable`) with abortable write-lock waiting
and exponential retry backoff—surfacing staleness clearly in `/status`,
`cobun doctor`, and the Web UI rather than silently answering from outdated
snapshots. It keeps prompt prefixes byte-stable (`PromptCacheSlab`),
canonicalizes and sorts tool catalogs deterministically (`CanonicalRequest`),
and appends mid-turn plan or goal updates as tail deltas rather than mutating
earlier turns. Provider transports apply Anthropic 4-breakpoint caching across
system instructions, tool schemas, and rolling conversation history, OpenAI
`prompt_cache_key` routing, and DeepSeek `user_id` isolation out of the box.

### Changes stay reviewable

File writes remain inside the authorized workspace. Approval policies,
checkpoints, `/timeline`, `/rewind`, per-file restore, the Changes workbench,
verification contracts, and redacted traces keep consequential work visible and
recoverable.

### Long work stays controllable

Background builds, tests, watchers, and development servers run in one
workspace-owned process runtime with session-isolated access, bounded output,
and process-tree cleanup. They remain observable when you switch chats. CoBun
accounts for their terminal result before declaring the owning task complete,
while cancellation remains responsive during bounded waits.

### Long tasks survive reality

Accepted prompts use durable atomic snapshots and hybrid context compaction:
CoBun clears stale thinking blocks before pruning boundaries, deduplicates
superseded file reads, masks large non-error tool outputs while keeping error
heads and tails, incrementally merges prior summaries into a 5-section
anchored structure, and tracks touched files and commands in a deterministic
artifact ledger. Crash recovery never silently replays unfinished side effects.

### Execution stays observable

Plans, tools, permissions, timing, cost, cache usage, warnings, and delegated
agents are shown as structured state instead of disappearing into raw logs.
Running planner, coder, and reviewer agents can be steered individually at the
next safe boundary without cancelling their siblings. Concurrent approval
requests are serialized, attributed to the requesting agent, and remain behind
the same permission policy used by single-agent work. Child histories are kept
under `.cobun/agent-sessions` instead of temporary worktrees, and the reusable
`fast`, `balanced`, or `thorough` team recipe stays provider-neutral.
Failed web searches and low-confidence results are never presented as confirmed
facts.

One-shot and automation runs finish with a structured receipt containing
workspace-relative changed files, verification state, plan progress, token and
cache usage, and cost availability. The same result travels through the Agent
lifecycle event, so integrations do not need to scrape styled terminal output.

### Provider choice does not reset the conversation

Switch provider or model mid-chat. CoBun recalculates available context while
preserving the project conversation and task state.

## Projects, Skills, and workflows

One CoBun project maps to one codebase folder and can contain multiple
independent chats. The Web UI and Desktop app support pinning projects (with
their chats) and individual chats in Task mode, instant reversible project and
chat archiving with unified **Settings → Archived** recovery, conversation
**Fork** (message-level slice forking, sidebar menu `Fork (F)`, and a clickable
`Forked from` header badge to return to the parent chat), persistent sidebar and
workbench widths across projects, and isolated local runtime launching without
flashing an extra terminal window on Windows.

Reusable expertise belongs in a Skill. Repeatable, user-triggered procedures
belong in a workflow or custom slash command:

```text
.agents/skills/<name>/SKILL.md      Versioned project Skill
.cobun/skills/<name>/SKILL.md       Local project Skill
~/.cobun/skills/<name>/SKILL.md     User Skill
.cobun/commands/<name>.md           Project command
~/.cobun/commands/<name>.md         User command
```

The Web UI provides guided templates, inline validation, enable/disable
controls with failed-save recovery, explicit activation labels, typed input
hints, an editable invocation preview, and portable catalog export. Workflows
may compose up to eight existing Skills; missing or malformed dependencies are
rejected before files are written. The underlying files stay transparent and
versionable. New Skills include `agents/`, `references/`, `scripts/`, and
`assets/`, and can be stored locally or with the repository. Active bundled
resources use `skill://<skill-name>/<relative-path>` addresses. Validate their
links, sizes, and filesystem safety with:

```bash
cobun skills validate --deep
```

Every session already has a credential-redacted audit trace. Turn a successful
session into reviewable guidance without replaying historical commands or tool
arguments:

```bash
cobun workflow-export <session-id> --name verified-repair --scope versioned
```

The same operation is available inside a chat as
`/workflow export verified-repair`. Generated Skills re-inspect current state
and continue through normal permission and verification controls.

## Providers

Configure providers either with `cobun login` in the terminal or directly inside
the Web UI / Desktop app under **Settings → Models & Reasoning → API Keys**
(backed by OS-level `CredentialsManager`, automatic model discovery, and instant
live switching—never exposing plaintext secrets).

For an OpenAI-compatible service, enter its exact base URL, including `/v1`
when required. CoBun does not guess URL suffixes. Authenticated provider
catalogs and the local Ollama API populate the model selector with models that
are actually available.

CoBun includes first-class DeepSeek V4 profiles. The official profile refreshes
the live model catalog and exposes stable `Auto`, `deepseek-flash`, and
`deepseek-v4-pro` choices;
provider builds (`DeepSeek-V4.1-Flash` and `Pro-0813`) stay in diagnostics. Both
have a 1,000,000-token advertised context window, a 384,000-token maximum
output, and native low/high/max reasoning. CoBun uses low for simple Flash
turns, high for complex work, and max for repairs.

One DeepSeek provider supports three isolated official transports: OpenAI Chat
Completions, Responses, and Anthropic. `auto` keeps Chat as the continuity
default and selects Responses for schema-constrained output; choose
`anthropic` explicitly when that ecosystem contract is required. CoBun
preserves protocol-native reasoning and tool history, validates semantic SSE
termination, and never treats `[DONE]` as a valid Responses terminal event.

Model semantics and wire protocols are resolved independently. A DeepSeek
model selected through TokenDance, an OpenAI-compatible gateway, or an
Anthropic-compatible gateway automatically receives the same DeepSeek family
policy for reasoning, tool replay, canonical schemas, caching, and context.
CoBun still preserves the gateway's configured protocol and exact namespaced
model ID. Context budgets are resolved per concrete discovered model, so models
with different limits do not inherit one another's window and unknown models
fall back to a safe 128K budget.

| What CoBun detects       | What it controls                                         |
| ------------------------ | -------------------------------------------------------- |
| Provider configuration   | URL, authentication, headers, and wire protocol          |
| Model identity           | capabilities, thinking, context, tools, and cache policy |
| Official DeepSeek target | stable alias mapping and official endpoint constraints   |

| Model             | Best for                            | Agent thinking | Context   |
| ----------------- | ----------------------------------- | -------------- | --------- |
| `deepseek-flash`  | fast work, summarization and images | low/high/max   | 1,000,000 |
| `deepseek-v4-pro` | planning, coding, and review        | low/high/max   | 1,000,000 |

```bash
cobun doctor --probe --deepseek
cobun bench --model deepseek-flash --thinking high --repeat 3 --max-tokens 1024
```

Provider-supplied cache hit and miss usage is reported without synthetic cache
primers or fixed hit-rate claims.

The model versions and limits above follow DeepSeek's
[official model table](https://api-docs.deepseek.com/quick_start/pricing/) and
[thinking-mode guide](https://api-docs.deepseek.com/guides/thinking_mode/).

## Connected tools with MCP

CoBun supports validated MCP tools, resources, prompts, and URI templates over
stdio and Streamable HTTP. Connections are scoped to an Agent loop so one chat
cannot inherit another chat's dynamic tools. HTTP endpoints require HTTPS
unless they are loopback, responses are size-bounded, and OAuth authorization
code flows use PKCE with a loopback callback.

Configure MCP servers in `cobun.config.yaml`, then run `cobun doctor` to catch
invalid endpoints or missing environment variables before starting a task. See
the [user guide](docs/USER_GUIDE.md) for the current schema and examples.

Running stdio servers can notify CoBun when tools, resources, or prompts
change; compatible catalogs refresh transactionally. Use `/mcp status` for a
redacted health/recovery summary and `/mcp refresh [server]` for an explicit
live refresh without restarting healthy servers.

## Lifecycle automation without hidden control flow

Typed Hooks cover session start, prompt submission, permission requests,
pre/post tool use, tool failure, compaction, verification, subagents, and stop.
Each Hook has a safe glob matcher, bounded timeout, and explicit
`block`/`warn`/`ignore` failure policy. Hooks receive metadata-only environment
variables—never raw prompts or tool arguments—and still pass through the shared
permission, cancellation, redaction, and audit path. Legacy `preEdit` and
`postEdit` configuration remains compatible.

## Security and data boundaries

“Local-first” describes CoBun's runtime and state ownership; it does not mean
configured external services receive no data. CoBun keeps chats, checkpoints,
indexes, plans, and project state locally, while sending the prompt and selected
context needed for a request to the model provider you configured. Web search,
fetch, MCP, and extension tools may send their explicit inputs to their own
services.

- File mutations are resolved against the authorized workspace, with approval
  policy and protected-path checks before consequential operations.
- Selective rollback snapshots the worktree and Git index and compensates on
  failure; unresolved merge states are rejected rather than guessed.
- Credentials use native OS protection when available and are redacted from
  configuration, diagnostics, browser events, sessions, and support traces.
- The Web UI binds to loopback and requires a per-run capability token. Treat
  its URL as a secret and keep the owning terminal open.
- CoBun has no default telemetry pipeline. Your configured providers and tools
  remain subject to their own privacy and retention terms.

See [SECURITY.md](SECURITY.md) for the supported-version policy and private
vulnerability-reporting channel.

## Operate with confidence

```bash
cobun doctor                 # local configuration and runtime checks
cobun update --check         # check GitHub Releases without installing
cobun update                 # confirm before updating a standalone CLI
cobun uninstall              # choose whether to erase all local CoBun data for registered projects
cobun backup create          # portable chats, memory, commands, and skills
cobun backup inspect <file>  # validate paths, sizes, and SHA-256 integrity
cobun workflow-export <session-id> --name reusable-flow
cobun clean --project        # preview project-owned CoBun data cleanup
cobun clean --user           # preview user-owned CoBun data cleanup
```

Cleanup never removes project source, `COBUN.md`, or `cobun.config.yaml`.
Interactive deletion requires the exact confirmation `DELETE`; automation must
pass `--yes`. Backups exclude credentials, indexes, caches, temporary state,
and previous exports.

## Documentation

Upgrading from 1.x? Start with [the 2.0 migration guide](docs/UPGRADING_2.0.md).

| I want to…                               | Go to                                                                                  |
| ---------------------------------------- | -------------------------------------------------------------------------------------- |
| configure and use CoBun                  | [User guide](docs/USER_GUIDE.md)                                                       |
| find an exact CLI option                 | `cobun --help` or `cobun <command> --help`                                             |
| understand security or report an issue   | [Security policy](SECURITY.md)                                                         |
| review user-visible changes              | [Changelog](CHANGELOG.md)                                                              |
| inspect measured retrieval benchmarks    | [Retrieval performance baseline](docs/PERFORMANCE_BASELINE_2026-12-10.md)              |
| review the 0.9 harness maturity boundary | [Harness maturity audit](docs/HARNESS_AUDIT_0.9.md)                                    |
| understand usage and redistribution      | [Apache License 2.0](LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md)        |
| contribute or understand internals       | [Documentation index](docs/README.md) and [maintainer guide](docs/MAINTAINER_GUIDE.md) |
| build extensions, Skills, or workflows   | [Extension manifest](docs/EXTENSIONS.md) and [user guide](docs/USER_GUIDE.md)          |

## Architecture

CoBun keeps interfaces, runtime policy, state, and provider protocols separate:

| Layer            | Packages                                      | Owns                                                                           |
| ---------------- | --------------------------------------------- | ------------------------------------------------------------------------------ |
| Interfaces       | `cli`, `tui`, `editors/`, `native/`           | commands, TUI, Web UI, LSP, editor integration                                 |
| Agent runtime    | `core`, `context-engine`, `chat`              | planning, execution, memory, compaction, retrieval, verification               |
| Models and tools | `model-providers`, `tools`, `mcp`             | providers, built-in tools, background processes, connected tools               |
| External agents  | `acp`, `daemon`                               | external agent sessions and cross-process task control                         |
| Trust and state  | `permissions`, `sandbox`, `session`, `config` | approvals, isolation, checkpoints, recovery, credentials, policy               |
| Foundations      | `shared`, `workspace`                         | paths, redaction, bounded reads, project discovery and verification candidates |

Generated `dist`, `coverage`, `test-results`, `node_modules`, scratch
workspaces, and runtime `.cobun` data are not source ownership boundaries. See
the [architecture map](docs/ARCHITECTURE.md) for trust boundaries and review
neighborhoods, and the [maintainer guide](docs/MAINTAINER_GUIDE.md) for change
locations and verification commands.

## Develop

CoBun is a strict TypeScript/ESM pnpm monorepo:

```bash
git clone https://github.com/CoBun-Oven/CoBun.git
cd CoBun
corepack enable
corepack pnpm install --frozen-lockfile
corepack pnpm verify
```

Using `corepack pnpm` guarantees the repository's pinned pnpm version even when
another global pnpm is earlier on `PATH`. Release candidates must pass
`corepack pnpm verify:release`. The gate covers formatting,
linting, every workspace build, the full Node test suite, critical coverage,
browser tests, installed CLI smoke tests, documentation links, package
contents, third-party notices, and the production dependency audit.

Read [CONTRIBUTING.md](CONTRIBUTING.md) before submitting a change.

## License

CoBun is licensed under the [Apache License 2.0](LICENSE). You may use, modify,
and distribute the project, including commercially, subject to the license's
conditions. Third-party components retain their own terms; see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
