import { bindMessageQuote, quoteInsertion, continueQuote } from "./conversation/MessageQuote.js";
import { renderUiIcon } from "./WebUiIcon.js";
import { WORKBENCH_DESK_SCRIPT } from "./WorkbenchDesk.js";
import { bindWorkspacePanels } from "./bootstrap/WorkspacePanels.js";
import { PROVIDER_AUTH_PRESETS, resolveProviderName } from "../workspace-protocol/ProviderAuth.js";
import { WORKSPACE_ROUTES } from "../workspace-protocol/Routes.js";
import { projectPathKey } from "../workspace-protocol/ProjectHandoff.js";
import { bindProjectArchive } from "./WebUiProjectArchive.js";
import { sidebarPinKey } from "../workspace-protocol/SidebarOrder.js";
import { createPinnedSidebar } from "./WebUiPinnedSidebar.js";
import { createProviderAuthController } from "./WebUiClientProviderAuth.js";
import { bindProviderModels } from "./ProviderModels.js";
import { createForkUi } from "./WebUiForkUi.js";
import { bindMessageOutline } from "./WebUiMessageOutline.js";
import {
  createToolNameFormatter,
  formatToolRowContext,
  isBatchableToolBlock,
  isWebSearchToolName,
  mountStreamingToolCard,
  renderToolStatusIcon,
  shouldFoldToolSequence,
} from "./WebUiToolTimeline.js";
import { WEB_UI_CLIENT_BROWSER_SCRIPT } from "./browser-preview/BrowserController.js";
import { bindHoverCards } from "./WebUiHoverCards.js";
import { createNavigationRows, projectFolderHints } from "./WebUiNavigationRows.js";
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
import { bindComparison } from "./activity/ComparisonPanel.js";
import { bindInspections } from "./activity/InspectionPanel.js";
import { WEB_UI_CLIENT_MISSION_CONTROL_SCRIPT } from "./WebUiClientMissionControl.js";
import { WEB_UI_CLIENT_PALETTE_SCRIPT } from "./WebUiClientPalette.js";
import { WEB_UI_CLIENT_SELECT_SCRIPT } from "./WebUiClientSelect.js";
import { createSessionSync } from "./WebUiClientConnection.js";
import { WEB_UI_CLIENT_SESSION_SCRIPT } from "./WebUiClientSession.js";
import { WEB_UI_CLIENT_SLASH_COMMANDS_SCRIPT } from "./WebUiClientSlashCommands.js";
import { WEB_UI_CLIENT_AUTHENTICATION_SCRIPT } from "./WebUiClientAuthentication.js";
import { WEB_UI_CLIENT_SPECIMENS_SCRIPT } from "./WebUiClientSpecimens.js";
import { WEB_UI_CLIENT_DESKTOP_POLISH_SCRIPT } from "./WebUiClientDesktopPolish.js";
import { MODEL_PICKER_SCRIPT } from "./model-picker/Picker.js";
import { WEB_UI_CLIENT_WORKSPACE_PICKER_SCRIPT } from "./WebUiClientWorkspacePicker.js";
import { WEB_UI_MOVE_CHAT_DIALOG_SCRIPT } from "./conversation/MoveChatDialog.js";

const WEB_UI_CLIENT_PREAMBLE = String.raw`(() => {
  'use strict';

`;

const WEB_UI_CLIENT_EPILOGUE = String.raw`})();
`;

