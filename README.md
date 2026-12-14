<div align="center">

# CoBun

### Local-first AI coding, with the work left visible.

One agent runtime across your terminal, browser, desktop app, and editor — inspect repositories, edit code, drive a built-in AI browser, run verified checks, and recover cleanly from any interruption.

[![CI](https://github.com/CoBun-Oven/CoBun/actions/workflows/ci.yml/badge.svg)](https://github.com/CoBun-Oven/CoBun/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/%40cobun-oven%2Fcobun?color=cb3837&label=npm)](https://www.npmjs.com/package/@cobun-oven/cobun)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A524-43853d)](https://nodejs.org/)
[![License](https://img.shields.io/badge/License-Apache--2.0-3b82f6)](LICENSE)

`macOS` · `Windows` · `Linux` &nbsp;|&nbsp; `English` · `简体中文` · `繁體中文`

[Quick Start](#quick-start) · [Workspace & AI Browser](#dual-mode-workspace--built-in-ai-browser) · [Why CoBun](#why-cobun) · [Providers](#providers--deepseek-v4) · [Skills & MCP](#skills-workflows-mcp--hooks) · [Security](#security--data-boundaries) · [Architecture](#architecture) · [Docs](#documentation)

</div>

<p align="center">
  <picture>
    <source
      media="(prefers-color-scheme: dark)"
      srcset="docs/assets/cobun-webui-dark.png"
    />
    <source
      media="(prefers-color-scheme: light)"
      srcset="docs/assets/cobun-webui.png"
    />
    <img
      alt="CoBun WebUI and Desktop workspace in Warm Porcelain and Obsidian themes"
      src="docs/assets/cobun-webui.png"
      width="100%"
    />
  </picture>
</p>

---

## One Runtime, Four Surfaces

| Surface                 | Start with                                             | Built for                                                                                                       |
| :---------------------- | :----------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------- |
| **Terminal UI**         | `cobun`                                                | Focused, keyboard-first coding with Vim keymap, diff paging, and live steering                                  |
| **Web UI & Desktop**    | `cobun webui` / `CoBun.app` / `CoBun.exe`              | Dual-mode **Chat** & **Task**, built-in **AI Browser**, `Changes` / `Verify` / `Run`, Fork, and in-app API keys |
| **Headless Automation** | `cobun exec "…" --jsonl`                               | CI pipelines, scripted checks, JSON schemas, and deterministic exit codes                                       |
| **Editor & Safari**     | VS Code / [Safari Extension](editors/safari/README.md) | Inline diagnostics, completion, and reviewable browser form/context drafting                                    |

The terminal UI and authenticated local Web UI share **one live runtime** — same model, history, active task, approval queue, durable follow-up queue, and cancellation boundary. Steer a running task mid-flight without discarding completed work.

---

## Quick Start

### 1. Install the CLI (`npm` — Windows, macOS, Linux)

Requires **Node.js 24+**. Git is recommended for isolated worktrees and richer rollback (CoBun degrades cleanly to filesystem checkpoints when Git is unavailable).

```bash
# Global install via npm (executable: cobun)
npm install --global @cobun-oven/cobun

# Mainland China mirror (fast npmmirror acceleration)
npm install --global @cobun-oven/cobun --registry=https://registry.npmmirror.com
```

### 2. Desktop apps

Download the [latest release](https://github.com/CoBun-Oven/CoBun/releases/latest). Both desktop apps include Node.js.

- **Windows x64** — Run `Windows-x64-Setup.exe` and open CoBun from Start. Setup installs Microsoft WebView2 Runtime if missing. No open browser or terminal is required.
- **macOS** — Choose the Apple silicon or Intel `.pkg` to install CoBun.app and the CLI. The packages lack Apple notarization.

**Moving from earlier builds** — The new version series begins at 1.0.0. Quit the old app and install once manually. For the standalone CLI, run `npm install --global @cobun-oven/cobun@latest`. Keep your profile and project folders. See the [user guide](docs/USER_GUIDE.md) for update details.

### 3. Configure a Model & Start Building

Configure providers either from the terminal (`cobun login`) or directly inside the Web UI / Desktop app under **Settings → Models & Reasoning → API Keys** (backed by OS-level `CredentialsManager`, never storing or exposing plaintext secrets in project files).

```bash
cobun login                 # DeepSeek, OpenAI, Anthropic, TokenDance, Ollama, or custom endpoints
cd path/to/your/project
cobun init                  # creates COBUN.md, inferred .cobun/verification.json & starter workflows
cobun                       # launch Terminal UI (or run `cobun webui` for the browser workspace)
```

> [!TIP]
> `cobun init` is non-destructive and never overwrites existing files. Review inferred checks before setting `security.trustProjectExecutables: true`. Use `cobun init --minimal` for `COBUN.md` only, or `--json` for scripts.

Describe the outcome you want, or press `/` to open the synchronized command catalog:

```text
Find the cause of the failing tests, fix it, and verify the change.
```

```text
/model                  Switch provider or model mid-chat without losing context
/goal ship this safely  Pin a durable objective across long multi-step runs
/plan                   Inspect or update the recoverable task plan
/webui                  Open the synchronized local browser workspace (`--no-open` to stay headless)
/timeline · /rewind     Inspect checkpoints and roll back selectively
```

---

## Dual-Mode Workspace & Built-in AI Browser

Run `cobun webui` (or `cobun webui --chat`) or launch **`CoBun.app`** to work in a calm, responsive workspace that adapts between two focused modes without losing layout width or state:

- **Chat Mode** — Fast, lightweight conversation with live web search (consecutive searches automatically stack into a single quiet row), image input, and subtle left-gutter vertical prompt outline navigation.
- **Task Mode** — Full repository workbench with `Changes` (per-file diff stats & selective restore), `Verify` (expandable test/lint receipts with 1-click **Fix with CoBun**), `Run` (workspace-owned background processes), `Pinned` workspaces, instant reversible **Archive/Restore**, and message-level **Fork (`F`)** with a clickable `Forked from` parent link.
- **Native AI Browser (`CoBun Browser.app`, macOS 14+)** — Paired side-by-side in `CoBun.app` or via `cobun webui --browser`, with explicit per-site **Allow agent / Take over** control:
  - **10-tool WebKit automation** across Shadow DOM and same-origin iframes
  - **Set-of-Mark annotations** and **visual element picking** with localhost React / Vue / Svelte component source attribution
  - **Inline Console & Network diagnostics drawer** with 1-click **Fix with CoBun**
  - **Multi-tab browsing**, in-page Find (`⌘F`), and responsive viewport presets

---

## Why CoBun

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>Deliberate Context & Cache Alignment</h3>
      Combines an O(N) PageRank landmark repo map, symbol/reference graphs, BM25 + vector retrieval, and opt-in memory into a bounded pack. Index publication tracks explicit freshness states (<code>idle</code>, <code>ready</code>, <code>unchanged</code>, <code>stale</code>, <code>unavailable</code>) with abortable write-lock waiting so CoBun never silently answers from stale snapshots. Byte-stable prefixes (<code>PromptCacheSlab</code>) and deterministic tool ordering unlock Anthropic 4-breakpoint caching, OpenAI <code>prompt_cache_key</code>, and DeepSeek <code>user_id</code> isolation out of the box.
    </td>
    <td width="50%" valign="top">
      <h3>Crash-Safe Recovery & Hybrid Compaction</h3>
      Accepted prompts write durable atomic snapshots. Long sessions stay coherent via hybrid compaction: clearing stale thinking blocks before pruning, deduplicating superseded file reads, masking large non-error tool logs while preserving error heads/tails, merging summaries into a 5-section anchored structure, and maintaining a deterministic artifact ledger. Crash recovery never silently replays unfinished side effects.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Observable Execution & Multi-Agent Steering</h3>
      Plans, tool calls, approvals, timing, cache hits, cost, and subagents surface as structured state instead of raw scrollback. Background dev servers and test watchers stay observable across chat switches with clean process-tree teardown. Planner, coder, and reviewer subagents can be steered individually at safe boundaries while sharing one serialized approval policy.
    </td>
    <td width="50%" valign="top">
      <h3>Mid-Chat Model Switching & Reviewable Edits</h3>
      Switch providers or models in the middle of a conversation without resetting project state — CoBun recalculates context budgets per concrete model automatically. Every file edit stays bounded to the authorized workspace with selective Git/filesystem rollback, verification contracts, and redacted audit traces.
    </td>
  </tr>
</table>

---

## Providers & DeepSeek V4

Manage credentials via `cobun login` or directly in **Settings → Models & Reasoning → API Keys** with automatic model discovery and instant live switching. Supported out of the box: **DeepSeek**, **OpenAI**, **Anthropic**, **TokenDance**, **Ollama**, and any **OpenAI- or Anthropic-compatible gateway** (enter the exact base URL, including `/v1` when required).

CoBun ships first-class **DeepSeek V4** profiles backed by three isolated official transports (`Chat Completions`, `Responses`, and `Anthropic`), semantic SSE termination validation, and gateway-independent family policy (so DeepSeek models served through TokenDance or custom gateways inherit the same reasoning, tool replay, and caching semantics):

| Model             | Best for                              | Native thinking        | Context window | Max output |
| :---------------- | :------------------------------------ | :--------------------- | :------------- | :--------- |
| `deepseek-flash`  | Fast iteration, summarization, vision | `low` / `high` / `max` | 1,000,000      | 384,000    |
| `deepseek-v4-pro` | Architecture, coding, complex review  | `low` / `high` / `max` | 1,000,000      | 384,000    |

```bash
cobun doctor --probe --deepseek
cobun bench --model deepseek-flash --thinking high --repeat 3 --max-tokens 1024
```

_Limits follow DeepSeek's [official pricing & model table](https://api-docs.deepseek.com/quick_start/pricing/) and [thinking-mode guide](https://api-docs.deepseek.com/guides/thinking_mode/)._

---

## Skills, Workflows, MCP & Hooks

### Portable Skills & Prompt Workflows

Keep reusable domain expertise in **Skills** and repeatable user-triggered procedures in **slash commands / workflows** (all plain, versionable files):

```text
.agents/skills/<name>/SKILL.md      Versioned project Skill
.cobun/skills/<name>/SKILL.md       Local project Skill
~/.cobun/skills/<name>/SKILL.md     User Skill
.cobun/commands/<name>.md           Project slash workflow (may compose up to 8 Skills)
~/.cobun/commands/<name>.md         User slash workflow
```

```bash
cobun skills validate --deep                                    # verify links, sizes & safety
cobun workflow-export <session-id> --name verified-repair --scope versioned
```

### Connected Tools (MCP) & Typed Lifecycle Hooks

- **MCP (stdio & Streamable HTTP)** — Loop-scoped tool, resource, prompt, and URI-template catalogs with HTTPS enforcement (loopback allowed), bounded responses, PKCE OAuth loopback callbacks, live `/mcp status`, `/mcp refresh [server]`, and in-app health diagnostics.
- **Typed Hooks** — Cover session start, prompt submission, permissions, pre/post tool use, tool failure, compaction, verification, subagents, and stop. Hooks use safe glob matchers, bounded timeouts, explicit `block` / `warn` / `ignore` policies, and metadata-only environment variables (never raw prompts or tool arguments).

---

## Security & Data Boundaries

"Local-first" describes runtime and state ownership: chats, checkpoints, indexes, plans, and project state stay under `~/.cobun` and `.cobun`, while prompts and selected context are sent only to the model providers and explicit tools you configure.

- **Workspace-bounded mutations** with approval policies, protected-path guards, and selective Git/filesystem compensation rollback.
- **OS-backed credentials** (`CredentialsManager`) redacted from config, diagnostics, browser events, sessions, and support traces.
- **Loopback Web UI isolation** requiring a per-run capability token (`#token=...`).
- **Zero default telemetry** — no background analytics pipeline.

See [SECURITY.md](SECURITY.md) for supported versions and private vulnerability reporting.

---

## Operations & Maintenance

```bash
cobun doctor                 # local configuration, index freshness, and runtime checks
cobun update --check         # check GitHub Releases without installing
cobun update                 # confirm and update a standalone CLI with automatic rollback
cobun backup create          # portable archive of chats, memory, commands, and skills
cobun backup inspect <file>  # verify archive paths, sizes, and SHA-256 integrity
cobun clean --project        # preview project-owned .cobun cleanup (never touches source)
cobun uninstall              # cleanly remove CLI and optionally clear registered CoBun data
```

> [!NOTE]
> If GitHub Releases is slow or unreachable in your network (for example in Mainland China), upgrade the CLI directly via the npmmirror registry:
>
> ```bash
> npm install --global @cobun-oven/cobun@latest --registry=https://registry.npmmirror.com
> ```

---

## Architecture

CoBun separates interfaces, orchestration, tool transports, and trust boundaries across 16 strict TypeScript/ESM packages enforced by `pnpm verify:architecture`:

| Layer               | Packages                                      | Responsibility                                                                     |
| :------------------ | :-------------------------------------------- | :--------------------------------------------------------------------------------- |
| **Interfaces**      | `cli`, `tui`, `editors/`, `native/`           | CLI commands, TUI, Web UI, native macOS shell & AI Browser, LSP, editor extensions |
| **Agent Runtime**   | `core`, `context-engine`, `chat`              | Planning, execution loop, memory, hybrid compaction, retrieval, verification       |
| **Models & Tools**  | `model-providers`, `tools`, `mcp`             | Provider transports, built-in tools, background process runtime, MCP clients       |
| **External Agents** | `acp`, `daemon`                               | External agent sessions and cross-process task control                             |
| **Trust & State**   | `permissions`, `sandbox`, `session`, `config` | Approvals, isolation, atomic checkpoints, crash recovery, OS credentials, policy   |
| **Foundations**     | `shared`, `workspace`                         | Safe paths, secret redaction, bounded reads, project & verification discovery      |

---

## Documentation

Upgrading from 1.x? Start with the [2.0 Migration Guide](docs/UPGRADING_2.0.md).

| I want to…                                      | Go to                                                                                   |
| :---------------------------------------------- | :-------------------------------------------------------------------------------------- |
| Configure and use CoBun day to day              | [User Guide](docs/USER_GUIDE.md)                                                        |
| Inspect DeepSeek V4 transport & caching details | [DeepSeek Adaptation Guide](docs/DEEPSEEK_ADAPTATION.md)                                |
| Explore architecture & trust boundaries         | [Architecture Map](docs/ARCHITECTURE.md) · [Documentation Index](docs/README.md)        |
| Review measured retrieval & compaction metrics  | [Retrieval Performance Baseline](docs/PERFORMANCE_BASELINE_2026-12-10.md)               |
| Build extensions, Skills, or workflows          | [Extension Manifest](docs/EXTENSIONS.md) · [Maintainer Guide](docs/MAINTAINER_GUIDE.md) |
| Check release history or security policy        | [Changelog](CHANGELOG.md) · [Security Policy](SECURITY.md)                              |
| Review license and third-party notices          | [Apache License 2.0](LICENSE) · [Third-Party Notices](THIRD_PARTY_NOTICES.md)           |

---

## Develop from Source

```bash
git clone https://github.com/CoBun-Oven/CoBun.git
cd CoBun
corepack enable
corepack pnpm install --frozen-lockfile
corepack pnpm verify
```

Release candidates must pass `corepack pnpm verify:release` (formatting, Oxlint/ESLint, architecture & dependency contracts, all 17 package builds, TypeScript checks, full Node test & critical coverage suite, WebKit E2E, CLI & install smoke tests, runtime budgets, documentation link verification, third-party notices, and vulnerability audits). To install your local build globally, run `node scripts/install-global.mjs`. See [CONTRIBUTING.md](CONTRIBUTING.md) before opening a PR.

## License

Licensed under the [Apache License 2.0](LICENSE). Third-party components retain their respective licenses; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
