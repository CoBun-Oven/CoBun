import { contextMeterReading, formatUsageCost } from "./WebUiClientRuntimeStatus.js";
import { createTurnSender } from "./WebUiClientTurnIntents.js";
import { createToolNameFormatter } from "./WebUiToolTimeline.js";
import { clientCopy } from "./WebUiClientCopy.js";
import { Linter } from "eslint";
import globals from "globals";
import { describe, expect, it } from "../../../../scripts/testing/support.mjs";

import { WEB_UI_CLIENT_SCRIPT } from "../runtime/webui/WebUiShell.js";
import { WEB_UI_CLIENT_BINDINGS_SCRIPT } from "./WebUiClientBindings.js";
import { WEB_UI_CLIENT_APPROVAL_SCRIPT } from "./WebUiClientApproval.js";
import { WEB_UI_CLIENT_ATTACHMENTS_SCRIPT } from "./WebUiClientAttachments.js";
import { WEB_UI_CLIENT_CAPABILITIES_SCRIPT } from "./WebUiClientCapabilities.js";
import { WEB_UI_CLIENT_WORKFLOW_SCRIPT } from "./WebUiClientWorkflow.js";
import { WEB_UI_CLIENT_CONTEXT_SCRIPT } from "./WebUiClientContext.js";
import { WEB_UI_CLIENT_FOUNDATION_SCRIPT } from "./WebUiClientFoundation.js";
import { WEB_UI_CLIENT_HISTORY_SCRIPT } from "./WebUiClientHistory.js";
import { WEB_UI_CLIENT_INSPECTOR_SCRIPT } from "./WebUiClientInspector.js";
import { WEB_UI_CLIENT_MESSAGES_SCRIPT } from "./WebUiClientMessages.js";
import { WEB_UI_CLIENT_MISSION_CONTROL_SCRIPT } from "./WebUiClientMissionControl.js";
import { WEB_UI_CLIENT_PALETTE_SCRIPT } from "./WebUiClientPalette.js";
import { WEB_UI_CLIENT_SELECT_SCRIPT } from "./WebUiClientSelect.js";
import { WEB_UI_CLIENT_SESSION_SCRIPT } from "./WebUiClientSession.js";
import { WEB_UI_CLIENT_SLASH_COMMANDS_SCRIPT } from "./WebUiClientSlashCommands.js";
import { BUILTIN_SLASH_COMMANDS } from "../workspace-input/SlashCommandCatalog.js";
import { WORKSPACE_ROUTES } from "../workspace-protocol/Routes.js";
import { WEB_UI_PROJECT_ERROR_CODES } from "../runtime/webui/WebUiContracts.js";

