<div align="center">

# @cobun-oven/cobun

**The terminal, browser, and editor runtime for CoBun (CLI command: `cobun`).**

[![npm](https://img.shields.io/npm/v/%40cobun-oven%2Fcobun?color=cb3837)](https://www.npmjs.com/package/@cobun-oven/cobun)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A524-43853d)](https://nodejs.org/)
[![License](https://img.shields.io/badge/license-Apache--2.0-3b82f6)](LICENSE)

</div>

CoBun is a local-first AI coding workspace optimized for DeepSeek V4, with
OpenAI-compatible, Anthropic, and local Ollama support. Its full-screen TUI and
authenticated local Web UI share the same project chats, model, task,
permissions, checkpoints, and cancellation state.

On macOS, run `cobun webui --safari-extension-path` to locate the bundled extension. Choose that folder in Safari’s **Settings → Developer → Add Temporary Extension**. Open your workspace with `cobun webui --open`, then connect it from the Safari toolbar.

## Install

Supported on Node.js 24 and 26 LTS with macOS 26+ (Apple silicon), Windows 11 25H2+ (x64 or ARM64), or Ubuntu 24.04+.
Git is recommended for richer rollback and isolated agent work, but CoBun keeps
a filesystem-checkpoint fallback when Git is unavailable.

```bash
npm install --global @cobun-oven/cobun
# Mainland China mirror (fast npmmirror acceleration):
# npm install --global @cobun-oven/cobun --registry=https://registry.npmmirror.com
cobun login
cd path/to/project
cobun init
cobun
```

`cobun init` creates a non-destructive Agent contract, inferred verification
candidates, and starter `/implement` and `/review` workflows. Inspect inferred
commands before trusting project executables. Use `--minimal` for only
`COBUN.md`, or `--json` when another tool consumes the result.

Initialization preserves existing files and preflights all planned paths before
writing, reporting directories or unsafe links occupying file targets. Node.js
verification honors a versioned `packageManager` declaration in `package.json`,
then an unambiguous lockfile, and otherwise defaults to npm. Conflicting
lockfiles without a declaration, unsupported package managers, and malformed
manifests produce warnings instead of guessed commands. `verificationSuites`
in JSON output lists inferred candidates; an existing verification file is not
merged or replaced.

Use natural language to start work or type `/` in the TUI or Web UI to open the
same localized command catalog:

```text
Review this codebase, fix the highest-impact problem, and verify it.
/model                  Switch model without losing the conversation
/goal ship this safely  Set a durable objective
/plan                   Inspect the recoverable task plan
/webui                  Start the synchronized browser workspace
```

In an idle Task workspace, open **Settings → Skills & MCP** to refresh a
connected server or retry one that failed to start. A retry uses the original
configuration and leaves other servers running. Automatic catalog refreshes
skip failed startups. Type `/mcp__` in the composer to find available server
prompts and their arguments. The context percentage uses the model window. The
Activity view shows the separate automatic compaction threshold.

Open the sidebar search in Chat or Task to find saved messages in the current
workspace. Enter keywords from a single message and select a snippet to jump
to it. Search runs locally on visible conversation text. It skips archived
chats, tool payloads and reasoning. Results appear in batches of 30. Select **Show more matches** to keep looking. In long chats, **Load next messages** fills in
the gap between a match and the latest replies.

Choose **Compact conversation locally** in the command palette to shorten
older Task history without a model request. Each automatic or manual compaction
replaces the previous local recovery copy. Choose **Open pre-compaction branch**
to read the last original transcript without replacing your current conversation.
Clearing history also removes its recovery copy. Confirmation expires when the
conversation changes.

**Regenerate** reuses the original question and attached images. If the original
is unavailable, the request stops and the current draft stays intact. Previous
and next version controls link loaded answers in the current window, including
after a reload. In Outputs, open a group of images and choose **Compare** to
inspect two versions together.

In Task, edit project memory under **Activity → Advanced details**. For a
checkpointed text file, expand a change and choose **Select changes** to review
and restore just the selected blocks. The selection is checked against the
current file before saving.

In **Tasks → Agent runs**, choose **Resume agent** to retry one interrupted
child, or **Resume team** to continue a staged run from its checkpoint.
Recovery requires a valid saved session and enough remaining budget. If a
run changes in another tab, refresh and check its latest state before retrying.
Reloading during recovery keeps the same request. The original conversation
receives one result when the child finishes. A pending review means the team
still needs integration and review, even if that child succeeded.

`/webui` starts or reuses the synchronized workspace and opens the default
browser with its complete authentication URL. It also presents a clickable
local URL before any optional remote model refresh, so provider latency cannot
block local startup. Use `/webui --no-open` to start the service without opening
a browser. From a shell, `cobun webui --open` starts a browser workspace directly.

For automation, `cobun exec - --max-turns 8 --jsonl < task.md` reads a multiline UTF-8 task and caps this invocation. Over SSH, forward the printed Web UI port to open the workspace on your local machine.

### Built-in AI browser & Safari workspace

On macOS 26+ with Apple silicon, run `cobun webui --browser` (or open the embedded split view in `CoBun.app`) to pair chat with the bundled native WebKit **CoBun Browser**. Choose **Allow agent** on the desired site for the current chat to run 10 automation tools across Shadow DOM and same-origin iframes (including Set-of-Mark annotations, visual element picking with React/Vue/Svelte source attribution, and an inline Console & Network diagnostics drawer with 1-click **Fix with CoBun**), or choose **Take over** at any time to return to manual control.

In the workspace, open **Add context → Safari** to browse an HTTPS site or a localhost preview beside your chat. For sharing selected text or reviewing form drafts on the original site, connect the workspace from the Safari extension. On a website, use the toolbar to bring its title, address and selected text into an editable CoBun draft. The address omits its query and fragment. You decide when to send. For a form, select the relevant field, request a draft, review the proposed values and submit on the website. Use `cobun webui --safari-extension-path` to locate the extension.

### Preview files in Task

Open a file in **Files**, **Changes**, or **Outputs** and choose **Open in browser**. In a reply, a linked filename opens the same view when it matches a current workspace output. **Back** returns to the previous view.

- HTML and SVG render locally with scripts and remote resources disabled. Markdown, CSV, TSV and JSON support a source view. Large or malformed data can fall back to text.
- DOCX and OpenDocument files show extracted text. PPTX lets you switch slides and XLSX lets you switch sheets. These previews omit the original layout and embedded objects. They use stored values without evaluating formulas or macros. **Export text** saves the extracted content as a text file.
- Images, audio and video use local codecs. On macOS, PDF preview shows the first page. Other platforms can export the PDF.

Task previews require a readable, permitted project file. The input limits are 512 KiB for text and 8 MiB for supported binary formats. Office previews also limit decompressed data and extracted text.

## Reusable prompt workflows

Store local slash commands in `.cobun/commands/<name>.md`. A workflow can
declare up to eight required Skills in frontmatter:

```markdown
---
description: Review a target and verify findings
argument-hint: <target path>
skills: [code-review, verify-findings]
---

Inspect $ARGUMENTS and report evidence-backed findings.
```

CoBun explicitly invokes declared Skills and checks their availability on each
launch, in both terminal and WebUI sessions. Missing or disabled dependencies
block execution with recovery guidance. Existing creator-generated `Use $name.`
prefixes remain supported; other legacy commands can add `skills` explicitly.
Commands without dependencies still work when Skills are disabled.

`$ARGUMENTS` and `{{args}}` preserve the complete trimmed input. Positional
arguments use `$1` through `$9`, or `$0` through `$9` when `$0` appears in the
template. Wrap arguments containing spaces in single or double quotes;
backslashes remain literal, including in Windows paths. Unclosed positional
quotes are rejected. Replacement text is never expanded a second time.
Argument hints accept up to 160 characters in both creation and loading.

New Skill and workflow names use 1–48 lowercase letters, digits, or hyphens,
starting and ending with a letter or digit. Windows device names such as `con`,
`nul`, and `com1` are rejected on every platform to keep generated bundles
portable. Failed capability writes clean up their partial files so creation can
be retried; existing capabilities are never overwritten.

Commands without `stages` remain ordinary prompt workflows. Optional `stages`
enable sequential, checkpointed execution while retaining the same permissions:

```yaml
stages:
  - id: inspect
    title: Inspect
    prompt: Inspect the requested scope and write findings to analysis.md.
    artifacts: [analysis.md]
  - id: verify
    title: Verify
    prompt: Implement the approved change and run project checks.
    verification: true
```

Every stage needs at least one nonempty artifact or a passing verification
receipt. Stage `skills` augment command dependencies. Completed artifacts cannot
be modified by later stages. The WebUI creator accepts this structure as an
optional JSON array under **Advanced: stages**. The bundled `/verified-change`
command demonstrates inspection, implementation and final review.

Use `/workflow run <name> [input]` (or `/<name>`), `/workflow status <run-id>`,
`/workflow resume <run-id>` and `/workflow cancel <run-id>`. Stop/Esc interrupts
an active run; cancel marks an inactive run permanently cancelled. Resume in the
original session after inspecting the error. Definitions and completed artifact
hashes must still match. A failed stage may have partial side effects: inspect
them before explicitly retrying; completed stages are not replayed. Workflows
currently accept text only and use the single AgentLoop, not parallel agents.
State is local to `.cobun/workflow-runs`. Malformed ownership records require
manual inspection; never remove a live owner's lock. No automatic rollback,
publishing or installation is implied. See [execution contract](../../docs/workflow-skill-design.md).

### Skill visibility and exported drafts

Use `cobun skills explain "<request>"` or `/skills explain <request>` to inspect
selection and non-selection reasons without invoking a model. Explicit opt-outs,
fenced examples and quoted lines do not activate Skills. These are conservative
lexical rules, not a semantic intent classifier; test your descriptions against
both expected triggers and counterexamples.

Skill activation events explain explicit invocation, name matching, or metadata
matching (with a term count, not the user's raw query). Truncation warnings
distinguish the Skill byte limit, automatic-load byte limit, and shared context
budget. The model is instructed to read the complete `skill://<name>/SKILL.md`
before using clipped instructions, or stop if it cannot. This is a prompt-level
requirement, not a guarantee that the model has read every resource.

`/workflow export <name> [local|versioned]` now creates a draft with
`policy.review_status: draft` and `allow_implicit_invocation: false` in
`agents/openai.yaml`. Drafts remain visible in the catalog but cannot be invoked
or used as workflow dependencies. Review the generated checklist and complete
Skill file, check source failures, remove private or task-specific information,
and validate the intended procedure. Then manually set `review_status: approved`
and refresh Skills (restart the CLI or use the WebUI refresh control).
Approval is an author-maintained declaration, not an independent certification.
Leave automatic invocation off until positive and negative trigger examples pass.

Existing Skills without a review status keep their previous behavior. An invalid
or unreadable sidecar is quarantined until repaired. Exports include completed
plan items only; verification counts do not imply that verification succeeded.

## Other entry points

```bash
cobun "Fix the failing tests"               # immediate interactive task
cobun exec "Review src" --jsonl             # automation-friendly JSONL
cobun doctor --probe --deepseek              # configuration + live probe
cobun bench --model deepseek-flash --thinking high
cobun agents validate --json                 # validate project/user Agent Profiles
cobun --agent-profile reviewer "Review src"  # run one task with a named profile
cobun                                         # then /agent reviewer in TUI/REPL
cobun runs list --json                        # inspect durable Agent runs
cobun runs inspect run_...                    # inspect child-agent state and lease
cobun runs recover                            # recover expired process leases
cobun daemon start --root .                  # start a durable local task daemon
cobun daemon start --root . --background     # return once the detached daemon is ready
cobun daemon start --jwks idp-jwks.json --issuer https://id.example --audience cobun
cobun daemon status --json                    # inspect daemon health
cobun daemon submit "Fix tests" --json        # enqueue a durable task
cobun daemon inspect task_... --json           # inspect state, lease, and outcome
cobun daemon events task_... --follow --jsonl  # replay then follow bounded events
cobun daemon cancel task_...                   # stop a queued/running task
cobun daemon resume task_...                   # retry with durable session context
cobun daemon remove task_...                   # remove one terminal task + journal
cobun daemon tasks --limit 20 --json           # list cross-process task records
cobun daemon stop                             # wait for the local daemon to release its state
cobun daemon audit --limit 100 --json         # verify/read redacted audit chain
cobun acp list                                # list ACP external Agents
cobun acp probe <agent>                       # negotiate an external Agent
cobun acp sessions <agent>                    # inspect its durable sessions
cobun acp run <agent> <prompt> --session <id> # continue a durable session
cobun acp close <agent> <session>             # release an active session
cobun review list                             # inspect persisted review findings
cobun review verify --json                    # CI gate for open P0/P1 findings
cobun update --check                         # check without installing
```

CoBun exits automation with `0` for completion, `2` for task or verification
failure, `4` for provider startup failure, and `130` for abort.
Every initialized run also returns a structured receipt with changed files,
verification state, plan progress, usage, and cost availability through the
final `agent_completed` event.

## What is included

- **KV-cache-first prompt architecture**: byte-stable prompt slabs, deterministically sorted tool schemas, append-only mid-turn task state deltas, Anthropic 4-breakpoint caching across system/tools/history, OpenAI `prompt_cache_key`, and DeepSeek `user_id` cache routing.
- **Hybrid context compaction**: stale thinking block clearing, superseded file-read deduplication, error-preserving observation masking, anchored 5-section iterative summarization, and a deterministic verified artifact ledger.
- **Dual-mode Chat & Task runtime**: switch in place between lightweight web-enabled Chat and full project Task execution across TUI, synchronized Web UI (`/webui`), and native desktop apps for macOS, Windows, and Linux, with in-app OS-backed API Keys management, Task-mode Pinned projects/chats, instant reversible archiving, and conversation Fork UI (message-level slice fork, sidebar `Fork (F)`, and clickable `Forked from` topbar badge).
- **Freshness-aware codebase indexing**: PageRank landmark repository map, hybrid BM25 + vector retrieval, explicit `ready` / `unchanged` / `stale` / `unavailable` index publication states, abortable write-lock waiting, and staleness indicators across `/status`, `cobun doctor`, and the Web UI.
- Project-scoped chats with model-aware context compaction and conservative
  crash recovery.
- Validated file, search, symbol, shell, test, Git, web, fetch, plan, and MCP
  tools with bounded, redacted results. `inspect_document` extracts supported
  text/PDF/Office inputs through explicit local extractors and opt-in
  Tesseract OCR, while `capture_screenshot`, `capture_audio`, and
  `transcribe_audio`, and `inspect_accessibility` use privacy-sensitive,
  platform-native adapters with
  bounded output, password-value omission, and dependency/permission
  diagnostics.
- Platform-native command execution—PowerShell on Windows and Bash/POSIX sh on
  macOS/Linux—with model guidance that matches the active shell dialect.
- Workspace isolation, approval policy, checkpoints, timeline, rewind,
  rollback, Changes review, verification contracts, and trace export.
- Browser image input, project switching, queued follow-ups, task and delegated
  agent visibility, paginated long-chat history, responsive layouts, and
  English/简体中文/繁體中文 controls.
- Guided Skills and workflows with localized inline validation, activation
  visibility, failed-save recovery, invocation preview, editable input hints,
  enable/disable controls, portable catalog export, and source-targeted deep
  bundle validation for duplicate-name development setups.
- Typed lifecycle Hooks with bounded metadata, matchers, timeout/failure
  policy, shared approvals, and browser-safe audit events. Trusted extension
  Hooks additionally require process permission and an integrity-matched
  install, then run with provenance in a required native sandbox, denied
  network, read-only extension root, and credential-free environment.
- Schema-validated Agent Profiles from `.agents/agents`, `.cobun/agents`,
  `.claude/agents`, and user directories with deterministic precedence,
  managed-policy checks, tool allow/deny controls, named MCP server
  allow-lists, profile-owned lifecycle hooks, and an idle-only `/agent` picker.
  Extensions may contribute validated YAML/JSON profiles under an isolated
  extension namespace; direct project/user profiles always win duplicate names.
- A durable Agent control plane that can be inspected from a second terminal:
  `cobun runs list|inspect|recover` exposes bounded, redacted state without
  attaching to or interrupting the active Web UI/TUI process.
- Official ACP v1 external-Agent bridge with capability probing, streaming,
  bounded session discovery, capability-driven resume/load continuation,
  explicit close, permission requests, cancellation, timeout recovery, and
  redacted logs.
- `cobun acp import <agent> <session>` performs an explicit bounded
  `session/load` replay into a native CoBun session. Imported tool/plan updates
  are inert provenance text, binary content is omitted, oversized history is
  rejected unless `--allow-truncated` is explicit, and identical snapshots are
  digest-deduplicated.
- Local ACP registry discovery with user/project precedence, bounded manifest
  validation, symlink rejection, stable digests, and explicit trust metadata:
  `cobun acp registry list|validate`. `cobun acp registry fetch --url` adds
  HTTPS-only hosted distribution with signed owner/id/revision/expiry metadata,
  bounded timeout/cancellation, conditional ETag support, and atomic local
  pinning; older local revisions are never overwritten without `--force`.
- Authenticated durable task daemon with loopback-by-default HTTP, optional
  TLS for remote listeners, atomic private bearer-token storage, task leases and
  heartbeats, resumable/orphaned state, cancellation, bounded event replay with
  slow-client limits, explicit terminal-record removal, and a complete
  `start|status|submit|tasks|inspect|events|cancel|resume|remove|stop` CLI.
  Every control action can also target an explicit remote daemon with
  `--url` plus a bearer token from `--token-env`; remote HTTP is rejected except
  for loopback, and remote execution still uses the typed `DaemonClient`
  protocol with the same bounds and cancellation semantics.
  Remote `submit` requires an explicit `--cwd` visible to the daemon host;
  CoBun never guesses a cross-machine path mapping.
  Hosts can provide daemon-local `read`/`submit`/`control`/`admin` principals;
  the token-file compatibility principal is intentionally full local-admin,
  not an SSO identity. Optional RS256/JWKS verification maps an existing IdP's
  short-lived claims to those scopes; `DaemonAuditLog` provides a redacted,
  fsynced hash-chain record and `requireAudit` can fail closed.
- Provider-neutral `FleetCoordinator` primitives plus the daemon package's
  `FleetHttpServer`/`FleetHttpClient` define signed idempotent job envelopes,
  worker leases, stale recovery, retry limits, patch ownership/base revisions,
  result digests, cancellation, bounded HTTP transport, and scoped auth. They
  are a deployable cloud/offload seam, not an automatic workspace uploader;
  tenancy, storage, patch transfer, and rollback remain deployment-owned.
- Review findings persisted as structured evidence under `.cobun/reviews/`, with
  `cobun review list|show|set|verify` disposition and CI-gate controls that
  never edit source files; disposition changes retain a bounded audit history.
  `cobun review export [artifact] --format sarif --out artifacts/review.sarif`
  emits standard SARIF 2.1.0 with workspace-relative locations, severity,
  disposition, evidence, and stable finding fingerprints for code-scanning
  uploads. The export is local and provider-neutral; it does not silently call
  GitHub or upload source data.
- `cobun review github-check [artifact]` turns the same findings into a bounded
  GitHub Checks API payload. It is dry-run by default; `--apply` is required to
  send an HTTPS request and the token is read only from the selected environment
  variable. Repository/SHA validation, 50-annotation limits, timeout, and
  redacted failures are enforced. Enterprise API hosts require the explicit
  `--allow-custom-api` opt-in so a token is never sent to an accidental host;
  `--pr <number>` verifies the PR head SHA before the Check Run is created.
- `cobun review github-comment <pr> <artifact> --repo owner/repo --sha <commit>`
  provides an idempotent inline-comment adapter. It is dry-run by default;
  `--apply` first pages through existing CoBun markers (up to 1,000), skips
  duplicates, and only posts bounded line comments for open findings with safe
  repository-relative paths. A bounded `cobun review github-dispatch <workflow>
  [ref] --repo owner/repo` command can trigger a configured GitHub Actions
  workflow; it is also dry-run by default, accepts repeatable `--input name=value`
  values, and requires `--apply` plus an environment token to send the request.
- Process sandbox policy with truthful macOS/Linux native backend detection and a
  signed Windows native-helper contract (`windows-appcontainer-helper`); invalid
  or missing Windows helper attestations fail closed in `required` mode and are
  reported as degraded in `auto` mode.
- Live MCP catalog refresh and health diagnostics, plus safe trace-to-Skill
  workflow export that never replays recorded commands or arguments.
- Per-server MCP interaction policy can disable elicitation, sampling, or roots
  before those capabilities are advertised to an untrusted server.
- Secure provider profiles and authenticated model catalogs without storing
  credentials in project sessions or support data.

Accepted prompts are persisted before provider work begins. After an unexpected
shutdown, CoBun repairs the conversation conservatively and never silently
replays an unfinished side-effecting tool.

## Security and data boundaries

CoBun stores chats, checkpoints, indexes, and project state locally. Requests
to an external model provider include the prompt and selected context required
for that request; web, MCP, and extension tools may contact their configured
services. The local Web UI binds to loopback and uses a per-run capability
token. Credentials are redacted from configuration, diagnostics, events,
sessions, and exported traces.

Review provider privacy terms before sending sensitive code, and treat the Web
UI URL as a secret. See the repository [security
policy](https://github.com/CoBun-Oven/CoBun/blob/main/SECURITY.md) for
supported versions and private vulnerability reporting.

## Providers

In **Settings → Models & Reasoning**, choose **Sign in to Hearth**, or run
`cobun login --service hearth`. Use the email or phone number and password
from the [Hearth portal](https://api.norabrown.studio/portal/). CoBun verifies
the model catalog, saves the account key in its credential store and uses
the account balance for requests. It does not save your password. Use
`--no-activate` to keep your current provider selected.

**Sign out** or `cobun login --delete hearth` removes this device’s login.
The fixed key is shared by your CoBun installations. It survives password
changes. Contact Hearth support immediately if a device or key is compromised.

`cobun login` also manages DeepSeek, TokenDance, OpenAI, Anthropic,
OpenAI-compatible, and Ollama profiles. Enter the provider's exact base URL,
including `/v1` when required; CoBun does not guess URL suffixes. Switching
providers or models preserves the current chat and recalculates its available
context.

The official DeepSeek profile refreshes its live catalog after login and keeps
the selector stable as `Auto`, `deepseek-flash`, and `deepseek-v4-pro`;
dated backend build names are
shown only in diagnostics (`DeepSeek-V4.1-Flash-1017` and `Pro-0813`). Both official lanes
expose 1,000,000-token context, 384,000-token maximum output, and native
low/high/max reasoning. One DeepSeek profile supports Chat Completions,
Responses, and Anthropic transports; automatic mode keeps Chat as the default
and selects Responses for schema-constrained output. Compatible gateways retain
their explicitly configured transport, exact model ID, and per-model discovered
context limits. Model-family behavior is independent from that transport: any
recognized DeepSeek V4 model on TokenDance, an OpenAI-compatible endpoint, or
an Anthropic-compatible endpoint automatically receives DeepSeek reasoning,
tool replay, canonical schema, cache, and context policy. Unknown models remain
on the conservative generic-compatible path.

Credentials use native OS protection when available and are redacted from
configuration, diagnostics, events, sessions, and exported traces.

In the interactive terminal, `/permissions` is a compatibility alias for
`/mode`; both use the same approval, Full Access confirmation, and persistence
path.

## Maintain local data

```bash
cobun backup create          # chats, memory, commands, skills, and plans
cobun backup inspect <file>  # validate version, paths, sizes, and checksums
cobun backup restore <file>  # refuses existing files without --force
cobun clean --project        # preview project-owned cleanup
cobun clean --user           # preview user-owned cleanup
cobun sessions retention --older-than 30 --max-bytes 1073741824 # preview session retention
cobun uninstall              # optionally erase credentials, user data and all registered projects’ CoBun data
cobun uninstall --yes        # remove the program and keep all data
```

Cleanup never removes source files, `COBUN.md`, or `cobun.config.yaml`.
Interactive deletion requires `DELETE`; automation requires `--yes`. Backups
exclude credentials, generated indexes, caches, evaluations, temporary state,
and prior exports.

Session retention is a narrower, reviewable cleanup surface. It only considers
`.cobun/sessions`, protects active sessions by default, supports age/count/byte
limits, emits a JSON dry-run, and rechecks session identity and size before
deleting. Use `--yes` for automation and `--include-active` only when an active
run has been deliberately stopped and reviewed.

## Learn more

- [Product overview](https://github.com/CoBun-Oven/CoBun#readme)
- [Task-oriented user guide](https://github.com/CoBun-Oven/CoBun/blob/main/docs/USER_GUIDE.md)
- [Security policy](https://github.com/CoBun-Oven/CoBun/blob/main/SECURITY.md)
- [Changelog](https://github.com/CoBun-Oven/CoBun/blob/main/CHANGELOG.md)

Use `cobun --help` or `cobun <command> --help` for the exact options installed
on your machine.

## License

CoBun is available under the [Apache License 2.0](LICENSE). Third-party
components retain their own terms; see the [third-party
notices](THIRD_PARTY_NOTICES.md).
