# CoBun Web UI runtime

This directory owns the loopback Web UI launched by the interactive `/webui`
command. The desktop app and browser share the [workspace presentation](../../workspace-ui/README.md).
This directory hosts it and implements the authenticated local API.

`/webui` launches the authenticated URL in Safari on macOS or the default browser on Windows;
`/webui --no-open` displays a terminal hyperlink without launching a browser.
`WebUiBrowserLauncher.ts` validates the loopback authentication URL before
using a bounded native launcher, never invokes a shell, and suppresses native
errors that could contain the credential. Browser launch failure leaves the
WebUI server running. `cobun webui --open` provides the same flow from a shell.
[WebUiClientAuthentication.ts](../../workspace-ui/WebUiClientAuthentication.ts) also handles links delivered to an already-open
unauthenticated tab: a valid token fragment reloads the same page through its
existing bootstrap path, preserving the saved draft.

## File map

| Area                 | Files                     | Responsibility                                                         |
| -------------------- | ------------------------- | ---------------------------------------------------------------------- |
| Public surface       | `index.ts`                | Stable imports used by the terminal runtime.                           |
| Process facade       | `WebUiServer.ts`          | Public start/stop/argument API and current-instance pointer.           |
| Server lifecycle     | `WebUiRuntime.ts`         | Per-instance HTTP routing, authentication, turns, and shutdown.        |
| Event stream         | `WebUiEventStream.ts`     | Per-instance SSE clients, heartbeat, and event-bus bridge.             |
| Server contracts     | `WebUiContracts.ts`       | Shared loop, settings, handle, and active-turn types.                  |
| Browser-safe data    | `WebUiData.ts`            | Status, settings, and message serialization.                           |
| Activity and outputs | `WebUiReview.ts`          | Bounded history, safe file paths and successful media receipts.        |
| Confirmations        | `WebUiApprovalContent.ts` | Validated, redacted previews shared by pending requests and snapshots. |
| HTTP boundary        | `WebUiHttp.ts`            | Response headers, bootstrap cookie, and bounded JSON bodies.           |
| Security boundary    | `WebUiSecurity.ts`        | Authentication, event allowlisting, and redaction.                     |
| Presentation host    | `WebUiShell.ts`           | Supplies launch metadata and serves the workspace HTML and assets.     |
| Regression tests     | `*.test.ts`               | Assembly order, syntax, API, lifecycle, data, and security.            |

## Change boundaries

- Keep layout and keyboard interaction in the [workspace UI](../../workspace-ui/README.md). The UI calls the existing HTTP and event routes.
- Register new endpoints in [the workspace protocol](../../workspace-protocol/Routes.ts).
  The host matches the method and path, applies authentication and the declared body format,
  and dispatches the same operation name used by the browser.
- Browser-facing inputs belong behind strict Zod schemas in `WebUiRequestSchemas.ts`,
  consumed by `WebUiRuntime.ts`.
- `WebUiClientEventRouting.ts` owns the typed, pure session/turn event filter.
  Its browser fragment must remain self-contained: do not introduce server imports
  or closure dependencies into the serialized function.
- Scoped event envelopes retain producer identity through `WebUiEventStream.ts`;
  events from a different session cannot be relabeled as the active chat.
- Keep `WebUiClient.ts` and `WebUiStyles.ts` as composition-only entrypoints;
  add behavior or CSS to the focused fragment that owns it.
- `WebUiClientWorkbench.ts` and `styles/WebUiWorkbenchStyles.ts` own the shared
  nonmodal Safari / Changes / Run workspace: tab selection, focus/split mode,
  temporary navigation collapse and keyboard/pointer resizing. Hidden panels
  retain their DOM and scroll positions. Focused/narrow mode labels its hide
  action Back to chat and returns keyboard focus to the preserved draft;
  split mode retains the original launcher-focus restoration.
  Settings remain an independent modal;
  `WebUiClientInspector.ts` owns its focus containment and the run subtabs.
  Model/provider controls live with the composer, and navigation stays project-focused.
