# Changelog

<a name="release-3-6-0"></a>

## 3.6.0 - 2027-01-01

[![CoBun 3.6.0 · Release Notes](docs/assets/release-3.6.0.svg)](README.md)

### Conversation and workspace

- Search long conversations, quote a selection and keep your place when you return to a message.
- Chat and Task check queued messages before applying edits from another window. Reconnecting after a lost acknowledgement no longer queues the same request again.
- Image and video jobs retain submission records across restarts. A failed download preserves the original request.

### Task execution and recovery

- `cobun compare` estimates the cost of two or three models before running them on the same Git snapshot. Review answers and export text patches from a local report.
- Task Center and `cobun schedule` manage bounded project inspections through the local daemon. Missed runs coalesce and failed inspections pause.
- Desktop background alerts follow confirmed turn results. Activity shows first text latency, cache usage and incomplete cost estimates.
- Parallel tasks can resume from verified assignments after a settled writer failure. Project changes invalidate stale recovery points.
- Rewind checks for concurrent changes and preserves existing file permissions when older checkpoints lack mode information.
- DeepSeek validates tool history before sending a request and rejects conflicting tool details during streaming.

### Distribution

- The macOS build scripts support Developer ID signing and notarization when credentials are configured. The public disk image is not notarized. See the [Mac installation guide](docs/MAC_INSTALL.md).

<a name="release-3-5-8"></a>

## 3.5.8 - 2026-12-24

[![CoBun 3.5.8 · Release Notes](docs/assets/release-3.5.8.svg)](README.md)

A comprehensive polish pass across the desktop UI, interaction craft, cross-platform native shells, and runtime engine.

- **Studio-grade WebUI & typography**: Modularized the desktop stylesheet into 11 focused layout layers, refined the three-column visual hierarchy (translucent warm sidebar, pure white `#ffffff` center canvas, clean alabaster workbench), calibrated a crisp 3-tier weight hierarchy (`400` / `500` / `600`) for macOS `PingFang SC` & SF Pro across Settings, Sidebar, Topbar, Composer, and Workbench, and removed visual noise (heavy drop shadows, focus borders, accidental album drag selections, and link underlines).
- **Fluid interaction & editing polish**: Added tactile Liquid Glass spring dividers with smooth edge snap/collapse, inline user message edit-and-regenerate from any turn, a redesigned opaque Context Picker with zero layout jump and symmetric row metrics, aligned vector sidebar project actions (`+`, pin, archive) with clean pointer-mode dismissal, and left-gutter conversation outline hover preview with arrow-key navigation.
- **Unified macOS, Windows & Linux desktop parity**: Aligned macOS (`NSWindow`, translucent `SidebarMaterial`, `DeskRail`, native project folder drop), Windows (DWM caption, `AppsUseLightTheme` detection, WebView2 `DefaultBackgroundColor`), Linux (GTK4 CSS & WebKitGTK 6.0 `cobunDesktopMode`), and `CoBun Browser` to the unified `#fffefb` / `#191715` startup canvas with live Settings light/dark appearance sync and clean handoff pipe closure.
- **Runtime performance & hardening**: Added fast-path secret redaction, `WeakMap` token projection caching, single-pass retrieval validation with parallel clone-on-write index publication, pre-buffered static WebUI assets with `Content-Length`, a cached allowlisted PDF.js buffer loader, ReDoS-hardened command risk classification, and cached fleet persistence reads.

<a name="first-edition"></a>

## 3.5.7 - 2026-12-17

[![CoBun 3.5.7 · First Edition](docs/assets/first-edition.svg)](README.md)

We’re marking 3.5.7 as CoBun’s **First Edition**. Start with a question in Chat, carry it into Task, and review the changes alongside the conversation that led to them.

- Choose chat, image and video models per conversation. Clear a selection to return to automatic routing. A model that supports the requested output takes precedence over the saved default.
- Set up Google AI Studio with an API key or configure a Google Cloud project for Vertex AI.
- Preview generated media in Chat and Task, inspect project files and switch between the terminal, browser and activity views.
- Resize either sidebar with the same pointer behavior. Review tool calls on a single line, with explicit failure and permission states.
- Improve Mac window dragging around interactive controls and keep the workspace toolbar accessible when it moves inside the window.

## 2.4.3 - 2026-12-16