const clientBody = [
  `const workspaceRoutes = ${JSON.stringify(WORKSPACE_ROUTES)};`,
  `const onShortcutKeydown = ${onShortcutKeydown.toString()};`,
  `document.addEventListener("mousedown", ${focusActivatedButton.toString()});`,
  `document.documentElement.dataset.inputMode = "pointer";`,
  `document.addEventListener("pointerdown", () => { document.documentElement.dataset.inputMode = "pointer"; }, true);`,
  `document.addEventListener("keydown", (event) => { if (event.metaKey || event.ctrlKey) return; if (event.key === "Tab") { document.documentElement.dataset.inputMode = "keyboard"; return; } if (event.altKey) return; if (event.key !== "ArrowUp" && event.key !== "ArrowDown" && event.key !== "ArrowLeft" && event.key !== "ArrowRight") return; const target = event.target instanceof Element ? event.target : null; if (target && target.closest("input, textarea, [contenteditable]")) return; document.documentElement.dataset.inputMode = "keyboard"; }, true);`,
  WEB_UI_CLIENT_FOUNDATION_SCRIPT,
  WEB_UI_CLIENT_DRAFTS_SCRIPT,
  WEB_UI_CLIENT_WORKBENCH_SCRIPT,
  WEB_UI_CLIENT_INSPECTOR_SCRIPT,
  `const createHover = (${bindHoverCards.toString()})();`,
  WEB_UI_CLIENT_SELECT_SCRIPT,
  WEB_UI_CLIENT_APPROVAL_SCRIPT,
  WEB_UI_CLIENT_ATTACHMENTS_SCRIPT,
  WEB_UI_CLIENT_CONTEXT_SCRIPT,
  WEB_UI_CLIENT_THINKING_SCRIPT,
  `const isWebSearchToolName = ${isWebSearchToolName.toString()};\n`
  + `const isBatchableToolBlock = ${isBatchableToolBlock.toString()};\n`
  + `const shouldFoldToolSequence = ${shouldFoldToolSequence.toString()};\n`
  + `const renderToolStatusIcon = ${renderToolStatusIcon.toString()};\n`
  + `const formatToolRowContext = ${formatToolRowContext.toString()};\n`
  + `const mountStreamingToolCard = ${mountStreamingToolCard.toString()};\n`,
  WEB_UI_CLIENT_MESSAGES_SCRIPT,
  WEB_UI_CLIENT_HISTORY_SCRIPT,
  WEB_UI_CLIENT_CAPABILITIES_SCRIPT,
  WEB_UI_CLIENT_WORKFLOW_SCRIPT,
  `const displayToolName = (${createToolNameFormatter.toString()})(stageCopy, copy.tool);`,
  WEB_UI_CLIENT_MISSION_CONTROL_SCRIPT,
  `const syncInspections = (${bindInspections.toString()})(api, stageCopy);`,
  WEB_UI_CLIENT_EVENT_ROUTING_SCRIPT,
  WEB_UI_CLIENT_STREAM_PARSER_SCRIPT,
  `const projectFolderHints = ${projectFolderHints.toString()};`,
  `const projectPathKey = ${projectPathKey.toString()};`,
  `const reconcileNavigation = (${createNavigationRows.toString()})();`,
  `const sessionSync = (${createSessionSync.toString()})({
    state, loadStatus, loadSlashCommands, updateSendButtonState,
    report: error => showToast(error.message || String(error), 'error'),
  });`,
  `const { projectArchive, pinnedSidebar, providerAuth, forkUi } = (${bindWorkspacePanels.toString()})(
    { state, getLanguage: () => language, api, loadStatus, loadSettingsCatalog, sessionSync, updateSession, showToast, projectPathKey, workspaceName, flushDraft: () => flushComposerDraft(), reconnect: () => { connectEvents(true); void loadSlashCommands(); } },
    { archive: ${bindProjectArchive.toString()}, sidebar: ${createPinnedSidebar.toString()}, pinKey: ${sidebarPinKey.toString()}, provider: ${createProviderAuthController.toString()}, modelEditor: ${bindProviderModels.toString()}, resolveProviderName: ${resolveProviderName.toString()}, fork: ${createForkUi.toString()} },
    ${JSON.stringify(PROVIDER_AUTH_PRESETS)}
  );`,
  `const syncComparison=(${bindComparison.toString()})(api,stageCopy,()=>elements.prompt.value,text=>{
    if(!state.ready || state.sessionChanging || state.projectLaunchPending || elements.prompt.disabled)return false;
    setComposerValue([elements.prompt.value,text].filter(Boolean).join('\\n\\n'));
    return true;
  });`,
  WEB_UI_CLIENT_SESSION_SCRIPT,
  WEB_UI_CLIENT_SLASH_COMMANDS_SCRIPT,
  WEB_UI_CLIENT_PALETTE_SCRIPT,
  WEB_UI_CLIENT_AUTHENTICATION_SCRIPT,
  `(${bindMessageOutline.toString()})(createHover);`,
  WEB_UI_CLIENT_BROWSER_SCRIPT,
  WEB_UI_CLIENT_SPECIMENS_SCRIPT,
  WEB_UI_CLIENT_DESKTOP_UPDATE_SCRIPT,
  WEB_UI_CLIENT_COMPOSER_INTERACTIONS_SCRIPT,
  `(${bindMessageQuote.toString()})({
    elements, available: () => state.ready && !state.sessionChanging && !state.projectLaunchPending && !elements.prompt.disabled,
    t: stageCopy, warn: text => showToast(text, 'warning'), icon: ${
      JSON.stringify(renderUiIcon("steer"))
    }
  }, ${quoteInsertion.toString()}, ${continueQuote.toString()});`,
  WEB_UI_CLIENT_WORKSPACE_PICKER_SCRIPT,
  WEB_UI_CLIENT_DESKTOP_POLISH_SCRIPT,
  MODEL_PICKER_SCRIPT,
  WORKBENCH_DESK_SCRIPT,
  WEB_UI_MOVE_CHAT_DIALOG_SCRIPT,
  WEB_UI_CLIENT_BINDINGS_SCRIPT,
  WEB_UI_CLIENT_EPILOGUE,
].join("");

/** Inject a static, dependency-free classifier once when assembling the browser bundle. */
export function createWebUiClientScript(
  mediaIntent: (text: string) => { kind: "image" | "video" | "progress" } | undefined,
) {
  return WEB_UI_CLIENT_PREAMBLE + "const mediaIntent = " + mediaIntent.toString() + ";\n"
    + clientBody;
}