- `WebUiWorkflowForm.ts`, `WebUiClientWorkflow.ts`, and
  `styles/WebUiCapabilitiesStyles.ts` own workflow authoring and capability
  presentation. Browser stage validation provides localized feedback; the
  server's `WorkflowStagesSchema` remains authoritative. Keep their accepted
  inputs aligned through `WebUiClientWorkflow.test.ts`.
- `WebUiWorkflowDependencies.ts` checks the complete Skill registry, independently
  of the bounded display catalog. Dependency state in the UI is advisory; runtime
  preflight remains authoritative. Preserve undisplayed disabled Skills when saving
  toggles, and serialize Skill settings to avoid stale catalog writes.
- One-click Skill prompts retain explicit invocation. Draft policies never become
  actionable through the UI, and activation feedback identifies truncated resources
  using the active `skill://` namespace.
- `WebUiData.ts` assembles browser-safe snapshots. `WebUiReview.ts` keeps 100 recent tool calls and 80 file changes. It builds `review.outputs` before truncating the activity lists, retaining up to 300 distinct media paths and 300 deliverables. Recent deletions take precedence over older generation receipts.
- `WebUiSecurity.ts` owns authentication and redaction. Route handlers delegate projection and validation to those modules.
- Runtime instances are single-use. Never move token, turn, SSE client, or
  event-bridge state back to module globals; late work from a stopped instance
  must remain unable to affect its replacement.
  The process facade serializes starts and stops and only reuses a listening instance.
- Never expose the launch token, provider credentials, tool arguments, raw tool
  results, internal context messages, stack traces, or credential-bearing URLs.
- Keep the server bound to `127.0.0.1`; retain host/origin checks, strict CSP,
  the HttpOnly bootstrap cookie, request limits, and the SSE client cap.
- A turn must finish in exactly one state: `completed`, `failed`, or `aborted`.
  Chat submissions and Task actions use one admission and completion path.
- Terminal and browser turns share `../RunCoordinator.ts`, wired through
  `../CommandRouter.ts`; do not create a second execution path around it.
  Hold that coordinator while applying browser settings that can replace the active provider.
- Update Chinese and English copy together. Closed mobile drawers and the
  inspector must remain inert and keyboard-safe.

## Team execution

`WebUiTeam.ts` freezes the current objective before the generated launcher
message enters history. `WebUiTurns.ts` includes the run ID in the retry identity
for a staged resume. The browser supplies no replacement plan or budget.
The owning session, turn and run determine which assignments appear as current.
Project-only checkpoints retain their CLI provenance. Child recovery and
whole-team continuation use separate core admission paths.

Background task queries and stops require the active session and one exact
task ID. The status stream contains metadata only. Output is fetched on
demand, redacted and bounded separately for stdout and stderr.

## Focused verification

From the repository root:

```bash
pnpm test:webui
pnpm verify:webui
```

Run `pnpm verify` before handing off changes that affect the agent loop,
configuration, provider events, session history, or packaging.

## Browser type migration

Authentication transport (`WebUiClientTransport`), event-frame validation
(`WebUiClientEventRouting`), Safari workspace handoff (`editors/safari`)
and workflow authoring (`WebUiClientWorkflow`) use strictly checked TypeScript
controllers. Their serialized factory wiring retains the existing single asset,
CSP and authenticated runtime. The remaining presentation shell is a compatibility
layer under a non-growing `String.raw` budget, not a fully typed application.

`typecheck:webui-client` now checks the entire CLI package, including controller
and integration tests. Keep the assembled-script reference check and real-browser
keyboard, viewport, authentication and cancellation tests when moving a boundary.

Provider requests are validated by [the HTTP adapter](WebUiProviderRoute.ts). The [provider service](../providers/ProviderAuthService.ts) manages profiles and credentials. The [wire contract](../../workspace-protocol/ProviderAuth.ts) defines the request and public result.
