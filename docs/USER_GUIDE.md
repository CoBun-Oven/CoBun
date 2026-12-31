# CoBun user guide

This guide is organized around tasks. Start with the first workflow, then use
the section links as needed; exhaustive option lists stay in `cobun --help`.

For 2.0, see [Named missions, typed project memory and layout checks](UPGRADING_2.0.md).

## First five minutes

Download the [latest desktop release](https://github.com/CoBun-Oven/CoBun/releases/latest) and the matching SHA-256 checksum. Quit CoBun before upgrading.

On Apple silicon with macOS 26 or newer, open the [Mac disk image](MAC_INSTALL.md) and drag CoBun into Applications or choose **Install and Open**. These builds lack Apple notarization.

On Windows 11 25H2 or newer, choose **Windows-x64-Setup.exe** for Intel or AMD and **Windows-arm64-Setup.exe** for Arm.
Open CoBun from Start or the desktop shortcut. Setup includes Node.js and installs
Microsoft WebView2 Runtime if needed (internet required when missing). The app runs
in its own window. Sign-in and links you choose may open the system browser.

On Ubuntu 24.04 LTS or newer, run `dpkg --print-architecture` and download the matching `.deb` and `.sha256` files.
In the download folder, set `version` to the number in the filename.

```sh
version=3.6.0
pkg="CoBun-$version-Linux-$(dpkg --print-architecture).deb"
sha256sum -c "$pkg.sha256" && sudo apt install "./$pkg"
```

Launch CoBun from the application menu or run `cobun-desktop`. The desktop uses GTK 4 and WebKit.
Private chats live under `$XDG_DATA_HOME/cobun/chats`, normally `~/.local/share/cobun/chats`.
Quit the app and install a newer package to upgrade. To uninstall, run `sudo apt remove cobun-desktop`.
Your chats and projects stay in place. The optional npm CLI is installed separately.

To migrate from an earlier release series, back up your profile and projects,
quit the old application and install the latest package for your platform once.
The Windows application keeps using
`%USERPROFILE%\.cobun`.
For a standalone npm installation, explicitly install `@cobun-oven/cobun@latest`.
Older clients cannot follow the new `cobun-v` tags.

For a CLI-only installation, use Node.js 24 or 26 LTS. Linux support starts at Ubuntu 24.04 LTS. The standard installers from
[nodejs.org](https://nodejs.org/) include npm on Windows, macOS, and Linux. If
neither command exists, install a current Node.js LTS release, open a new
terminal, and verify the runtime before installing CoBun:

```bash
node --version
npm --version
npm install --global @cobun-oven/cobun
# In Mainland China (npmmirror acceleration):
# npm install --global @cobun-oven/cobun --registry=https://registry.npmmirror.com
cobun --version
cobun login
```

For a specific GitHub release, download its CLI archive from [Releases](https://github.com/CoBun-Oven/CoBun/releases) and pass the local file to npm.

```bash
npm install --global ./cobun-oven-cobun-3.6.0.tgz
```

Open a codebase and start the interactive full-screen terminal:

```bash
cd path/to/project
cobun init
cobun
```

Press Enter to send and Ctrl+J to insert a line break. Multiline pastes stay in
the composer until you send them. While a run is active, Ctrl+C interrupts it
and opens the interrupt menu. Returning to the prompt keeps your unsent draft.

The full-screen TUI uses the Morandi palette by default. Set
`{"tui":{"color":"never"}}` in the project or user config for plain output
in CI, screen readers, or terminals with unreliable ANSI support. The default
`auto` mode honors `NO_COLOR`, `FORCE_COLOR`, and `TERM=dumb`; `always` forces
the palette when a captured terminal stream intentionally needs ANSI styling.
Set `{"tui":{"theme":"high-contrast"}}` for a bright semantic palette, or
`"plain"` for a named text-only theme; `color` remains the final ANSI policy.
Set `{"tui":{"keymap":"vim"}}` to opt into INSERT/NORMAL editing for the main
task composer. `Esc` or `Ctrl+[` enters NORMAL mode; `i`/`a` returns to INSERT;
`h`/`l`, `b`/`w`, `0`/`^`/`$`, `x`, `dw`, `cw`, `D`, `C`, `I`, `A`, and `u`
provide bounded navigation/editing and one-step undo while
CoBun's existing Ctrl shortcuts continue to work. Approval and selection
dialogs intentionally retain their fixed keys.
Set `{"tui":{"accessibility":"screen-reader"}}` for the line-oriented
assistive mode. It avoids the alternate screen, mouse tracking, dynamic
spinner, cursor-addressed redraws, and ANSI formatting while preserving normal
commands, approvals, cancellation, streaming text, and diff paging.

`cobun init` is the recommended first project action. It never replaces an
existing file and normally creates:

- `COBUN.md`, the Agent execution and safety contract;
- `.cobun/verification.json`, when known package scripts or Rust, Go, or Python
  checks can be inferred;
- `.cobun/commands/implement.md` and `.cobun/commands/review.md`, starter
  outcome and audit workflows.

Run `cobun init --json` for a machine-readable list of created/existing files
and detected checks. `cobun init --minimal` creates only `COBUN.md`. Generated
commands are candidates, not implicit trust: review them, then explicitly set
`security.trustProjectExecutables: true` before CoBun may run a project-owned
verification contract.

For ACP registry distribution, place Ed25519 public keys under
`security.acpRegistryTrustRoots` and set `security.requireSignedAcpRegistry: true`
when every user/project registry must be signed. The CLI also accepts
`cobun acp registry validate --require-signature` for an explicit one-off gate;
signature verification never replaces the separate per-entry `trust: trusted`
execution decision. To pin a hosted registry, use
`cobun acp registry fetch --url https://registry.example/acp.json` with optional
`--registry-id`, `--owner`, and `--out`. Hosted documents require signed
registry metadata and are written atomically; a rollback to an older local
revision requires explicit `--force`.

Describe the outcome you want. CoBun can inspect the workspace, propose and
apply edits, run commands and tests, and report verification. Use `Ctrl+C` to
cancel an active operation; use it again from an idle prompt to exit cleanly.

Run `cobun doctor` if setup does not work. `cobun doctor --probe --deepseek`
adds a live provider probe, and `cobun doctor --json --strict` produces a
versioned, secret-safe support snapshot with a non-zero status for warnings or
errors.

## Review a mission

In Task, open a Git project with an approved verification suite. Try
`/mission invoice --preview Fix invoice rounding and add a regression test`.
Open **Tasks → Review changes** to see the net changes from all stages.
Select whole files and choose **Check selection**. CoBun tests that combination in
an isolated copy. Include the corresponding implementation if a test fails on its own.

Choose **Review and apply** for the checked selection. CoBun checks it again
before final review. If the project changed, compare your current file with the
proposed patch. Keep your edits and start a fresh mission against them if needed.
**Compare again** checks whether the original project state has been restored.
Binary files, renames and links are excluded from selective delivery.

Use **Changes** to undo a delivery while the written files still match.
Undo does not reverse external effects such as messages or database changes.

## Projects, chats, and the Web UI

CoBun treats one folder as one project. Each project can contain multiple
persistent chats, and every chat retains its own history, active model, goal,
plan, metrics, and checkpoints.

- Click a project name to expand or collapse it while keeping the current conversation open.
  Several projects can stay expanded. Drag a project or conversation to change its position.
  The order survives restarts. Switch conversations while Chat or Task continues working.
- Open **Files** to preview a file or add it to the conversation. In **Context**, pin a file to give it priority.
  In the Mac app, **Terminal** opens a local shell after you approve the request.
  Close the session to stop its foreground job. Switching projects leaves it running.
- `/chat` lists, creates, switches, and deletes chats from the terminal.
- `/webui` starts the authenticated browser workspace for the current process
  and opens Safari on macOS or the default browser on Windows. It also
  places a clickable URL beside the terminal `completed` message. Running it
  again reopens the current server and chat, including after browser access
  expires. Use `/webui --no-open` to only start the service. From a shell,
  use `cobun webui --open` to open the browser workspace directly.
- **Move to Task** keeps the current Chat history and starts outside a project.
- For a new Task, choose a project or **Work without a project**. Drag a conversation
  to change projects. Its history and text draft follow it. Approvals, checkpoints
  and links to parent conversations stay in the original project.
- Restore archived projects and conversations in **Settings → Archived**.
  Restoring a project leaves individually archived conversations in the archive.
- Open **Task details → Run** to review plans and delegated work. You can steer
  or stop an individual agent. CoBun labels each approval with the requesting role.
  To resume an interrupted agent, switch back to its original provider first.
  A paused execution plan shows its next unfinished step. After work stops, use
  **This conversation** to see saved outputs, changed files and check records.
  Counts cover the conversation, including earlier attempts. If media generation
  is unconfirmed, expand the tool and choose **Check outputs**. Verify the result
  with the provider before retrying a request that may have been billed.
- **Build a plan** saves steps you can resume. **Parallel improve** delegates
  planning, implementation and review. Choose a read-only preset for findings
  without edits.
- The composer accepts up to four PNG, JPEG, GIF, or WebP images for models
  whose catalog capability declares vision support. Paste or drag an image, or
  use the attachment button. If a provider profile declares per-model
  `maxImages` or `maxImageBytes`, CoBun enforces those ceilings before the
  request is sent. Text-only DeepSeek models reject images clearly.
- While a turn runs, Enter queues a follow-up in both the TUI and the Web UI.
  To steer a single-agent turn in the TUI, use `/queue steer <n>`. In the Web UI,
  choose **Steer now** or press Ctrl+Enter. Steering takes effect at the next
  safe step. Ctrl+C in the terminal and **Stop run** in the Web UI stop the run.
- Follow-ups are stored in the active Session rather than browser storage, so
  the TUI, Web UI, reconnects, and crash recovery see one authoritative queue.
  If an acknowledgement is lost, retrying the same follow-up in the same tab uses its original
  receipt. If the task has finished, pressing Send checks whether that follow-up was already accepted.
  Images are retained with the queued item under bounded snapshot limits. The
  Web UI queue can edit, move, remove, or promote an item to steering without
  returning text to the composer. Opening the editor loads the full message.
  If another window saves a text edit first, your draft stays open so you can
  copy it and reopen the latest version. For messages containing protected text,
  use the terminal command `/queue edit <n> <text>`.
- A pending file edit appears in the conversation. **View diff** opens that
  request's preview. **Return to decision** takes you back to **Keep change**
  or **Revert this change**. A tool permission prompt applies before execution.
  Drafts remain editable during reconnect. Buttons resume after the current
  workspace state is synchronized. Press Esc inside task details to return to
  the control that opened the panel.
- Unsent text stays with its project and chat. Switch chats or reload the same
  workspace to pick up the draft. Staged images follow their chat while the
  page is open; after reloading, add the images again.
- Download the [latest desktop release](https://github.com/CoBun-Oven/CoBun/releases/latest) and the matching SHA-256 checksum. Quit CoBun before upgrading.

On Apple silicon with macOS 26 or later, `cobun webui --browser` (or `/webui --browser` in a chat) opens the
bundled **CoBun Browser**. You can also choose **Add context → Safari → Open CoBun Browser**.
The native window places the workspace beside a full WebKit page. Use the address bar
for HTTPS or localhost, including sites that disallow embedded previews. Drag the divider to resize
the chat and page. A narrow window offers **Chat** and **Web** in the title bar.
At 600 points tall or more, choose **Both** to stack the chat and webpage and give instructions while
watching the page. Switching to **Chat** alone hides the webpage and releases agent control.
Returning to **Both** restores your divider position in the same window.
Use **⌘L** to edit the address, **Esc** to discard the edit, or **⌥⌘S** to toggle the chat. The draft button adds the current page's address
without the query or fragment. The window uses temporary website data stores.

- In **Task**, to interact with a page, open the page, choose **Allow agent** at the bottom of the page, and
  tell CoBun which visible button or link to click. The footer shows how many controls CoBun found,
  then the name of the last control it clicked on this page. **Take over** stops access even during loading.
  `browser_observe` returns the site's origin, page title and visible control labels.
  Use a label query to find a specific control, or pass the returned `nextOffset` to see more. Each observation issues fresh IDs.
  `browser_read` can find a literal phrase and return a short excerpt around it. Pass `nextSearchOffset` as the next offset to find another occurrence.
  `browser_click` accepts a one-use control ID from the latest observation. A different site
  or chat requires a fresh grant. CoBun’s tool permission settings also apply to clicks.
  Enter logins and other form values yourself.
- Open **Add context → Safari** and enter a website address to browse alongside the chat.
  Use an HTTPS site or a local development server, such as `localhost:5173`. With CoBun
  open at its usual `127.0.0.1` address, local previews use `localhost` on a different port.
  Back, Forward, Reload and Open in Safari use the addresses you entered in the panel.
  Collapsing the panel keeps the page open. Close page clears the panel's history, as does reloading CoBun.
  **Add address to draft** appends the entered address without the query or fragment.
  For sites that require sign-in or block embedded viewing, use **Open in Safari**.
- Open **Use the Safari extension** on the panel's start screen for setup. On a website, the popup
  shows the source site, destination project and chat before you add to a draft.
  If the chat changes while the popup is open, reopen it to confirm the new destination.
- The Changes view shows bounded redacted diffs, verification results, and
  checkpoints, with explicit per-file rollback and rewind actions.
- The Activity view keeps a bounded tool timeline with risk, approval decision,
  completion state, start time, and duration; tool inputs and raw output stay
  out of this browser summary.
- Accepted prompts are persisted before provider work starts. If CoBun or the
  machine stops unexpectedly, resuming the chat seals any unfinished tool
  protocol without replaying side effects, returns in-progress plan items to
  pending, and reports the repair once in both the terminal and Web UI.
- **Add project** opens the system folder picker. Select an existing folder
  or use **New Folder** where available. Confirming the selection opens the
  project in the same tab. Cancel to stay in the current conversation.
  In CoBun for macOS, drag a single project folder from Finder onto
  **Drop a local folder** in the Task sidebar to open it directly.
  On Linux, the picker requires Zenity and a graphical desktop.
- Use the search button beside **Projects** to find a project by name or
  folder path, or a chat in the current project by title. Opening a project in
  the current tab resumes its last chat.
  Each project runs in its own local instance. Returning to the same browser
  address restores that project's chat drafts. Draft text stays in the browser.
- The current page stays visible while the next workspace starts. If opening
  fails, your draft stays in the current conversation. CoBun asks before
  switching away from unsent images, including images staged in another chat.
  The previous browser-only process exits after a successful handoff.

The terminal owns the local agent and Web UI server. Keep it open while using
the browser. Both interfaces share turns, streamed output, model changes,
approvals, cancellation, and context telemetry. A bounded event replay window
recovers missed events after a short browser disconnect; do not open a stale
saved Web UI URL after the owning process exits.

Type `/` in the Web UI composer for command suggestions. Use arrow keys and
Enter to select, or `Ctrl+K` for the broader action palette.

The terminal exposes the same queue through `/queue`. Use `/queue` to list
bounded previews, `/queue edit 2 <text>` to revise an item, `/queue up 2` or
`/queue down 2` to reorder it, `/queue next 2` to make it the first follow-up,
and `/queue steer 2` during a running single-agent task to apply it at the next
safe boundary. `/queue remove 2` and `/queue clear` discard queued work without
changing conversation history.

### Previewing work and generating media

On the Mac Task toolbar, click a module to open it or click the active one
to hide it. Double-click any module icon to expand its panel across the
workspace. Double-click again or press Esc to restore the previous split.
Drag the divider to adjust the split. Narrow windows show one pane at a time.

Open **Outputs** to browse visual results, switch to source, or open a file in
the built-in browser. SVG and HTML stay in the workspace preview. PDF controls
let you turn pages or enter a page number. DOCX, PPTX and XLSX previews preserve
supported formatting and layout. Check the original file in Office for exact
fonts, embedded images, master slides and pagination. Office export from this
preview saves the extracted text.

Local audio and video use byte ranges so seeking does not require loading the
whole file. Playback depends on the codecs available on your device. On macOS,
the module icons move beside the window when there is room. Expand and close
stay in the header.

### Generate an image or video

Chat and Task show a saved image or MP4 below the reply that generated it.
For a single output, try “Draw a sailboat at dusk” or “生成一段 4 秒 720p 竖屏视频，帆船驶过湖面”.
CoBun can propose the matching tool directly from a standalone text request,
even with a text-only chat model. Review the prompt and approve before submission.
The selected provider determines supported durations and resolutions. For more
complex follow-ups, use a model with tool calling. If a provider returns a job ID, reopen the same Chat or Task with the original
provider and model and say “check progress” or “继续查询”. For multiple pending
jobs, specify the file, for example “继续查询 video-12345678.mp4”. If the connection
dropped before the provider returned a job ID, verify the request with the provider
before paying for another generation. A pending filename is reserved in that session.

In the composer’s model picker, use the image or video button beside the cards
to choose a generation model for this conversation. The picker stays open so
you can set both models in one visit. Tap the same button to
return to chat models. Select a checked card again to return that category to
automatic selection. Each change applies to future turns in this conversation
and leaves the defaults in Settings unchanged.

In automatic mode, CoBun checks the current model separately for image and video **output**.
If the connected API supports that generation route, CoBun uses the current
model and account first. Image or video input alone does not qualify.
For other outputs, choose a fallback in **Settings → Models & Reasoning**.
Switching chat models preserves both fallback choices. A failed request never
triggers a second submission to a different service.

With **Use environment settings** selected, configure the fallback before
launch. For example, to use one xAI account for both tools, set
`COBUN_MEDIA_PROVIDER=xai` and `COBUN_MEDIA_BASE_URL=https://api.x.ai/v1`.
Supply `COBUN_MEDIA_API_KEY` through the host credential store or environment.
Keep keys outside your workspace. Each service uses its own credential.

| Provider            | HTTPS base                                       | Image             | Video                            |
| ------------------- | ------------------------------------------------ | ----------------- | -------------------------------- |
| `gemini`            | https://generativelanguage.googleapis.com/v1beta | PNG, JPG          | Gemini Omni                      |
| `wan`               | Regional DashScope base ending in /api/v1        | PNG               | Wan                              |
| `runway`            | https://api.dev.runwayml.com/v1                  | Gen-4 Image       | Gen-4.5                          |
| `xai`               | https://api.x.ai/v1                              | JPG               | Grok Imagine                     |
| `openai`            | https://api.openai.com/v1                        | PNG, JPG, WebP    | Disabled                         |
| `openrouter`        | https://openrouter.ai/api/v1                     | Explicit model ID | Explicit model ID                |
| `openai-compatible` | Your gateway base                                | Images API        | Requires an explicit video model |

- To use different services, set `COBUN_IMAGE_BASE_URL`, `COBUN_IMAGE_PROVIDER`
  and `COBUN_IMAGE_API_KEY` or the equivalent `COBUN_VIDEO_*` values. A dedicated
  base always uses its own key and defaults to OpenAI for images or Wan for video.
  Use `COBUN_IMAGE_MODEL` or `COBUN_VIDEO_MODEL` to select a compatible model.
- For a local Hearth server, use `COBUN_MEDIA_PROVIDER=openai-compatible`,
  `COBUN_MEDIA_BASE_URL=http://127.0.0.1:3000/v1` (use your actual port), a separate
  `COBUN_MEDIA_API_KEY` matching the server bearer, and `COBUN_VIDEO_MODEL=hearth-video`.
  Select PNG for Hearth images. Only the explicit numeric loopback base with
  a port and the /v1 or /api/v1 path accepts HTTP. Download links still require
  public HTTPS. The server must enable each capability separately.
- A chat-only relay cannot generate media. A compatible gateway needs
  `/images/generations` for images. To enable video, configure `COBUN_VIDEO_MODEL`
  and provide creation, status and content at `/videos`, `/videos/{id}` and
  `/videos/{id}/content`.
- Review each paid submission. Chat checks an asynchronous job after submission.
  In the same Chat, ask to continue by filename. Chat saves the signed receipt
  locally before polling. In Task, reuse the original receipt and filename. If
  submission was uncertain, check the provider dashboard before trying again
  to avoid duplicate billing.
- Save to a new filename. Images are limited to 16 MiB. MP4 downloads stream up
  to 1 GiB. Video embedded directly in JSON is limited to 48 MiB after decoding.

## Providers and models

Run `cobun login` to add a profile, `cobun login --list` to inspect saved
profiles, or `cobun login --delete <provider>` to remove one. Credentials are
redacted from output and encrypted through native OS storage when available.

When configuring an OpenAI-compatible provider, enter its exact base URL. If it
requires `/v1`, include `/v1`; CoBun intentionally does not append or probe
alternative suffixes. After login, CoBun requests the provider's model catalog
and exposes returned models in `/model` and the Web UI selector.

For OpenAI and OpenAI-compatible API profiles, select **Auto**, **Chat Completions**
or **Responses** in the API editor. Auto uses the model catalog and the endpoint.
Unknown gateways default to Chat Completions. A manual protocol choice stays with
that profile. Existing profiles keep their prior behavior until edited. OAuth
connections continue to use their provider's protocol.

For a custom connection, open **Advanced** and choose **Add model ID**. Paste
one ID per line or separate them with commas. Double-click an ID to edit it.
CoBun combines these IDs with the models discovered on that connection. Exact
matches appear once and keep the capabilities reported by the provider.
Select the discovery count to hide or restore individual results. Turn off
discovery to use only your custom IDs. Changes take effect when you save.

Choose chat models in the composer. New conversations use your latest selection.
Existing conversations keep their own account and model.

Use **Add API → Google Cloud** for Vertex AI. Replace `PROJECT_ID` in the URL
and enter the credential for that project. Choose image and video models
independently in **Settings → Generation models**. Gemini Image uses the
global endpoint and Veo uses `us-central1`. Check project access and quotas
before submitting. Clearing a selection restores the environment fallback.

API and OAuth catalogs can report token limits, input and output formats, and
reasoning levels. Available details vary by provider. A listed format describes
the model and does not guarantee that the composer can attach that file type.

The Ollama profile scans the local Ollama API for installed models. If the
service is stopped, start Ollama and refresh the selection rather than expecting
CoBun to invent a catalog.

The official DeepSeek profile refreshes `/models` after login and presents
three stable choices: `Auto`, `deepseek-flash` (including image input), and
`deepseek-v4-pro`.
CoBun 1.9.4 no longer executes retired Flash aliases on the official API.
Select `/model deepseek-flash` for the active chat and replace retired IDs in
any explicitly configured model roles; defaults already use the current ID.
Configuration files and historical chat metadata are preserved, not rewritten.
Provider build identifiers
`DeepSeek-V4.1-Flash-1017` and `DeepSeek-V4-Pro-0813` remain diagnostic metadata rather than user-facing
selections, so a backend rollout does not invalidate saved preferences. Its
default `deepSeekApiFormat: auto` setting keeps Chat Completions as the
continuity path and selects Responses for schema-constrained output. Set
`responses`, `chat-completions`, or `anthropic` to pin one official wire format;
the Anthropic selection is a protocol choice, not a separate DeepSeek product.
The official Chat Completions endpoint supports JSON objects. Use Responses
for a strict JSON Schema. If the official Responses endpoint is unavailable,
CoBun reports that failure so you can retry or choose a compatible endpoint.

Flash image input works in all three official formats. Optional
`providers.deepseek.deepSeekFiles: true` uploads images with a one-hour expiry
and reuses file references in memory. Upload failures fall back to inline images;
expired references receive at most one inline retry before output begins.

For DeepSeek web search, choose **DeepSeek ($0.00075/search)** in WebUI settings
or set `tools.webSearch.provider: deepseek`. To also fetch Markdown through
DeepSeek, set `tools.webSearch.fetchProvider: deepseek` (the default remains
direct fetching). Both reuse `DEEPSEEK_API_KEY` from the environment or CoBun's
credential store; `tools.webSearch.deepseekApiKeyEnv` can select another stored
key name. Successful non-empty search/fetch requests have an estimated charge
of $0.00075 each, separately recorded in the session budget. See
[DeepSeek adaptation](DEEPSEEK_ADAPTATION.md).

Both official lanes expose a 1,000,000-token advertised context window,
384,000-token maximum output, JSON, tools, and low/high/max reasoning. CoBun's
Auto policy uses low for simple Flash turns, high for complex work, and max for
repair turns; an explicit `--thinking` value wins within the native range.

CoBun recalculates context from the selected model's discovered or configured
capabilities on every switch. This also applies within TokenDance: a 64K model
and a 256K model receive different budgets. A model with no trustworthy limit
uses a conservative 128K fallback rather than borrowing another model's value.

```yaml
providers:
  my-deepseek-gateway:
    type: openai-compatible
    baseUrl: https://gateway.example/v1
    deepSeekApiFormat: auto
    models: [deepseek-flash, deepseek-v4-pro]
```

Use `/model` to inspect or switch the active provider/model. A switch applies to
the next turn, preserves the current chat, and recalculates its context budget.
If the new model has a smaller window, CoBun estimates the complete request,
including tool definitions and visual tokens. It compacts older dialogue while
keeping the current instruction verbatim, preserving retained tool-call/result
pairs, and refreshing the session goal and task plan for each request. When
the request is still too large, CoBun reports the limit before sending it.

Useful provider checks:

```bash
cobun config
cobun doctor --deepseek
cobun doctor --probe --deepseek
cobun bench --model deepseek-v4-pro --thinking high --repeat 3 --max-tokens 4096
```

## Daily controls

Run `/help` for the live, localized command catalog. These are the controls most
useful in longer tasks:

| Command                     | Purpose                                                    |
| --------------------------- | ---------------------------------------------------------- |
| `/goal [text\|clear]`       | show, set, or clear the chat's durable objective           |
| `/plan [action]`            | manage recoverable steps and their status                  |
| `/model [name]`             | show or switch the active model                            |
| `/language [en\|zh\|zh-TW]` | switch English, Simplified Chinese, or Traditional Chinese |
| `/skills`                   | list reusable Skills and their `$skill-name` invocation    |
| `/mode [mode]`              | switch `strict`, `normal`, `auto`, or `plan` permissions   |
| `/add <path>`               | add a file or directory to active context                  |
| `/drop <path>`              | remove a file or pattern from active context               |
| `/compact`                  | compact older dialogue for the active model window         |
| `/memory [action]`          | review or manage explicit project memory                   |
| `/metrics`                  | inspect local routing, tool, file, and compaction metrics  |
| `/timeline`                 | list persisted file checkpoints                            |
| `/rewind <id\|number>`      | restore a selected checkpoint                              |
| `/rollback`                 | restore the latest file modification checkpoint            |
| `/run <command>` or `!cmd`  | run a native command after permission checks               |
| `/update`                   | check/update CoBun itself through npm                      |

Start an interactive session with `cobun --model deepseek-flash` to lock that
model until you switch it or return to automatic routing. The footer shows the
selected model when idle and the request model while a task is running. The
terminal displays the run outcome, available verification evidence, and the
session's modified-file count after each task.

`/clear` resets dialogue history; it is not the same as deleting or archiving a
chat. Project memory is opt-in, secret-redacted, and never populated
automatically from chat or web content.

Use `/memory` to list preferences and `/memory add Use pnpm` to add one.
To correct the second entry in place, run `/memory edit 2 Use npm`.
Use `/memory remove 2` to delete it or `/memory off` to pause all preferences
until `/memory on`. Isolated child agents read the parent project's preferences
unless their profile disables memory. The next request uses the latest rules.
When preferences exceed the prompt budget, task relevance comes first. Names of
recently read, edited and promised files break ties before recency. For example,
reading a billing module can bring a saved rounding rule into the next request
before the first edit. File contents never create new preferences.
These commands do not erase text already sent to a provider or quoted in chat.

## Context, tools, and safety

CoBun builds a bounded context pack from selected files, symbols, references,
repository maps, retrieval, project instructions, recent dialogue, and explicit
memory. The context indicator is measured against the active model's automatic
compaction threshold, not just a fixed global token count.

Repository retrieval runs automatically for implementation, debugging,
review, architecture, and source-file questions. The symbol graph covers
TypeScript, JavaScript, and Python, with Python imports contributing to the
landmark ranking and reference search. Use `@codebase` to force retrieval for
an otherwise ambiguous prompt, or `@no-codebase` to disable it for one turn.
Set `context.autoCodebaseRetrieval: false` in `cobun.config.yaml` when a
workspace should remain explicit-only.

The model can receive validated tools for workspace files, search, symbols,
shell commands, tests, Git, project inspection, live web search, source fetches,
and task plans. Connected MCP tools retain the server's JSON Schema. Inputs are
validated before approval or execution; output is bounded and redacted before
it re-enters model context.

For Task search, the `auto` backend tries configured SearXNG,
Tavily when a key is configured, local SearXNG, and public search backends in
that order. Automatic weather queries can use Open-Meteo first. Google News
RSS is tried ahead of general HTML search for news. Empty, unreachable,
rate-limited, or low-confidence backends are skipped within one shared
`timeoutMs` budget.

To choose a backend only for Task, set `tools.webSearch.taskProvider` in
`~/.cobun/config.yaml` or in a trusted project's `cobun.config.yaml`.
Without this setting, Task uses `tools.webSearch.provider`, which also
provides the default for standalone Chat.

```yaml
tools:
  webSearch:
    taskProvider: searxng
    searxngUrls: ["https://search.example.com"]
    fallbackProviders: [bing, duckduckgo]
    timeoutMs: 8000
```

Omit `fallbackProviders` to keep a pinned provider as the only backend. The
list names the fallback providers in order. Set `taskProvider: deepseek` to use
DeepSeek Search with `DEEPSEEK_API_KEY` from the CoBun credential store or shell
environment. Task shares `timeoutMs` between DeepSeek and any configured
fallbacks. A failed or empty DeepSeek response can continue to one of those
backends. If DeepSeek may have billed a timed-out request, CoBun keeps that
charge marked as unknown even when a fallback succeeds. Use
`COBUN_WEB_SEARCH_PROVIDER` to override the selected backend from the shell.

The compatibility tool name `bash` means the native command surface for the
current host: non-interactive PowerShell on Windows and non-interactive Bash
(or POSIX sh fallback) on macOS/Linux. CoBun tells the model which dialect is
active, starts every command in the project root, and directs file-only reads,
searches, and edits to structured tools instead of shell pipelines. Windows
commands should therefore use PowerShell cmdlets and `-LiteralPath`; macOS and
Linux commands should use POSIX syntax. Native program exit codes are preserved
on every platform.

The shell tool switch also applies to interactive shell shortcuts and automatic
test runs. Configured lifecycle hooks remain subject to their own policy.
When a command requires network isolation, CoBun blocks launch if no native
sandbox can enforce it. Unrestricted Full Access explicitly disables this
sandbox for ordinary commands.

Permission modes balance interruption and control.

- `strict` blocks detected network operations, protected file access and commands
  that cannot be bounded. Other writes and executions require confirmation.
- `normal` allows routine safe work and asks for higher-risk actions.
- `auto` is unrestricted Full Access. Every tool risk is approved without a
  prompt, including dangerous operations, protected files, opaque interpreters,
  paths outside the workspace, and local or private network targets. Filesystem
  tools and commands can act anywhere permitted by your operating-system
  account. Child commands inherit the CoBun process environment, including
  credential variables, while credential values remain redacted from logs and
  model-visible output. A child process that is already running retains its
  inherited environment and operating-system authority until it is stopped,
  even if the session later leaves Full Access. Full Access also skips
  post-write acceptance, dependency-install, auto-repair, and failed
  pre-commit permission prompts. Outside-workspace changes are not covered by
  CoBun checkpoints or rollback. Input validation, bounded output,
  cancellation, timeouts, project hooks, verification contracts, budget limits,
  stalled-loop detection, and the configured final iteration ceiling remain
  active because they are workflow/runtime controls rather than permission
  guards. Periodic iteration checkpoints continue automatically in Full Access
  and never request approval. The default per-task ceiling is 200 rounds and can
  be adjusted up to 1,000 from WebUI Settings or `agent.maxIterations`; an
  administrator policy may impose a lower ceiling. Do not use Full Access for
  unknown repositories or untrusted scripts.
- `plan` keeps work read-only while the approach is developed.

Strict, Normal, and Plan continue to confine built-in filesystem tools to the
workspace or explicitly activated read-only Skill roots. Full Access removes
that permission boundary and resolves filesystem paths against the host.
Before rewinding a structured file edit, CoBun checks that the file still
matches the edit it recorded. If a file changed afterward or its edit was
interrupted before that state was recorded, review the file before restoring.

Context indexing, checkpoints, rollback, project memory, and Git operations
remain workspace-scoped by their function; use filesystem or shell tools when
Full Access work intentionally targets host paths outside the active project.

Hover over the permission mode in the Task header to preview all four modes.
Click a mode to switch, or use the arrow keys and Enter. Choose
**Full access** there or in Settings and confirm the
elevation summary, run `/mode auto` in the terminal, or start a one-shot task
with `cobun --yes`. Interactive choices are remembered per workspace in
`.cobun/state.json`; an administrator-managed policy can still require
approvals and cannot be bypassed.

### Typed lifecycle Hooks

Trusted configuration can attach bounded commands to session, prompt,
permission, tool, compaction, verification, subagent, and stop events:

```yaml
hooks:
  lifecycle:
    preToolUse:
      - command: node scripts/check-write-policy.mjs
        matcher: "write_*"
        timeoutMs: 10000
        onFailure: block
    verificationEnd:
      - command: node scripts/publish-local-summary.mjs
        onFailure: warn
```

Supported events are `sessionStart`, `promptSubmit`, `permissionRequest`,
`preToolUse`, `postToolUse`, `postToolFailure`, `preCompact`, `postCompact`,
`verificationStart`, `verificationEnd`, `subagentStart`, `subagentStop`, and
`stop`. Commands receive `COBUN_HOOK_EVENT`, a bounded
`COBUN_HOOK_PAYLOAD`, and relevant metadata such as `COBUN_TOOL_NAME`,
`COBUN_FILE`, or `COBUN_AGENT_ROLE`. Raw prompts, tool arguments, model output,
and credentials are excluded. `matcher` is a safe glob against the tool, role,
file, status, or event subject. Every Hook still passes through the shared
permission and audit path; untrusted project configuration cannot activate
Hooks. Legacy `preEdit` and `postEdit` remain supported.

In Git workspaces, changes made by `verificationEnd`, `subagentStop`, or `stop`
invalidate a passing verification result. Put hooks that prepare deliverables
before the verification checks.

In `.cobun/verification.json`, `allowedModifiedFiles` checks Git-visible
changes against the start of the task and keeps that baseline across a resume.
A single `*` or `?` matches within one path component. A whole `**` component matches across directories, so `src/**` covers the full source tree. New edits to previously dirty files are checked too. `requiredFiles` checks for
files at the specified paths. A malformed contract fails verification.

For isolated work that explicitly requires an edit, a trusted contract can set
`requireChanges` to `true`. If the agent tries to finish without recording a
workspace change, it can receive one correction within the existing repair and
turn limits. A second empty handoff fails. Leave this off for shared projects
that also handle questions and read-only reviews. Single-agent acceptance tasks
with verification commands and required changes enable it automatically. The
final file comparison still checks the actual paths and contents.

## Task plans and delivery checks

For a task with specific output files, ask CoBun to list the exact files in
`update_plan.deliverables` before making changes. An execution plan can track
up to eight direct edits using relative paths such as `reports/totals.json`.
Omit files that are read only, removed, or produced indirectly by a build.
Use `requiredFiles` in a trusted verification contract for generated artifacts.

Plan checkmarks reflect the agent's progress. The separate file count uses
the verified workspace snapshot. Each promised file must be an observed edit
for the current instruction and a nonempty regular file in that snapshot.
For built-in file writes, edits and patches, CoBun compares the verified
content with the original digest when the tool recorded one. Writing the
same bytes or restoring the original content leaves the file outstanding,
including after resuming a session. Old sessions and untracked external
commands can lack that digest. A passing command alone cannot confirm a missing file. If a file is outstanding,
CoBun asks the agent to reconcile the plan once and blocks completion if the
problem remains. A later user correction can change the scope with an explanation.
File presence cannot establish semantic correctness. Use independent checks
for values, formats and business rules.

The run receipt and WebUI status expose `delivery.confirmed` and
`delivery.outstanding` when an execution plan declares files. On session
reopen, files await fresh verification. Proposal-only plans do not require edits.
When automatic repair is enabled, repeated diagnostics are shortened and the
next attempt receives guidance based on whether the workspace changed.
An error that returns after a different failure prompts a joint check of
both cases. Compaction preserves the most recent diagnostic fingerprint
and the original repair limit. The task card reports paused, stopped and
failed runs separately and lists the first two pending or verified files.

## Multi-agent teams

The isolated planner/coder/reviewer flow uses a reusable provider-neutral team
recipe. `balanced` is the default correctness + security gate, `fast` uses one
correctness reviewer, and `thorough` adds dedicated testing and performance
reviewers. Configure a user default in `~/.cobun/config.yaml`, or use a trusted
project configuration:

```yaml
agent:
  teamPreset: thorough
  maxReviewAttempts: 3
  maxReviewConcurrency: 3
```

All values are schema-bounded. Reviewer budgets are divided from one fixed
review pool, so choosing `thorough` does not multiply the configured run budget
per reviewer. `cobun doctor` reports the effective preset, attempt limit, and
concurrency after global, project, CLI, and managed-policy merging.

Each child has a separate durable Session under `.cobun/agent-sessions` and a
validated Session ID in its `.cobun/agent-runs` record. Those files stay outside
temporary Git worktrees, survive cleanup, and are included in project backups.
Mission Control can resume an individual interrupted child in its original
workspace. A recovered writer still needs integration and review.

The planner can assign two to four writers to disjoint workspace-relative
paths. Each writer uses its own Git worktree. CoBun verifies the files changed
by each writer, integrates each stage and gives dependent writers the resulting
commit. A cycle, overlapping assignments or an invalid structured plan stops
dispatch. A concurrency limit of one runs the writers sequentially, each in
its own worktree. If isolation is unavailable, multi-writer plans stop before
writing. A single assignment or prose plan can still use one coder in the
main workspace unless the profile explicitly requires isolation.

The selected model override and tool restrictions apply to every role,
including reviewers. Additional role and profile restrictions can narrow
the tool list further. During team warmup and in shared-budget sessions,
automatic indexing uses local symbols and text search to avoid separate
embedding requests.

### Running a team from the workspace

In Task mode, open **Run → Tasks**. **Build a plan** limits the current
turn to inspection and session plan updates, including when Full Access is
selected. The following task keeps its own tool policy.

**Parallel improve** uses the saved goal, the latest user instruction and
its corrections, plus the active plan's requirements. Set a goal with
`/goal` or send a task first. The workspace shows the team's assignment
progress, review outcome and spending separately from the main session cost.
Pending charges block recovery. Recent background jobs in this session
can be expanded in the task overview to inspect a redacted output excerpt
or confirm a stop.

For a staged multi-writer task, open the command palette and select
**Pause after first writer stage**. In the same session, select **Resume team**
on the paused card. Keep the saved goal, configuration, tool permissions and
checkout unchanged. The planner must produce at least two independent write
scopes. A paused CLI job without a parent chat appears as a project run.
Continue it from the CLI with the original task.

### Pausing and continuing staged work

For a multi-writer plan, save a verified boundary before starting the next
stage or the final review. Run these commands in the same project.

```sh
cobun --multi --pause-after-stage 1 "Migrate the API and update its consumers"
cobun runs list
cobun runs inspect <run-id>
cobun --multi --resume-run <run-id> "Migrate the API and update its consumers"
```

Replace `<run-id>` with the saved identifier. A pause returns an interrupted
outcome with a nonzero exit code. It keeps the integration worktree intact
and leaves the main checkout untouched. Resume with the same task, model,
tool restrictions and configuration. CoBun checks the Git destination,
saved commit, project files, verification rules and remaining budget.
A successful resume skips planning and finished writers, then runs the
remaining stages, integration checks and review before applying changes.

If a process stops between stages, use `cobun runs recover` followed by
`cobun runs inspect <run-id>` to check for a saved boundary. CoBun clears
the boundary before the next dispatch. A process interrupted during an active
write can require manual inspection. Pending or unpriced charges prevent
automatic continuation. Treat saved run files and worktrees as private
project state.

## Background commands

CoBun can keep long builds, development servers, and file watchers running
without blocking the agent turn. The model starts these through the normal
`bash` approval boundary, receives a task ID immediately, and can wait for
bounded output, list recent tasks, or terminate the complete process tree.
Completion is reported to the TUI, WebUI, JSONL stream, and the next model
iteration. CoBun never relies on shell `&` syntax or unbounded output capture.
Background waits longer than 30 seconds are capped to 30 seconds so a model can
wait efficiently without an avoidable schema failure. In the conversation,
credential-redacted command summaries remain inspectable, while runs of three
or more consecutive read/search/probe steps collapse into a compact tool group;
verification and failures remain individually visible.

Tune the shared runtime in `cobun.config.yaml` when a larger workspace needs
more parallel services or retained output:

```yaml
tools:
  backgroundTasks:
    maxConcurrentTasks: 8
    maxRetainedTasks: 64
    maxOutputBytes: 1048576
    terminateGraceMs: 2000
    awaitOnCompletion: true
    completionWaitMs: 30000
```

With `awaitOnCompletion` enabled, CoBun waits locally for a background result.
An idle polling interval consumes no model call. A new steering instruction can
wake the turn immediately. Set this option to `false` for services you intend
to leave running after a successful turn.

Closing the web page keeps the turn and its jobs running. Reopen the workspace
to see their current status. Stopping an active task turn also stops the process
trees it launched. CoBun waits for termination before reporting the turn's
final status. Services left running by earlier turns or other chats keep their
own lifetime. To stop one of those services, use its task ID in the owning chat.

Mission Control shows task metadata across the workspace. Model tools can
retrieve output only for their own session. The private session journal keeps
a redacted command and up to 8,192 characters each of final stdout and stderr.
The journal keeps the latest 256 terminal receipts with output. Unread completion
notices survive output eviction and restart. CoBun acknowledges a notice after
saving it in the conversation. A host restart restores recorded results. If the previous host exited before
saving an exit result, the job appears as `outcome_unknown`. Deleting a chat or
exiting CoBun reaps the process trees still owned by that runtime.

MCP supports local stdio servers and Streamable HTTP servers. HTTP responses,
SSE messages, tool schemas, and results are bounded and validated. Bearer tokens
come from environment variables; OAuth client-credentials profiles name their
client ID and secret environment variables rather than storing secret values:

```yaml
tools:
  mcp:
    enabled: true
mcpServers:
  docs:
    transport: streamable-http
    url: https://docs.example.com/mcp
    bearerTokenEnv: DOCS_MCP_TOKEN
  migrator:
    transport: stdio
    command: node
    args: [./scripts/migration-server.js]
    requestTimeoutMs: 300000 # long-running MCP operations (default 30000)
    recovery:
      enabled: true
      maxAttempts: 3
      windowMs: 60000
      initialBackoffMs: 250
      maxBackoffMs: 4000
```

`requestTimeoutMs` (1,000–600,000) raises or lowers the per-request timeout
for one server, so long MCP operations such as builds or migrations are not
cut off at the 30-second default.

Stdio servers also have a bounded automatic recovery budget. When a server is
disconnected, CoBun waits with exponential backoff, re-handshakes, refreshes
the tool catalog, and pauses recovery after `maxAttempts` inside `windowMs`.
Set `recovery.enabled: false` or `maxAttempts: 0` for a server that must be
restarted manually. A call that may have reached the server is never replayed
automatically; recovery only prepares the next explicit attempt.

CoBun negotiates the stateless MCP `2026-07-28` protocol while retaining a
dual-era fallback for supported session-oriented 2024/2025 servers. Modern
requests carry the required per-request client metadata and mirrored HTTP
method/name headers; legacy servers continue through `initialize`, session
recovery, pagination restart, and explicit session termination. Tool, resource,
resource-template, and prompt catalogs follow every opaque cursor page with
cycle and total-size bounds. Modern tool schemas may also declare safe mirrored
parameter headers and structured output schemas, both of which CoBun validates
at the trust boundary.

Beyond tools, CoBun consumes two more MCP surfaces when a server advertises
them:

- **Resources** become one read-only `mcp__<server>__read_resource` tool that
  lists discovered URIs and URI templates in its description; disable per
  server with `resources: { enabled: false }`.
- **Prompts** become slash commands: `/mcp__<server>__<prompt>` appears in
  autocomplete, takes `key=value` pairs or free text for declared arguments,
  and expands through `prompts/get` before the turn starts; disable per
  server with `prompts: { enabled: false }`.

MCP connections belong to the active Agent loop rather than one turn. REPL
startup discovers prompt commands before the first input, later turns reuse the
same server processes, and session disposal is the single cleanup boundary.
Legacy stdio `list_changed` notifications coalesce into transactional live
refreshes; Streamable HTTP catalogs refresh at the next user turn or on demand.
Use `/mcp status` to inspect connection, protocol, registered-tool, recovery,
and last-error metadata, or `/mcp refresh [server]` to refresh tools, resources,
and prompts without restarting healthy processes.

For servers requiring a user-consent OAuth flow, configure the
authorization-code mode and log in once:

```yaml
mcpServers:
  jira:
    transport: streamable-http
    url: https://jira.example.com/mcp
    oauth:
      mode: authorization_code
      authorizationUrl: https://auth.example.com/authorize
      tokenUrl: https://auth.example.com/token
      clientIdEnv: JIRA_MCP_CLIENT_ID # public PKCE client: no secret needed
      scope: mcp offline_access
```

```bash
cobun mcp login jira
```

The login runs the PKCE flow against a loopback redirect, prints the URL to
authorize in your browser, and stores only the refresh token — encrypted via
DPAPI on Windows or the keychain/secret-service elsewhere. The runtime then
refreshes access tokens silently; no tokens ever appear in configuration
files. The `client_credentials` mode (machine-to-machine, `clientSecretEnv`
required) continues to work unchanged.

Teams can set `COBUN_MANAGED_POLICY` to an administrator-owned YAML/JSON policy,
or place it at `~/.cobun/policy.yaml`. Policy is applied after user, project,
environment, and CLI settings, so lower-precedence configuration cannot weaken
allowed provider/model lists, minimum permission mode, approvals, network-tool
disablement, budgets, iteration caps, or protected paths.

For organization distribution, the policy file may instead be a signed JSON
bundle containing `schemaVersion`, `policy`, `metadata` (`policyId`, `owner`,
monotonic `revision`, `issuedAt`, optional `expiresAt`), and an Ed25519
`signature`. Pass the administrator-owned public-key map through
`ConfigLoader.loadSync(..., { managedPolicyTrustRoots })`, or set
`COBUN_MANAGED_POLICY_TRUST_ROOTS_FILE` to a private JSON map. Set
`COBUN_MANAGED_POLICY_REQUIRE_SIGNATURE=true` to reject legacy unsigned policy
files. CoBun verifies the canonical policy bytes, key id, future clock skew,
and expiry before applying the policy; the bundle does not itself create an
organization identity or central distribution service.

The Agent also exposes bounded local media/computer-use helpers. `inspect_document`
reads text/CSV/code directly and uses local `pdftotext`, `pandoc`, LibreOffice,
or explicit `ocr: true` with Tesseract (including bounded scanned-PDF pages).
`capture_screenshot` captures a bounded PNG through PowerShell/.NET on Windows,
`screencapture` on macOS, or common Linux utilities. `capture_audio` records a
user-approved, duration-bounded clip through ffmpeg (DirectShow on Windows,
AVFoundation on macOS, PulseAudio on Linux) and stores it only under the
workspace. `inspect_accessibility` reads a bounded, read-only UIA/Accessibility
API/AT-SPI tree for computer-use planning and omits password values; it never
clicks or types. `transcribe_audio` uses only an explicitly installed Whisper
CLI and returns a bounded transcript. It never uploads audio. OCR, recording,
screenshot, transcription, and accessibility operations are explicit
execute/privacy boundaries and report missing dependencies or OS permissions
instead of fabricating success.

### Compare proposals

In Task Center, open **Compare proposals** from a Git project root with a commit.
Choose two or three priced models on the current provider, review the estimated cost and
start the comparison. A refresh during the run reconnects to the existing comparison.
Stop the run to cancel pending proposals. Completed answers stay available.
**Add to draft** appends your chosen answer without sending it. Review the draft before
sending. The edit option is available only when workspace writes need no interactive approval.
You can export a complete patch from a successful run. Project files are never auto-merged.

While a comparison is open, expand **Retry this model** on a failed or stopped result to
review the extra budget before confirming. The other answers stay in place. If the project
snapshot changed, start a new comparison. Under automatic write permissions, eligible text
changes from a live comparison can be reviewed and applied together. Undo is available in
that comparison while the files still match. These actions do not stage or commit changes.
Reopening the project restores the last saved results for the same Task as a read-only
report. No model request is replayed. Keep the local report directory private.

From the CLI, estimate a two-model comparison using configured prices.

```sh
cobun compare "Review the parser" --provider deepseek --models deepseek-flash,deepseek-v4-pro --budget 1
```

The estimate assumes 8,000 input and 2,000 output tokens per model. Append `--run` to send
the prompt to two or three distinct models on one provider. Each receives an equal share of
the USD budget subject to the project limit. Each checkout starts from the same snapshot,
including eligible uncommitted changes. The default tool list is read-only. Adding `--edits`
allows file edits under existing approval rules. Nothing is merged automatically.

Open the printed local report under `.cobun/comparisons/` to review answers, costs and diffs.
A complete text patch can be downloaded for a successful candidate. Review it and run
`git apply --check <patch>` against the intended project before applying it. Check the reported
branch if a preview was incomplete. Keep local reports out of source control.

### Output albums

In Chat or Task, right-click an album item or press Shift+F10. **Go to message** returns
to the original reply, loading older history as needed when a matching reply can be found.
For saved image edits, **Compare with source** lets you inspect the edit alongside
its original when both versions are available in the group.
On an image or video group, **Export group as ZIP**
downloads up to 100 files totaling 64 MiB in one archive. Larger files can be exported
individually. Duplicate filenames are numbered and project folder names are omitted.

### Scheduled inspections

In Task Center, expand **Scheduled inspections** to schedule a read-only check, pause future
runs, refresh recent outcomes or remove a schedule. Use an explicitly priced model.
Start the local daemon with access to the project. The CLI uses the same schedule registry.

```sh
cobun daemon start --root . --background
cobun schedule add "Review recent changes" --at 2030-01-02T09:00:00+08:00 --every 1440 --runs 7 --budget 1 --provider deepseek --model deepseek-flash
cobun schedule list
```

Replace the example timestamp with a future time. Omit both `--every` and `--runs` for one run.
Intervals are elapsed minutes. The total budget is split equally across runs. Estimates and
limits use configured prices and cannot guarantee the provider invoice. Instructions are
stored locally under `~/.cobun/daemon/`. Avoid putting credentials in them.

The local daemon checks schedules about every ten seconds. After downtime it runs only
the latest missed occurrence. It pauses a schedule on failure or uncertain submission.
Use `cobun daemon inspect <task-id>` to investigate, then `cobun schedule pause <id>`,
`cobun schedule resume <id>` or `cobun schedule remove <id>` to manage future runs.
Pausing leaves any current run in progress. Review an uncertain submission before
creating a replacement schedule.

### Daemon controls

The daemon can be used as an authenticated local or remote task control plane:

```text
cobun daemon start --root <workspace> [--cert <pem> --key <pem>]
cobun daemon start --jwks <jwks.json> --issuer https://id.example --audience cobun
cobun daemon submit "run the release checks" --cwd <remote-visible-workspace>
cobun daemon events <task> --follow --jsonl
```

The default token-file principal is local full-admin. An optional offline
RS256/JWKS adapter maps verified scope/role claims to `read`, `submit`,
`control`, and `admin`; it is not a hosted OAuth login. Configure a
`DaemonAuditLog` with `requireAudit` for fail-closed, redacted, hash-chained
local audit records. `FleetCoordinator` is the transport-neutral offload
contract for signed envelopes, worker leases, stale recovery, patch ownership,
and rollback-safe result digests; a deployment still supplies its own cloud
transport, storage, identity, and retention backend.

## Reusable project instructions

Use `COBUN.md` for durable, human-reviewed project guidance. Keep it specific:
build commands, architecture boundaries, coding standards, and required
verification are more useful than broad prose.

Create custom slash commands as Markdown:

- Project: `.cobun/commands/*.md`
- User: `~/.cobun/commands/*.md`

Example `.cobun/commands/review.md`:

```markdown
---
description: Review a target for correctness, security, and missing tests
argumentHint: <path-or-scope>
---

Review $ARGUMENTS. Prioritize concrete bugs, regressions, and missing verification.
```

Invoke it as `/review packages/core`. Templates support `$ARGUMENTS`, `{{args}}`,
and `$1` through `$9`. Project commands override user commands; built-ins cannot
be shadowed.

Create reusable skills as focused folders:

- Versioned project: `.agents/skills/<skill-name>/SKILL.md`
- Local project: `.cobun/skills/<skill-name>/SKILL.md`
- User: `~/.cobun/skills/<skill-name>/SKILL.md`

Use lowercase hyphenated names and YAML frontmatter with `name` and
`description`. Keep the main instructions concise; place detailed domain
material in `references/`, deterministic helpers in `scripts/`, and output
templates in `assets/`. Invoke a skill explicitly with `$skill-name`,
`skill:skill-name`, or `技能:skill-name`.

Automatic activation requires multiple matching topic signals unless the Skill
name itself appears. A single generic word such as `workflow` is insufficient;
explicit `$skill-name` invocation always wins. Automatic repository retrieval
uses a compact independent budget for matches, references, and landmarks. Add
`@codebase` when a task deliberately needs a wider repository review, or
`@no-codebase` to suppress retrieval for that turn.

When an active Skill needs a bundled file, use its collision-free resource
address: `skill://<skill-name>/<relative-path>`. The read, list, glob, and grep
tools all understand these addresses while preserving the Skill directory
boundary. Run `cobun skills validate --deep` to check linked resources,
presentation icons, bundle limits, and symlink/junction safety for every
discovered bundle, including copies shadowed by discovery precedence. To check
one source directory:

```powershell
cobun skills validate --directory .agents/skills/my-skill --deep
```

An explicit directory must exist and contain a `SKILL.md`. The directory
override applies only during validation.

Add optional `agents/openai.yaml` metadata to provide a polished display name,
short description, default prompt, and explicit-only policy:

```yaml
interface:
  display_name: "Release Readiness"
  short_description: "Prepare a safe GitHub release"
  default_prompt: "Use $release-readiness to prepare this version."
policy:
  allow_implicit_invocation: true
```

The Web UI **Settings → Skills** center shows every valid skill and any loading
diagnostics. It can enable or disable the feature, choose automatic or explicit
activation, limit the number of simultaneously active skills, disable
individual skills, refresh the inventory after files change, and place a
Skill's default prompt into the composer with **Use skill**. The same surface
can create a local or versioned project Skill, including its `agents/`,
`references/`, `scripts/`, and `assets/` directories, or a thin Workflow
command without editing frontmatter by hand; newly created workflows appear in
`/` completion immediately. These controls apply to the running CoBun process; use
`cobun.config.yaml` for durable project defaults:

```yaml
skills:
  enabled: true
  activation: auto
  maxActive: 3
  disabled:
    - legacy-review
```

Combine a command with a skill for a reliable lightweight workflow. For
example, a `/release` command can include `Use $cobun-release to process
$ARGUMENTS.` Commands provide the user-facing entry point while the skill owns
the reusable procedure and references.

Compile a completed session into a reviewable Skill with:

```bash
cobun workflow-export <session-id> --name verified-repair --scope versioned
```

Inside the active chat use `/workflow export verified-repair [local|versioned]`.
CoBun derives the objective, plan, tool families, verification evidence, and
failure signals from the already-redacted session trace. It deliberately omits
raw conversation text, historical commands, tool arguments, outputs, diffs,
and absolute paths. The generated Skill must reconstruct current operations
through normal permissions instead of replaying side effects.

A deterministic workflow may return trusted terminal-completion metadata from
its verification tool. The bundled CUMCM finalizer uses this contract only when
the active Skill's `scripts/finalize_project.py` exits successfully and emits
its exact terminal marker. CoBun then withholds tools for one final-report turn so the
Agent cannot accidentally mutate already packaged artifacts. A new user turn
or steering instruction explicitly reopens tools and requires the workflow to
re-finalize any changed delivery.

The bundled `$cumcm-draft` keeps its human-facing `happy/` directory compact:
`main.tex`, `AI工具使用详情.tex`, their final PDFs, and `支撑材料.zip`. Private
state, generated appendices, rendered pages, and compiler caches live under
`.cumcm/`. Projects do not receive a redundant `finalize.py`; the active
versioned Skill owns the trusted build and audit gate and never enters the
appendix or archive.
Finalization rejects a question that still contains only `main.py` or TODO
scaffolding. Result tables and figures use descriptive Chinese filenames and
Chinese headers by default unless the official problem fixes an exact schema.

`cobun extension <manifest> [--json]` validates a versioned, workspace-bound
extension contract. `cobun extension-install`, `extension-list`, and
`extension-remove` manage local installations; privileged contributions require
`--trust`. Manifest lifecycle Hooks also require declared process permission;
after integrity/trust checks they run from a read-only extension root in a
required native sandbox with network denied and credentials stripped. A host
without a native backend fails closed, and administrators can set
`disableExtensionHooks: true`. See the
[extension manifest reference](EXTENSIONS.md) for activation and integrity
rules.

## Automation

Use `cobun exec` for scripts and CI:

```bash
cobun exec "Run the verification contract and fix the failure" --jsonl
cobun exec --resume <session-id> --jsonl
cobun exec "Revise the saved task with this instruction" --resume <session-id> --jsonl
cobun exec - --max-turns 8 --jsonl < task.md
```

When you omit the task or pass `-`, `exec` reads up to 1 MiB of UTF-8 from a pipe.
An explicit task leaves stdin unread. `--resume` with neither a prompt nor piped
text continues an interrupted or paused task from its saved conversation and
model selection. Pass a new instruction to reopen a completed task. Each Task
session has one writable owner. If the session is already open, keep working
in its existing terminal or Web UI, or close it before resuming elsewhere.
`--max-turns` (1–1000) only lowers the effective loop limit for this invocation.

JSONL mode never opens an interactive approval menu. Policy-approved operations
continue; operations that still require approval fail safely. The final event
contains the structured outcome.

|  Code | Meaning                      |
| ----: | ---------------------------- |
|   `0` | completed                    |
|   `2` | task or verification failure |
|   `4` | provider startup failure     |
| `130` | aborted                      |

Use `cobun exec --help` for the complete automation contract.

`cobun eval` reports task completion and verification alongside median time,
tokens/cache use, approval requests, tool failures, denied tools, compactions,
attempts, crash/abort rate, and unintended-file findings. Suite-level
`defaultLimits` can make those reliability signals release gates rather than
dashboard-only statistics.

Use `--baseline .cobun/evaluations/<run-id>.json` to compare a run with prior
same-suite evidence. CoBun rejects a different suite version, fixture hash, or
task set and fails on newly failing tasks or aggregate reliability regressions;
`--max-duration-regression-percent` controls the permitted median-duration
increase. Baselines must be bounded regular files inside the active workspace.

## Updates, backup, cleanup, and uninstall

CoBun checks GitHub Releases once per interactive terminal process without
blocking startup or installing anything. A blinking cat heart indicates an
available update.

```bash
cobun update --check
cobun update                 # asks before installing a standalone CLI update
cobun update --yes           # explicit non-interactive standalone CLI installation
cobun update --channel beta --check
```

In the macOS app, open **Settings → General & Appearance → Software Updates**.
Turn on **Automatically check and download updates** to prepare the installer
in the background when the app opens and every 24 hours while it runs.
Finish running tasks and choose **Restart and update**. This replaces the app and its bundled CLI together.

CoBun checks signed catalogs from GitHub and CNB, compares download speeds and can resume on either site. It reuses matching parts of a cached disk image when possible and verifies the complete SHA-256 digest before installation. Stable installations skip previews. Previews follow their own series until a stable release catches up.

Older installers require a one-time manual replacement. See [Mac installation and recovery](MAC_INSTALL.md) for the steps and startup rollback behavior.

On Windows, open **Settings → Software Updates** to check and download updates. Automatic
checks are off by default. Enabling them checks at startup and every 24 hours.
The verified installer for your architecture stays in memory until installation or exit. Finish running
tasks before clicking **Install update**. CoBun opens your workspace in the
new version and switches the launcher after successful startup. The desktop host updates on the next launch. Keep the
original runtime and `.cobun-updates` together in a writable folder. If your current version expects ZIP updates, quit CoBun and run the matching Setup once.

For a global standalone CLI, CoBun verifies the GitHub archive's SHA-256 digest
before using npm to install the downloaded file into the same prefix. The
terminal `/update` flow can install after confirmation. The Web UI flow checks
only. If installation verification fails, CoBun restores the previous verified
archive. Restart the CLI and reopen `/webui` after updating.

Back up durable project state before moving a codebase or clearing CoBun data:

```bash
cobun backup create
cobun backup create --output ../my-project.cobun-backup.json
cobun backup inspect ../my-project.cobun-backup.json
cobun backup restore ../my-project.cobun-backup.json
cobun backup recover --json
```

The bundle contains project chats, explicit memory, custom commands and skills,
task plans, and verification configuration. It excludes credentials,
regenerable search indexes, caches, temporary runtime state, evaluations, and
old exports. Every file is size-bounded and SHA-256 verified before an archive
is published or restored. Backup creation flushes the complete archive before
replacing the output file. Restore flushes staged files and rollback records
before replacing project files. Directory updates are flushed where supported.
Backups capture committed session database changes, including changes still in
the SQLite write-ahead log. The exporter retries if project files change while
it reads them. Finish active turns before restoring their sessions, even with
`--force`. If a rollback encounters a newer edit, CoBun preserves it and reports
where the previous files can be recovered. If the restore process stops before
commit, the next project launch, backup creation, or restore rolls back its
file changes. After commit, a restart finishes cleanup. To run recovery alone,
use `cobun backup recover`. If someone edited or deleted a destination after
installation, recovery keeps that decision and reports the affected path and
transaction directory. Review the saved original under `previous/` and move the
transaction directory outside `.cobun` once you have reconciled the files.
Interrupted restores created by earlier versions also require manual review.
Restore requires `--force` to replace existing files. Close any session in the
backup before restoring it, including when using `--force`. Restore and recovery
check the destination paths for active sessions and web turns, including those
under previous or custom session directories. Restoring a session snapshot with
`--force` also removes its obsolete journals, queues, and task receipts when those
files are absent from the backup. The restore reports these paths under `removed`
in JSON output and rolls back their removal if installation is interrupted.
Inspection and restore check the structure of session databases. For older
bundles that contain a SQLite journal, CoBun reconstructs the database in a
private temporary directory and installs the recovered main file. A journal
without its matching main file, a damaged WAL header, or conflicting portable
filenames stop the restore before it writes project data. Credential-store and
temporary runtime files are excluded.

Use `cobun sessions retention --max-sessions 50 --json` to preview cleanup in
the configured session directory. Sessions with a live task writer or an in-flight web turn are skipped even
with `--include-active`. Count and byte limits select the least recently updated
eligible sessions first. Applying a preview rechecks the file inventory, file
identities, and modification timestamps before deleting a session, including
when a transcript was replaced with another file of the same length. Generate a
fresh preview for plans saved by versions that did not record a file revision.

Each deletion moves the whole session out of the visible inventory before freeing
its files. If the process stops at that boundary, a subsequent session creation,
resume, chat startup, or confirmed retention run retries the private cleanup.
JSON previews leave pending cleanup untouched.

Preview CoBun-owned data before deletion:

```bash
cobun clean --project
cobun clean --user
cobun clean --all
cobun clean --all --yes --json
```

Cleanup never removes project source, `COBUN.md`, or `cobun.config.yaml`.
Interactive cleanup requires the exact confirmation `DELETE`; non-interactive
cleanup requires `--yes`.

To uninstall a global npm installation, run:

```bash
cobun uninstall
```

Press Enter at the cleanup prompt to keep your data. Choose **yes** for a full local cleanup.
CoBun lists the affected paths and asks for final confirmation. This includes:

- The entire user `~/.cobun` directory and the `.cobun` directories of all accessible registered
  projects, including archived ones. Chats, subagent runs, input history, settings, caches, backups,
  extensions and custom skills inside these directories are permanently removed.
- CoBun's encrypted credentials and its key in the macOS Keychain or other configured system key store.
- Verified CoBun chats in custom session locations inside registered projects. Other files in these
  shared locations are preserved.
- On macOS, CoBun opens Safari to erase its stored drafts, preferences and sign-in cookie at recorded
  Web UI addresses. Close other CoBun tabs and stop their Web UI servers first. An occupied port or an
  unconfirmed Safari cleanup is reported before removing the program.

Project source, `COBUN.md`, `cobun.config.yaml`, unregistered project directories and backups
exported elsewhere stay in place. Reconnect offline project volumes before uninstalling to include
their files. CoBun lists any unavailable paths. Other Safari profiles, other browsers, and older
addresses that CoBun never recorded may contain browser data. For those origins, remove the
`cobun.webui.`-prefixed keys in Web Inspector's Storage tab and close the old CoBun tabs.
Temporary Safari extensions unload when Safari quits.

For unattended removal of just the program, use:

```bash
cobun uninstall --yes
```

## Troubleshooting

| Symptom                            | Check                                                              |
| ---------------------------------- | ------------------------------------------------------------------ |
| `node` or `npm` is not found       | install current Node.js LTS from nodejs.org, then open a new shell |
| `cobun` is not found               | verify npm works; confirm npm's global binary path is on `PATH`    |
| provider is unavailable            | run `cobun doctor --probe` and verify the saved login              |
| expected models are missing        | verify the exact base URL or start Ollama, then refresh            |
| Web UI is disconnected             | return to the owning terminal and run `/webui` again               |
| context is close to its limit      | use `/compact`; CoBun also compacts automatically                  |
| a file edit should be reverted     | inspect `/timeline`, then use `/rewind` or `/rollback`             |
| configuration appears inconsistent | run `cobun config`, then `cobun doctor --json`                     |

For every command and flag, use `cobun --help` or
`cobun <command> --help`. Report security issues through the
[security policy](../SECURITY.md); include the redacted doctor snapshot for
ordinary support issues.