- Review mission changes in Task, check selected files in isolation and apply the reviewed result with a guarded undo point.
- Compare local edits with proposed changes. Read multi-file Git previews in batches while checking each path.
- Resume interrupted work against its saved revision and inspect the delivered files from the CLI.
- Return to standalone Task after archiving the last desktop project. Recover unsent text and pasted snippets after a failed save on the same browser origin.
- Keep the chat readable as the desktop workbench opens and restore the original layout when it closes.
- Stop retrying when the provider reports exhausted quota or a long cooldown. Keep short transient retries.

## 2.0.0 - 2026-12-16

- Start an isolated mission in Task or with `cobun --mission`. Resume a verified stage by name and check the delivered files with `cobun runs verify`.
- Correct project decisions by key and give temporary instructions an expiration time.
- Add regression and performance reviewers when changes warrant them. Reuse bounded evidence from verified missions while memory is enabled.
- Distinguish tests linked by imports from nearby test candidates found by naming convention.
- Inspect three viewport presets in the embedded Mac browser and return to the original layout.
- Fix a Mac restart hang during installation and distinguish installer verification from workspace shutdown.
- Check Git text conversions during delivery and preserve byte-exact verification on Windows.

See the [2.0 upgrade guide](docs/UPGRADING_2.0.md) for setup, verification and recovery limits.

## 1.2.0 - 2026-12-16

- Resume work with current project rules and user corrections. Verification belongs to the latest edits. CoBun can request a fresh check after further changes and stops if the same revision remains unverified.
- Carry relevant earlier user instructions into long Chat sessions. Independent web reads run together, duplicate requests share successful results and the saved reply excludes tool preambles.
- Find code with Chinese phrases and mixed-language queries. Results favor passages matching several clues and include source lines around the match.
- Keep a manually selected model for summaries and commit messages. A free-only default stays on its model during task retries. Conflicting provider blocks stop before tool execution.
- Leave a project empty, pin or archive it, and start a conversation when ready. An unsent conversation stays out of history. Dragging across the left edge toggles pinning.
- Check stable Windows and CLI updates through signed metadata when GitHub is rate limited. Windows can retry downloads on CNB and the CLI can retry on npm with the same size and SHA-256 checks.
- Install on Ubuntu 24.04 or newer with amd64 and arm64 desktop packages. Windows 11 25H2 or newer has native x64 and ARM64 Setup installers and restores the workspace at display-aware dimensions.
- Move to the Apple silicon disk image on macOS 26 or later. Quit the older app and [replace it once](docs/MAC_INSTALL.md). Subsequent Mac updates can reuse verified blocks across GitHub and CNB. The disk image lacks Apple notarization.

## 1.1.1 - 2026-12-15

- Keep Chat and Task running in the background as you switch projects. Expand several projects and drag projects and conversations to reorder them. CoBun remembers the order after restart.
- Review files, context, changes and outputs alongside your conversation. Open a native terminal in the Mac app and keep separate sessions for each project.
- Restore interrupted tasks, coordinate writes to shared workspaces and follow related tests from the current checkout.
- Check signed Mac updates across GitHub and CNB, resume interrupted downloads and recover the installed app after a failed upgrade.
- Update directly from 1.0.0 on Mac or Windows via GitHub. Windows x64 users can also download the standalone installer or portable ZIP.

## 1.1.0-preview.1 - 2026-12-15

- Follow previews of this release until its stable build is available. Keep stable installations on the stable channel.
- Recover the Mac workspace after a renderer exit and allow active workers to finish shutdown.
- Preview independent Chat and Task runs across projects. Switch conversations while work continues and keep multiple project groups expanded.
- Isolate task workers, coordinate workspace writes, and restore interrupted sessions with their recorded progress.
- Trace callers and related tests from the current checkout. Share index work, keep search results diverse, and reduce repeated reads.

## 1.0.0 - 2026-12-14

- Launch CoBun in a standalone Windows x64 window with Start menu and desktop shortcuts. Setup includes Node.js and installs WebView2 Runtime when needed.
- Use Chat and Task on Windows and macOS. Move conversations between projects, switch providers and combine custom model IDs with automatic discovery.
- Install this release manually once to move from the previous release series. Profiles, conversations and project directories keep their existing locations. The new update channel uses `cobun-v` tags.
