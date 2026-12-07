import { WORKSPACE_ROUTES, projectPathKey } from "../workspace-protocol.js";
import { bindProjectArchive } from "./WebUiProjectArchive.js";
import { WEB_UI_CLIENT_BROWSER_SCRIPT } from "./WebUiClientBrowser.js";
import {
  bindWorkspaceLocation,
  createNavigationRows,
  projectFolderHints,
} from "./WebUiNavigationRows.js";
import { WEB_UI_CLIENT_DRAFTS_SCRIPT } from "./WebUiClientDrafts.js";
import { WEB_UI_CLIENT_COMPOSER_INTERACTIONS_SCRIPT } from "./WebUiClientComposerInteractions.js";
import { WEB_UI_CLIENT_BINDINGS_SCRIPT } from "./WebUiClientBindings.js";
import { WEB_UI_CLIENT_DESKTOP_UPDATE_SCRIPT } from "./WebUiClientDesktopUpdate.js";
import {
  WEB_UI_CLIENT_EVENT_ROUTING_SCRIPT,
  WEB_UI_CLIENT_STREAM_PARSER_SCRIPT,
} from "./WebUiClientEventRouting.js";
import { WEB_UI_CLIENT_CAPABILITIES_SCRIPT } from "./WebUiClientCapabilities.js";
import { WEB_UI_CLIENT_WORKFLOW_SCRIPT } from "./WebUiClientWorkflow.js";
import { WEB_UI_CLIENT_APPROVAL_SCRIPT } from "./WebUiClientApproval.js";
import { WEB_UI_CLIENT_ATTACHMENTS_SCRIPT } from "./WebUiClientAttachments.js";
import { WEB_UI_CLIENT_CONTEXT_SCRIPT } from "./WebUiClientContext.js";
import {
  focusActivatedButton,
  onShortcutKeydown,
  WEB_UI_CLIENT_FOUNDATION_SCRIPT,
} from "./WebUiClientFoundation.js";
import { WEB_UI_CLIENT_HISTORY_SCRIPT } from "./WebUiClientHistory.js";
import { WEB_UI_CLIENT_INSPECTOR_SCRIPT } from "./WebUiClientInspector.js";
import { WEB_UI_CLIENT_WORKBENCH_SCRIPT } from "./WebUiClientWorkbench.js";
import { WEB_UI_CLIENT_THINKING_SCRIPT } from "./WebUiClientThinking.js";
import { WEB_UI_CLIENT_MESSAGES_SCRIPT } from "./WebUiClientMessages.js";
import { WEB_UI_CLIENT_MISSION_CONTROL_SCRIPT } from "./WebUiClientMissionControl.js";
import { WEB_UI_CLIENT_PALETTE_SCRIPT } from "./WebUiClientPalette.js";
import { WEB_UI_CLIENT_SELECT_SCRIPT } from "./WebUiClientSelect.js";
import { WEB_UI_CLIENT_SESSION_SCRIPT } from "./WebUiClientSession.js";
import { WEB_UI_CLIENT_SLASH_COMMANDS_SCRIPT } from "./WebUiClientSlashCommands.js";
import { WEB_UI_CLIENT_AUTHENTICATION_SCRIPT } from "./WebUiClientAuthentication.js";
import { WEB_UI_CLIENT_SPECIMENS_SCRIPT } from "./WebUiClientSpecimens.js";
import { WEB_UI_CLIENT_DESKTOP_POLISH_SCRIPT } from "./WebUiClientDesktopPolish.js";
import { WEB_UI_CLIENT_WORKSPACE_PICKER_SCRIPT } from "./WebUiClientWorkspacePicker.js";

const WEB_UI_CLIENT_PREAMBLE = String.raw`(() => {
  'use strict';

`;

const WEB_UI_CLIENT_EPILOGUE = String.raw`})();
`;

/** Browser-side controller served as a same-origin static asset. */
export const WEB_UI_CLIENT_SCRIPT = [
  WEB_UI_CLIENT_PREAMBLE,
  `const workspaceRoutes = ${JSON.stringify(WORKSPACE_ROUTES)};`,
  `const onShortcutKeydown = ${onShortcutKeydown.toString()};`,
  `document.addEventListener("mousedown", ${focusActivatedButton.toString()});`,
  `document.addEventListener("pointerdown", () => { document.documentElement.dataset.inputMode = "pointer"; }, true);`,
  `document.addEventListener("keydown", (event) => { if (!event.altKey && event.key !== "Shift" && event.key !== "Control" && event.key !== "Meta") document.documentElement.dataset.inputMode = "keyboard"; }, true);`,
  WEB_UI_CLIENT_FOUNDATION_SCRIPT,
  WEB_UI_CLIENT_DRAFTS_SCRIPT,
  WEB_UI_CLIENT_WORKBENCH_SCRIPT,
  WEB_UI_CLIENT_INSPECTOR_SCRIPT,
  WEB_UI_CLIENT_SELECT_SCRIPT,
  WEB_UI_CLIENT_APPROVAL_SCRIPT,
  WEB_UI_CLIENT_ATTACHMENTS_SCRIPT,
  WEB_UI_CLIENT_CONTEXT_SCRIPT,
  WEB_UI_CLIENT_THINKING_SCRIPT,
  WEB_UI_CLIENT_MESSAGES_SCRIPT,
  WEB_UI_CLIENT_HISTORY_SCRIPT,
  WEB_UI_CLIENT_CAPABILITIES_SCRIPT,
  WEB_UI_CLIENT_WORKFLOW_SCRIPT,
  WEB_UI_CLIENT_MISSION_CONTROL_SCRIPT,
  WEB_UI_CLIENT_EVENT_ROUTING_SCRIPT,
  WEB_UI_CLIENT_STREAM_PARSER_SCRIPT,
  `const projectFolderHints = ${projectFolderHints.toString()};`,
  `const projectPathKey = ${projectPathKey.toString()};`,
  `const reconcileNavigation = (${createNavigationRows.toString()})();`,
  `const projectArchive = (${bindProjectArchive.toString()})(
    (action, projectId) => api('changeProject', { json: { action, projectId } }), {
      ready: () => state.ready && !state.busy && !state.sessionChanging && !state.projectLaunchPending,
      pending: value => { state.projectLaunchPending = value; updateSendButtonState(); },
      reload: () => loadStatus(),
      success: action => showToast(action === 'archive' ? copy.projectArchived : copy.projectRestored, 'success'),
      error: message => showToast(message, 'error'),
    });`,
  WEB_UI_CLIENT_SESSION_SCRIPT,
  WEB_UI_CLIENT_SLASH_COMMANDS_SCRIPT,
  WEB_UI_CLIENT_PALETTE_SCRIPT,
  WEB_UI_CLIENT_AUTHENTICATION_SCRIPT,
  `(${bindWorkspaceLocation.toString()})(byId('workspaceLocation'));`,
  WEB_UI_CLIENT_BROWSER_SCRIPT,
  WEB_UI_CLIENT_SPECIMENS_SCRIPT,
  WEB_UI_CLIENT_DESKTOP_UPDATE_SCRIPT,
  WEB_UI_CLIENT_COMPOSER_INTERACTIONS_SCRIPT,
  WEB_UI_CLIENT_WORKSPACE_PICKER_SCRIPT,
  WEB_UI_CLIENT_DESKTOP_POLISH_SCRIPT,
  WEB_UI_CLIENT_BINDINGS_SCRIPT,
  WEB_UI_CLIENT_EPILOGUE,
].join("");