describe("WEB_UI_CLIENT_SCRIPT", () => {
  it("shares localized tool names and keeps unknown and missing labels readable", () => {
    const zh = createToolNameFormatter((_, text) => text, "工具");
    const tw = createToolNameFormatter((_, __, text) => text, "工具");
    const en = createToolNameFormatter(text => text, "Tool");
    expect(zh("  inspect_project ")).toBe("检查项目");
    expect(zh("git_diff")).toBe("查看 Git 差异");
    expect(zh("bash")).toBe(zh("run_command"));
    expect(tw("list_files")).toBe("列出檔案");
    expect(en("web_fetch")).toBe("Web fetch");
    expect(en("external_tool")).toBe("external tool");
    expect(en("constructor")).toBe("constructor");
    expect(en(" ")).toBe("Tool");
    expect(zh()).toBe("工具");
  });

  it("routes every browser API call through the shared workspace contract", () => {
    const calls = [...WEB_UI_CLIENT_SCRIPT.matchAll(/\bapi\(\s*["']([^"']+)["']/g)];
    expect(calls).not.toHaveLength(0);
    for (const [, route] of calls) expect(Object.hasOwn(WORKSPACE_ROUTES, route!)).toBe(true);
    expect(WEB_UI_CLIENT_SCRIPT).toContain("fetch(workspaceRoutes.bootstrap.path");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("workspaceRoutes.events.path");
  });

  it("assembles every responsibility fragment in dependency order", () => {
    const fragments = [
      WEB_UI_CLIENT_FOUNDATION_SCRIPT,
      WEB_UI_CLIENT_INSPECTOR_SCRIPT,
      WEB_UI_CLIENT_SELECT_SCRIPT,
      WEB_UI_CLIENT_APPROVAL_SCRIPT,
      WEB_UI_CLIENT_ATTACHMENTS_SCRIPT,
      WEB_UI_CLIENT_CONTEXT_SCRIPT,
      WEB_UI_CLIENT_MESSAGES_SCRIPT,
      WEB_UI_CLIENT_HISTORY_SCRIPT,
      WEB_UI_CLIENT_CAPABILITIES_SCRIPT,
      WEB_UI_CLIENT_WORKFLOW_SCRIPT,
      WEB_UI_CLIENT_MISSION_CONTROL_SCRIPT,
      WEB_UI_CLIENT_SESSION_SCRIPT,
      WEB_UI_CLIENT_SLASH_COMMANDS_SCRIPT,
      WEB_UI_CLIENT_PALETTE_SCRIPT,
      WEB_UI_CLIENT_BINDINGS_SCRIPT,
    ];

    let previousIndex = -1;
    for (const fragment of fragments) {
      const fragmentIndex = WEB_UI_CLIENT_SCRIPT.indexOf(fragment);
      expect(fragmentIndex).toBeGreaterThan(previousIndex);
      previousIndex = fragmentIndex;
    }
  });

  it("produces one executable browser controller with its existing endpoints", () => {
    expect(() => new Function(WEB_UI_CLIENT_SCRIPT)).not.toThrow();
    expect(WEB_UI_CLIENT_SCRIPT).toContain("fetch(workspaceRoutes.bootstrap.path");
    expect(WEB_UI_CLIENT_SCRIPT).toMatch(
      /api\("messages", \{ query: \{ limit: "60" \} \}\)/,
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain(createTurnSender.toString());
    expect(WEB_UI_CLIENT_SCRIPT).toMatch(/api\(["']decision["']/);
    expect(WEB_UI_CLIENT_SCRIPT).toContain("copy.permissionFullAccess");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("permissions.fullAccess");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("requestPermissionMode(");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("elements.fullAccessDialog");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("fullAccessConfirmed: true");
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "renderPendingApproval(data.approval)",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("api('completions'");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("new EventSource(eventUrl");
    expect(WEB_UI_CLIENT_SCRIPT).toMatch(/event.kind === ["']replay_gap["']/);
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "Some events expired; syncing the latest state",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("function updateSendButtonState() ");
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "syncSkillControls(Boolean(\n      state.skills",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("if (!state.ready)");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("event.type === 'ui_turn_started'");
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "event.type === 'ui_turn_completed'",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("isControlCommand(value)");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("upsertControlTurn(");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("renderControlTurn(");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("preservePosition");
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "async function loadEarlierMessages(options)",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("updateMessageNavigation()");
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "function syncScrollAffordance(element)",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "function syncAllScrollAffordances()",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("has-scroll-before");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("has-scroll-after");
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "inspectorContent: byId('inspectorContent')",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("inspectorScrollPositions");
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "elements.runContent.scrollTop = state.inspectorScrollPositions[tab] || 0",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "renderMessages({ forceBottom: true })",
    );
    for (const command of BUILTIN_SLASH_COMMANDS) {
      expect(WEB_UI_CLIENT_SCRIPT).toContain(`\"${command}\"`);
    }
    expect(WEB_UI_CLIENT_SCRIPT).toContain("message-progress");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("message-model");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("setStreamingModel(");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("message-actions");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("message-outcome");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("code-lines");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("is-addition");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("expand-code");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("appendHighlightedCodeLine");
    expect(WEB_UI_CLIENT_SCRIPT).toMatch(/["']token-["'] \+ type/);
    expect(WEB_UI_CLIENT_SCRIPT).toContain("setStreamingProgress(");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("createMarkdownTable(");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("isMarkdownTableDivider(");
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "renderRichText(state.streaming.textBody, state.streamText, true)",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "const output = document.createDocumentFragment()",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("openFence[2], true");
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "streaming ? repairStreamingInlineTail(tail) : tail",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("function streamRenderInterval() {");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("length > 80000");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("cancelScheduledStreamFlush();");
    expect(WEB_UI_CLIENT_SCRIPT).not.toContain(
      "state.streaming.textBody.textContent = state.streamText",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("copy.copyResponse");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("upsertStreamingTool(");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("updateToolCard(");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("formatToolRowContext(block)");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("payload.display || ''");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("state.streamingTools.clear()");
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "summary.setAttribute('aria-expanded', String(root.open))",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain(clientCopy.toString());
    expect(clientCopy("en").copy.contextWindow).toBe("Context");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("copy.contextWindow");
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "Number(value || 0).toLocaleString()",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("cobun.webui.bootstrap-token");
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "async function recoverAuthenticatedSession()",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "runtime.recoverAuthenticatedSession()",
    );
    expect(WEB_UI_CLIENT_SCRIPT).not.toContain(
      "fetch(location.pathname || '/'",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("sessionStorage.getItem");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("function readLocalStorage(");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("function writeLocalStorage(");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("systemThemeQuery.matches");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("cobun.webui.sidebar");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("cobun.webui.project");
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "function renderProjectNavigation(projects, currentWorkspace)",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("button.dataset.projectPath");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("window.location.replace(url)");
    expect(WEB_UI_CLIENT_SCRIPT).not.toContain("window.open('about:blank'");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("projectErrorMessages");
    for (const errorCode of WEB_UI_PROJECT_ERROR_CODES) {
      expect(WEB_UI_CLIENT_FOUNDATION_SCRIPT).toContain(`${errorCode}:`);
    }
    expect(WEB_UI_CLIENT_SCRIPT).toContain("error.projectErrorCode");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("state.projectLaunchPending = true");
    expect(WEB_UI_CLIENT_SCRIPT).not.toContain("projectDialogOpen");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("elements.projectList");
    expect(WEB_UI_CLIENT_SCRIPT).toContain('data-project-action="archive"');
    expect(WEB_UI_CLIENT_SCRIPT).not.toContain("projectArchiveDialog");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("item.available === true");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("action: 'pick'");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("cobunProjectFolder");
    expect(WEB_UI_CLIENT_SCRIPT).not.toContain("projectPathInput");
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "function setDesktopSidebarCollapsed(collapsed)",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("function toggleNavigation()");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("'Toggle navigation'");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("const desktopCollapsed = !mobile");
    expect(WEB_UI_CLIENT_SCRIPT).toMatch(
      /createSessionButton\d*\(\s*session,\s*standalone\d*,\s*session\.title \|\| copy\.untitledTask/,
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("data-session-menu");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("startInlineSessionRename");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("data-session-action");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("openSessionDeleteDialog");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("pendingSessionDeleteId");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("elements.standaloneSessions");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("formatPermissionMode(");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("item.dataset.message === text");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("response.status === 401");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("useBearerTransport");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("params.set('access_token', webSessionToken)");
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "byId('retryConnection').addEventListener('click', () => void initialize())",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("webSessionToken = ''");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("state.ready = true");
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "elements.appShell.classList.add('is-reconnecting')",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "await recoverAuthenticatedSession()",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toMatch(
      /retryAttempt < 2 \? ["']connecting["'] : ["']disconnected["']/,
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("openCommandPalette()");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("label + '. ' + copy.retry");
    expect(clientCopy("en").copy.retry).toBe("Retry now");
    expect(clientCopy("zh").copy.retry).toBe("立即重试");
    expect(clientCopy("zh-TW").copy.retry).toBe("立即重試");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("buildPaletteActions(navigationPalette)");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("function renderSlashCommands()");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("function loadSlashCommands()");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("slash-command-option-");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("result.commands");
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "definition.command + (definition.usage",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("trapInspectorFocus");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("function trapSidebarFocus(event)");
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "function trapCommandPaletteFocus(event)",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "function syncApplicationModalState()",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "elements.commandPalette.addEventListener('keydown', trapCommandPaletteFocus)",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("syncPaletteAvailability()");
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "elements.sidebar.addEventListener('keydown', trapSidebarFocus)",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "requestAnimationFrame(focusNavigation)",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "elements.workspaceView.inert = inspectorOpen || sidebarOpen",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "elements.tasksButton.addEventListener('click', toggleTaskDetails)",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("renderTaskOverview(data)");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("data.backgroundTasks");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("activeBackgroundTasks");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("createToolBatch");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("isBatchableTool");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("toolBatch");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("handleInspectorTabKeydown");
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "button.tabIndex = selected ? 0 : -1",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "elements.projectChatBody, elements.inspectorContent",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("syncSearchSettings(Boolean(");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("api('skills')");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("function renderSkills(data)");
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "requestId === state.skillRequestId",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "elements.refreshSkills.setAttribute('aria-busy'",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("skill.defaultPrompt");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("skill.allowImplicitInvocation");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("copy.useSkill");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("skillsDisabled");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("skill.disabled = !input.checked");
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "row.classList.toggle('is-disabled', skill.disabled)",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("capabilityTemplates");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("updateCapabilityPreview");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("payload.scope =");
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "format: 'cobun-capability-catalog'",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("applyActivityFilter");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("state.changeQuery");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("copy.copyDiff");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("function initializeSelectControl(");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("elements.providerSelect");
    expect(WEB_UI_CLIENT_SCRIPT).not.toContain("elements.settingsModelSelect");
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "elements.settingsAgentProfileSelect",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("loadSettingsCatalog");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("syncProviderOptions(data)");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("settingsPromise");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("previousRequest");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("loadSkills(true).catch");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("await state.settingsPromise");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("capabilityFormError");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("capabilitySkillsMissing");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("toast.setAttribute('role'");
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "applySettings({ provider: elements.providerSelect.value }",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "{[key]: selection}",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "applySettings({ agentProfile: elements.settingsAgentProfileSelect.value }",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("function positionSelectMenu(");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("className = 'select-search'");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("No matching models");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("document.body.append(menu)");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("closeOpenSelectControls(true)");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("aria-activedescendant");
    expect(WEB_UI_CLIENT_SCRIPT).toMatch(/["']command-result-["'] \+ index/);
    expect(WEB_UI_CLIENT_SCRIPT).toMatch(/event.key === ["']End["']/);
    expect(WEB_UI_CLIENT_SCRIPT).toContain("function openContextPicker()");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("function addContextFile(index)");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("function renderContextShelf(");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("function removeContextFile(path)");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("submitTurn('/drop ' + path");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("submitTurn('/drop all'");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("function startTaskAction(");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("host.taskIdentity(task)");
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "['agent_start', 'agent_spawn', 'agent_status', 'agent_completed']",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "event.type === 'background_task_completed'",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("copy.contextAdded");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("async function uploadAttachment(");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("function bindPromptQueue(");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("expectedTextRevision");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("function queuePrompt(");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("function updateQueuedPrompt(");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("function moveQueuedPrompt(");
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "function completeStreamingTurnVisual(",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("api('inputQueue'");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("data-queue-action");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("data-agent-steer-editor");
    expect(WEB_UI_CLIENT_SCRIPT).toContain('"agent-resume"');
    expect(WEB_UI_CLIENT_SCRIPT).toMatch(
      /createAgentButton\(\s*"agent-resume",\s*"resume"/,
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("agentResumed");
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "if (nextControl) nextControl.focus()",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("action: 'steer', agentId, prompt");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("state.agentSteeringDraft");
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "activeElement === document.body || activeElement === document.documentElement",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("copy.approvalOwner");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("pendingApproval.agentRole");
    expect(WEB_UI_CLIENT_SCRIPT).not.toContain("cobun.webui.queue");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("toast.append(body, close)");
    expect(WEB_UI_CLIENT_SCRIPT).not.toContain(
      "toast.append(document.createElement('span'), body, close)",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("function renderChangeReview(");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("event.type === 'file_diff'");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("appendStreamingDiff(");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("change-diff-line");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("api('review'");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("{ restoreDraft: draft }");
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "button.setAttribute('aria-pressed', active ? 'true' : 'false')",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "renderRuntimeStatus(data, contextUsage, formatPermissionMode, stageCopy, maintainRuntime)",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toMatch(/initialize\(\);\s*\}\)\(\);\s*$/);
  });

  it("has no undefined identifiers after every browser fragment is assembled", () => {
    const diagnostics = new Linter().verify(
      WEB_UI_CLIENT_SCRIPT,
      {
        languageOptions: {
          globals: globals.browser,
          ecmaVersion: 2022,
          sourceType: "script",
        },
        rules: { "no-undef": "error" },
      },
      { filename: "cobun-webui-client.js" },
    );

    expect(
      diagnostics.map(({ line, column, message, ruleId }) => ({
        line,
        column,
        message,
        ruleId,
      })),
    ).toEqual([]);
  });

  it("distinguishes sparse, empty and over-budget context in both meters", () => {
    expect(contextMeterReading(10, 8000)).toEqual({ text: "<1%", fill: 0.125, tone: "normal" });
    expect(contextMeterReading(1, 100).text).toBe("1%");
    expect(contextMeterReading(0, 8000).text).toBe("0%");
    expect(contextMeterReading(11, 0)).toEqual({ text: "—", fill: 0, tone: "normal" });
    expect(contextMeterReading(72, 100).tone).toBe("warm");
    expect(contextMeterReading(90, 100).tone).toBe("hot");
    expect(contextMeterReading(8400, 8000)).toEqual({ text: "105%", fill: 100, tone: "hot" });
  });

  it("keeps small nonzero charges distinct from free and unavailable usage", () => {
    expect(formatUsageCost(0.0000004)).toBe("<$0.000001");
    expect(formatUsageCost(0.000001)).toBe("$0.000001");
    expect(formatUsageCost(0.121)).toBe("$0.121");
    expect(formatUsageCost(10.015)).toBe("$10.015");
    expect(formatUsageCost(10.1)).toBe("$10.10");
    expect(formatUsageCost(0)).toBe("$0.00");
    expect(formatUsageCost(NaN)).toBe("");
  });

  it("defines every localized copy key referenced by the browser controller", () => {
    const referencedKeys = new Set(
      [
        ...WEB_UI_CLIENT_SCRIPT.matchAll(/\bcopy\.([A-Za-z][A-Za-z0-9_]*)/g),
      ].map(([, key]) => key),
    );
    for (const language of ["en", "zh", "zh-TW"] as const) {
      const copy: Record<string, string> = clientCopy(language).copy;
      const missing = [...referencedKeys].filter((key) => !key || !copy[key]?.trim());
      expect(missing).toEqual([]);
    }
  });

  it("keeps settings and empty-state controls synchronized with their data", () => {
    expect(WEB_UI_CLIENT_SCRIPT).toContain("copy.noToolCalls");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("function syncActivityControls()");
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "elements.clearActivity.disabled = state.activityRows === 0",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("data.mediaModelOptions");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("modelPicker.open()");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("event.isComposing");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("data-settings-target");
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "navigateSettingsSection(button.dataset.settingsTarget)",
    );
  });
});
