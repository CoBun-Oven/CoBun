# CoBun Web UI runtime

This directory owns the loopback Web UI launched by the interactive `/webui`
command. Keep browser code here so terminal orchestration in the parent
`runtime/` directory does not accumulate presentation details.

`/webui` launches the authenticated URL in Safari on macOS;
`/webui --no-open` displays a terminal hyperlink without launching a browser.
`WebUiBrowserLauncher.ts` validates the loopback authentication URL before
using a bounded native launcher, never invokes a shell, and suppresses native
errors that could contain the credential. Browser launch failure leaves the
WebUI server running. `cobun webui --open` provides the same flow from a shell.
`WebUiClientAuthentication.ts` also handles links delivered to an already-open
unauthenticated tab: a valid token fragment reloads the same page through its
existing bootstrap path, preserving the saved draft.

## File map

| Area                  | Files                                                                                                                                          | Responsibility                                                                                                            |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Public surface        | `index.ts`                                                                                                                                     | Stable imports used by the terminal runtime.                                                                              |
| Process facade        | `WebUiServer.ts`                                                                                                                               | Public start/stop/argument API and current-instance pointer.                                                              |
| Server lifecycle      | `WebUiRuntime.ts`                                                                                                                              | Per-instance HTTP routing, authentication, turns, and shutdown.                                                           |
| Event stream          | `WebUiEventStream.ts`                                                                                                                          | Per-instance SSE clients, heartbeat, and event-bus bridge.                                                                |
| Server contracts      | `WebUiContracts.ts`                                                                                                                            | Shared loop, settings, handle, and active-turn types.                                                                     |
| Browser-safe data     | `WebUiData.ts`                                                                                                                                 | Status, settings, and message serialization.                                                                              |
| HTTP boundary         | `WebUiHttp.ts`                                                                                                                                 | Response headers, bootstrap cookie, and bounded JSON bodies.                                                              |
| Security boundary     | `WebUiSecurity.ts`                                                                                                                             | Authentication, event allowlisting, and redaction.                                                                        |
| Desktop layout        | `layout/desktop.html`, `layout/desktop.css`, `WebUiPage.ts`                                                                                    | Shared browser and desktop template, layout rules, and localized slots.                                                   |
| Client assembly       | `WebUiClient.ts`                                                                                                                               | Ordered composition of the browser script fragments.                                                                      |
| Client implementation | `WebUiClientFoundation.ts`, `WebUiClientInspector.ts`, `WebUiClientMessages.ts`, `WebUiClientMissionControl.ts`, `WebUiClientSlashCommands.ts` | Shared state, inspector lifecycle, message/stream rendering, task and child-agent controls, and composer slash discovery. |
| Client orchestration  | `WebUiClientSession.ts`, `WebUiClientBindings.ts`                                                                                              | API/SSE lifecycle, events, shortcuts, and initialization.                                                                 |
| Style assembly        | `WebUiStyles.ts`                                                                                                                               | Ordered composition of the CSS fragments.                                                                                 |
| Style implementation  | `styles/*.ts`                                                                                                                                  | Foundation, shell, conversation, composer, inspector, feedback, and responsive rules.                                     |
| Regression tests      | `*.test.ts`                                                                                                                                    | Assembly order, syntax, API, lifecycle, data, and security.                                                               |

## Change boundaries

- Start layout changes in `layout/desktop.html` and `layout/desktop.css` for both
  the native window and browser. Keep Chat, Task, the composer, workbench,
  settings, and command palette bound to the existing Web UI routes. Use the
  WebKit fixtures to design against representative results without calling a
  model or search provider.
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
- Keep browser-safe serialization in `WebUiData.ts` and authentication or
  redaction in `WebUiSecurity.ts`; route handlers should only orchestrate them.
- Runtime instances are single-use. Never move token, turn, SSE client, or
  event-bridge state back to module globals; late work from a stopped instance
  must remain unable to affect its replacement.
- Never expose the launch token, provider credentials, tool arguments, raw tool
  results, internal context messages, stack traces, or credential-bearing URLs.
- Keep the server bound to `127.0.0.1`; retain host/origin checks, strict CSP,
  the HttpOnly bootstrap cookie, request limits, and the SSE client cap.
- A turn must finish in exactly one state: `completed`, `failed`, or `aborted`.
- Terminal and browser turns share `../RunCoordinator.ts`, wired through
  `../CommandRouter.ts`; do not create a second execution path around it.
- Update Chinese and English copy together. Closed mobile drawers and the
  inspector must remain inert and keyboard-safe.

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
