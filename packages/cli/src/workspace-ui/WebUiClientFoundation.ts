import { clientCopy } from "./WebUiClientCopy.js";
import { WEB_UI_CLIENT_TRANSPORT_SCRIPT } from "./WebUiClientTransport.js";
import { createWorkspaceNavigation } from "./WebUiClientWorkspacePicker.js";

/** Keep pointer activation and keyboard focus on the same button in Safari. */
export function focusActivatedButton(event: MouseEvent): void {
  if (
    event.button !== 0
    || event.defaultPrevented
    || !(event.target instanceof Element)
  )
    return;
  const button = event.target.closest<HTMLButtonElement>(
    "button:not(:disabled)",
  );
  if (button) {
    button.focus({ preventScroll: true });
    event.preventDefault();
  }
}

/** Let the input method consume candidate keys before CoBun interprets keyboard shortcuts. */
export function onShortcutKeydown(
  target: HTMLElement | Document,
  handle: (event: KeyboardEvent) => void,
): void {
  let lastCompositionEnd = 0;
  target.addEventListener("compositionend", () => {
    lastCompositionEnd = Date.now();
  });
  target.addEventListener("keydown", (event) => {
    // Safari/WKWebView can emit compositionend immediately before the confirming Enter keydown.
    if (!(event instanceof KeyboardEvent)) return;
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter" && Date.now() - lastCompositionEnd < 50) return;
    handle(event);
  });
}

/** Format a message timestamp as a localized HH:MM clock string. */
export function formatShortTime(value: unknown, language: string): string {
  const date = value ? new Date(value as string | number | Date) : new Date();
  if (Number.isNaN(date.getTime())) return "";
  const locale = language === "zh-TW" ? "zh-TW" : language !== "en" ? "zh-CN" : "en";
  return new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(date);
}

/** Localization, DOM references, shared state, and shell-level browser helpers. */
export const WEB_UI_CLIENT_FOUNDATION_SCRIPT = String
  .raw`  const byId = (id) => document.getElementById(id);
  const documentLanguage = document.documentElement.lang;
  const language = documentLanguage === 'zh-TW' ? 'zh-TW' : documentLanguage.startsWith('zh') ? 'zh' : 'en';
  const isChinese = language !== 'en';
  const chinese = (simplified, traditional) => language === 'zh-TW' ? traditional : simplified;
  const { copy, projectErrorMessages, suggestionPrompts } = (${clientCopy.toString()})(language);
  const projectErrorMessage = (error) =>
    projectErrorMessages[error && error.projectErrorCode] ||
    error && error.message ||
    String(error);

  const elements = {
    appShell: byId('appShell'),
    sidebar: byId('sidebar'),
    workspaceView: document.querySelector('.workspace-view'),
    sidebarBackdrop: byId('sidebarBackdrop'),
    menuButton: byId('menuButton'),
    sidebarCollapseButton: byId('sidebarCollapseButton'),
    inspector: byId('inspector'),
    inspectorBackdrop: byId('inspectorBackdrop'),
    inspectorButton: byId('inspectorButton'),
    inspectorClose: byId('inspectorClose'),
    inspectorContent: byId('inspectorContent'),
    runContent: byId('runContent'),
    tasksButton: byId('tasksButton'),
    tasksTab: byId('tasksTab'),
    activityTab: byId('activityTab'),
    changesTab: byId('changesTab'),
    tasksPanel: byId('tasksPanel'),
    activityPanel: byId('activityPanel'),
    changesPanel: byId('changesPanel'),
    settingsPanel: byId('settingsPanel'),
    languageOptions: byId('languageOptions'),
    conversation: byId('conversation'),
    messageScroll: byId('messageScroll'),
    messages: byId('messages'),
    emptyState: byId('emptyState'),
    projectToggle: byId('projectToggle'),
    projectList: byId('projectList'),
    recentProjectsShell: byId('recentProjectsShell'),
    projectChatBody: byId('projectChatBody'),
    newProjectButton: byId('newProjectButton'),
    recentSection: byId('recentSection'),
    sessionSearchField: byId('sessionSearchField'),
    sessionSearch: byId('sessionSearch'),
    sessionShowMore: byId('sessionShowMore'),
    recentSessions: byId('recentSessions'),
    recentEmpty: byId('recentEmpty'),
    standaloneSessions: byId('standaloneSessions'),
    sessionDeleteDialog: byId('sessionDeleteDialog'),
    sessionDeleteBackdrop: byId('sessionDeleteBackdrop'),
    sessionDeleteName: byId('sessionDeleteName'),
    fullAccessDialog: byId('fullAccessDialog'),
    fullAccessBackdrop: byId('fullAccessBackdrop'),
    fullAccessCancel: byId('fullAccessCancel'),
    fullAccessConfirm: byId('fullAccessConfirm'),
    sessionDeleteCancel: byId('sessionDeleteCancel'),
    sessionDeleteConfirm: byId('sessionDeleteConfirm'),
    newTaskButton: byId('newTaskButton'),
    commandsButton: byId('commandsButton'),
    commandPalette: byId('commandPalette'),
    commandPaletteBackdrop: byId('commandPaletteBackdrop'),
    commandSearch: byId('commandSearch'),
    commandResults: byId('commandResults'),
    commandEmpty: byId('commandEmpty'),
    contextMeter: byId('contextMeter'),
    contextPercent: byId('contextPercent'),
    emptyComposerSlot: byId('emptyComposerSlot'),
    composerDock: byId('composerDock'),
    composerAnchor: byId('composerAnchor'),
    jumpEarlier: byId('jumpEarlier'),
    jumpBottom: byId('jumpBottom'),
    composer: byId('composer'),
    prompt: byId('prompt'),
    slashCommandMenu: byId('slashCommandMenu'),
    slashCommandResults: byId('slashCommandResults'),
    slashCommandEmpty: byId('slashCommandEmpty'),
    contextPickerButton: byId('contextPickerButton'),
    contextChipCount: byId('contextChipCount'),
    contextShelf: byId('contextShelf'),
    contextFileList: byId('contextFileList'),
    clearContextButton: byId('clearContextButton'),
    attachmentButton: byId('attachmentButton'),
    attachmentInput: byId('attachmentInput'),
    attachmentShelf: byId('attachmentShelf'),
    attachmentList: byId('attachmentList'),
    attachmentCount: byId('attachmentCount'),
    promptQueue: byId('promptQueue'),
    promptQueueList: byId('promptQueueList'),
    clearQueueButton: byId('clearQueueButton'),
    steerButton: byId('steerButton'),
    queueButton: byId('queueButton'),
    contextPicker: byId('contextPicker'),
    contextPickerClose: byId('contextPickerClose'),
    contextSearch: byId('contextSearch'),
    contextResults: byId('contextResults'),
    contextEmpty: byId('contextEmpty'),
    connectModel: byId('connectModel'),
    sendButton: byId('sendButton'),
    sendGlyph: byId('sendGlyph'),
    turnStatus: byId('turnStatus'),
    jumpApproval: byId('jumpApproval'),
    approvalDiffButton: byId('approvalDiffButton'),
    approvalEyebrow: byId('approvalEyebrow'),
    approvalPanel: byId('approvalPanel'),
    approvalTitle: byId('approvalTitle'),
    approvalReason: byId('approvalReason'),
    approvalDetails: byId('approvalDetails'),
    approvalPreview: byId('approvalPreview'),
    denyApprovalButton: byId('denyApprovalButton'),
    approveApprovalButton: byId('approveApprovalButton'),
    connectionState: byId('connectionState'),
    connectionLabel: byId('connectionLabel'),
    providerSelect: byId('providerSelect'),
    modelSelect: byId('modelSelect'),
    settingsAgentProfileSelect: byId('settingsAgentProfileSelect'),
    permissionSelect: byId('permissionSelect'),
    permissionSegments: byId('permissionSegments'),
    permissionSummary: byId('permissionSummary'),
    agentMaxIterations: byId('agentMaxIterations'),
    searchToggle: byId('searchToggle'),
    searchEnabled: byId('searchEnabled'),
    searchDependencies: byId('searchDependencies'),
    searchProvider: byId('searchProvider'),
    searchMax: byId('searchMax'),
    skillsEnabled: byId('skillsEnabled'),
    addCapabilityButton: byId('addCapabilityButton'),
    capabilityCreator: byId('capabilityCreator'),
    capabilityKind: byId('capabilityKind'),
    capabilityTemplate: byId('capabilityTemplate'),
    capabilitySkillFields: byId('capabilitySkillFields'),
    capabilityScope: byId('capabilityScope'),
    capabilityName: byId('capabilityName'),
    capabilityDescription: byId('capabilityDescription'),
    capabilityInstructions: byId('capabilityInstructions'),
    capabilityWorkflowFields: byId('capabilityWorkflowFields'),
    capabilityArgumentHint: byId('capabilityArgumentHint'),
    capabilitySkills: byId('capabilitySkills'),
    capabilityStagesDetails: byId('capabilityStagesDetails'),
    capabilityStages: byId('capabilityStages'),
    capabilityStagesStatus: byId('capabilityStagesStatus'),
    formatCapabilityStages: byId('formatCapabilityStages'),
    capabilityPreview: byId('capabilityPreview'),
    capabilityFormError: byId('capabilityFormError'),
    cancelCapabilityButton: byId('cancelCapabilityButton'),
    createCapabilityButton: byId('createCapabilityButton'),
    skillControls: byId('skillControls'),
    skillActivationSegments: byId('skillActivationSegments'),
    skillsMaxActive: byId('skillsMaxActive'),
    refreshSkills: byId('refreshSkills'),
    skillSummary: byId('skillSummary'),
    skillList: byId('skillList'),
    workflowList: byId('workflowList'),
    workflowCount: byId('workflowCount'),
    exportCapabilityCatalog: byId('exportCapabilityCatalog'),
    skillDiagnostics: byId('skillDiagnostics'),
    events: byId('events'),
    activityEmpty: byId('activityEmpty'),
    activityFilters: byId('activityFilters'),
    clearActivity: byId('clearActivity'),
    runtime: byId('runtime'),
    taskOverview: byId('taskOverview'),
    buildPlanButton: byId('buildPlanButton'),
    parallelImproveButton: byId('parallelImproveButton'),
    planReview: byId('planReview'),
    planCount: byId('planCount'),
    agentRunList: byId('agentRunList'),
    agentRunCount: byId('agentRunCount'),
    reviewPresets: byId('reviewPresets'),
    memoryReview: byId('memoryReview'),
    memoryCount: byId('memoryCount'),
    toolHistory: byId('toolHistory'),
    toolHistoryCount: byId('toolHistoryCount'),
    cache: byId('cache'),
    cacheSummary: byId('cacheSummary'),
    runtimeUpdated: byId('runtimeUpdated'),
    changeCount: byId('changeCount'),
    changeFilter: byId('changeFilter'),
    changesList: byId('changesList'),
    checkpointCount: byId('checkpointCount'),
    checkpointList: byId('checkpointList'),
    verificationCount: byId('verificationCount'),
    verificationList: byId('verificationList'),
    exportTraceButton: byId('exportTraceButton'),
    toasts: byId('toasts'),
  };

  const state = {
    ready: false,
    initializing: false,
    busy: false,
    submitting: false,
    stopping: false,
    observingRemoteTurn: false,
    lastFinishedReceipt: null,
    activeTurnId: null,
    streaming: null,
    streamingTurnId: null,
    streamText: '',
    pendingDelta: '',
    pendingThinking: '',
    animationFrame: 0,
    streamFlushTimer: 0,
    lastStreamRenderAt: 0,
    stickToBottom: true,
    eventSource: null,
    eventCursor: "",
    eventRetryTimer: 0,
    eventRetryAttempt: 0,
    connectionNoticeTimer: 0,
    shuttingDown: false,
    status: null,
    activityRows: 0,
    currentThinkingRow: null,
    toolRows: new Map(),
    streamingTools: new Map(),
    statusRefresh: null,
    settingsPromise: null,
    settingsProviders: [],
    settingsCatalogLoaded: false,
    settingsCatalogPromise: null,
    skills: null,
    skillsPromise: null,
    skillSettingsPending: 0,
    skillRequestId: 0,
    controlTurnId: null,
    controlPrompt: '',
    controlTurns: new Map(),
    messageCache: new Map(),
    messageSessionId: '',
    messageTotal: 0,
    earliestMessagePosition: 0,
    loadingEarlierMessages: false,
    externalTurn: false,
    useBearerTransport: false,
    pendingApproval: null,
    approvalSubmitting: null,
    statusEpoch: 0,
    connectionGeneration: 0,
    statusRequest: 0,
    pendingSessionDeleteId: null,
    sessionData: null,
    sessionQuery: '',
    sessionLimit: 24,
    standaloneLimit: 24,
    sessionDeleteReturnFocus: null,
    projectLaunchPending: false,
    bindingWorkspace:false,
    promptQueue: [],
    queueSubmitting: false,
    sessionChanging: false,
    agentSteeringId: null,
    agentSteeringDraft: '',
    attachments: [],
    pastedSnippets: [],
    lastRecoveryKey: '',
    capabilityKind: 'skill',
    capabilityPending: false,
    activityFilter: 'all',
    changeQuery: '',
    changeReview: null,
    activeInspectorTab: 'tasks',
    inspectorScrollPositions: {
      tasks: 0,
      activity: 0,
      changes: 0,
      settings: 0,
    },
    inspectorReturnFocus: null,
  };

  const mobileSidebarQuery = window.matchMedia('(max-width: 900px)');
  const systemThemeQuery = window.matchMedia('(prefers-color-scheme: dark)');
  let sidebarReturnFocus = null;

  const webSessionTokenKey = 'cobun.webui.bootstrap-token';
  const tokenFromHash = new URLSearchParams(location.hash.slice(1)).get('token') || '';
  let webSessionToken = tokenFromHash;
  let sessionRecoveryPromise = null;
  try {
    if (tokenFromHash) sessionStorage.setItem(webSessionTokenKey, tokenFromHash);
  } catch {}
  if (location.hash) {
    history.replaceState(null, document.title, location.pathname + location.search);
  }

  function readLocalStorage(key, fallback) {
    try {
      return localStorage.getItem(key) || fallback;
    } catch {
      return fallback;
    }
  }

  function writeLocalStorage(key, value) {
    try {
      if (value) localStorage.setItem(key, value);
      else localStorage.removeItem(key);
    } catch {}
  }

  function setConnection(kind, label) {
    if (kind === 'connected') window.dispatchEvent(new Event('cobun:history-ready'));
    if (state.connectionNoticeTimer) {
      window.clearTimeout(state.connectionNoticeTimer);
      state.connectionNoticeTimer = 0;
    }
    elements.connectionState.classList.toggle('is-connected', kind === 'connected');
    elements.connectionState.classList.toggle('is-disconnected', kind === 'disconnected');
    elements.appShell.classList.toggle('is-connected', kind === 'connected');
    elements.appShell.classList.remove('is-reconnecting', 'is-disconnected');
    if (kind === 'connecting') {
      state.connectionNoticeTimer = window.setTimeout(() => {
        state.connectionNoticeTimer = 0;
        if (!state.ready && elements.connectionLabel.textContent === label) {
          elements.appShell.classList.add('is-reconnecting');
        }
      }, 1400);
    } else if (kind === 'disconnected') {
      elements.appShell.classList.add('is-disconnected');
    }
    elements.connectionLabel.textContent = label;
    elements.connectionState.setAttribute('aria-label', label + '. ' + copy.retry);
  }

  function showToast(message, kind) {
    const text = String(message || '');
    const existing = Array.from(elements.toasts.children).find((item) => item.dataset.message === text);
    if (existing) return;
    while (elements.toasts.children.length >= 2) {
      elements.toasts.firstElementChild?.remove();
    }
    const toast = document.createElement('div');
    toast.className = 'toast' + (kind ? ' is-' + kind : '');
    toast.dataset.message = text;
    toast.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    toast.setAttribute('aria-atomic', 'true');
    const body = document.createElement('div');
    body.textContent = text;
    const close = document.createElement('button');
    close.type = 'button';
    close.setAttribute('aria-label', copy.close);
    close.textContent = '×';
    close.addEventListener('click', () => toast.remove());
    toast.append(body, close);
    elements.toasts.append(toast);
    window.setTimeout(() => toast.remove(), kind === 'error' ? 5000 : 2400);
  }

  async function bootstrapSession() {
    let savedToken = '';
    try { savedToken = sessionStorage.getItem(webSessionTokenKey) || ''; } catch {}
    const bootstrapToken = webSessionToken || savedToken;
    if (!bootstrapToken) return false;
    webSessionToken = bootstrapToken;
    const response = await fetch(workspaceRoutes.bootstrap.path, {
      method: workspaceRoutes.bootstrap.method,
      credentials: 'same-origin',
      headers: { Authorization: 'Bearer ' + bootstrapToken },
    });
    await response.body?.cancel().catch(() => {});
    if (!response.ok) {
      try { sessionStorage.removeItem(webSessionTokenKey); } catch {}
      webSessionToken = '';
      state.useBearerTransport = false;
      return false;
    }
    state.useBearerTransport = false;
    return true;
  }

  async function recoverAuthenticatedSession() {
    if (sessionRecoveryPromise) return sessionRecoveryPromise;
    sessionRecoveryPromise = bootstrapSession().finally(() => {
      sessionRecoveryPromise = null;
    });
    return sessionRecoveryPromise;
  }

${WEB_UI_CLIENT_TRANSPORT_SCRIPT}
  // Only replace the system caption once both the local shell and WebView2 are ready.
  const windowControls = document.getElementById('windowControls');
  if (windowControls && window.chrome?.webview?.addEventListener &&
      getComputedStyle(windowControls).position === 'fixed') {
    const bridge = window.chrome.webview;
    const maximize = document.getElementById('windowMaximize');
    const maximizeLabel = maximize.getAttribute('aria-label');
    bridge.addEventListener('message', ({ data }) => {
      if (data !== 'window:normal' && data !== 'window:maximized') return;
      const maximized = data === 'window:maximized';
      maximize.setAttribute('aria-label', maximized ? maximize.dataset.restore : maximizeLabel);
      maximize.classList.toggle('is-maximized', maximized);
      windowControls.hidden = false;
    });
    document.getElementById('windowMinimize').addEventListener('click', () => bridge.postMessage('window:minimize'));
    maximize.addEventListener('click', () => bridge.postMessage('window:toggle'));
    document.getElementById('windowClose').addEventListener('click', () => bridge.postMessage('window:close'));
    bridge.postMessage('window:ready');
  }

  function applyTheme(theme) {
    if (theme !== 'dark' && theme !== 'light') theme = 'system';
    const isDark = theme === 'dark' || (theme === 'system' && systemThemeQuery.matches);
    // Set the effective appearance so Safari updates nested styles on a system change.
    document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
    writeLocalStorage('cobun.webui.theme', theme);
    document.querySelectorAll('[data-theme-value]').forEach((button) => {
      const active = button.dataset.themeValue === theme;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim();
    if (document.body.hasAttribute('data-windows-desktop')) {
      window.chrome?.webview?.postMessage(isDark ? 'caption:dark' : 'caption:light');
    }
  }

  function autoSizePrompt() {
    const expanded = elements.composer.classList.contains('is-expanded');
    const maxH = expanded ? Math.min(window.innerHeight * 0.5, 400) : 216;
    elements.prompt.style.height = 'auto';
    const nextH = Math.min(elements.prompt.scrollHeight, maxH);
    elements.prompt.style.height = nextH + 'px';
    elements.prompt.style.overflowY = elements.prompt.scrollHeight > maxH ? 'auto' : 'hidden';
    const expandBtn = byId('composerExpandButton');
    if (expandBtn) expandBtn.hidden = !(expanded || elements.prompt.scrollHeight >= 108);
    if (state.stickToBottom) elements.messageScroll.scrollTop = elements.messageScroll.scrollHeight;
  }

  function syncSidebarInteractivity() {
    const inspectorOpen = elements.inspector.classList.contains('is-open');
    const mobile = mobileSidebarQuery.matches;
    const sidebarOpen = mobile && elements.appShell.classList.contains('sidebar-open');
    const desktopCollapsed = !mobile && (elements.appShell.classList.contains('sidebar-collapsed') || elements.appShell.classList.contains('sidebar-workbench-collapsed'));
    const sidebarHidden = inspectorOpen || desktopCollapsed || (mobile && !sidebarOpen);
    elements.sidebar.inert = sidebarHidden;
    elements.workspaceView.inert = inspectorOpen || sidebarOpen;
    if (sidebarHidden) elements.sidebar.setAttribute('aria-hidden', 'true');
    else elements.sidebar.removeAttribute('aria-hidden');
    elements.menuButton.setAttribute('aria-expanded', String(mobile ? sidebarOpen : !desktopCollapsed));
    elements.menuButton.setAttribute('aria-label', copy.openNavigation);
    elements.sidebarCollapseButton.setAttribute('aria-expanded', String(mobile ? sidebarOpen : !desktopCollapsed));
    elements.sidebarCollapseButton.setAttribute('aria-label', copy.collapseNavigation);
  }

  function syncApplicationModalState() {
    const modalOpen = !elements.commandPalette.hidden || !elements.sessionDeleteDialog.hidden || !elements.fullAccessDialog.hidden;
    if (modalOpen) document.dispatchEvent(new Event('cobun:surface-change'));
    elements.appShell.inert = modalOpen;
  }

  function setDesktopSidebarCollapsed(collapsed) {
    elements.appShell.classList.toggle('sidebar-collapsed', collapsed);
    writeLocalStorage('cobun.webui.sidebar', collapsed ? 'collapsed' : 'expanded');
    syncSidebarInteractivity();
    (collapsed ? elements.menuButton : elements.sidebarCollapseButton).focus();
  }

  function toggleNavigation() {
    if (elements.appShell.classList.contains('sidebar-workbench-collapsed')) {
      setWorkbench(null, false);
      setDesktopSidebarCollapsed(false);
      return;
    }
    if (mobileSidebarQuery.matches) {
      if (elements.appShell.classList.contains('sidebar-open')) closeSidebar();
      else openSidebar();
      return;
    }
    setDesktopSidebarCollapsed(!elements.appShell.classList.contains('sidebar-collapsed'));
  }

  function closeSidebar() {
    const wasOpen = elements.appShell.classList.contains('sidebar-open');
    elements.appShell.classList.remove('sidebar-open');
    elements.menuButton.setAttribute('aria-expanded', 'false');
    syncSidebarInteractivity();
    if (wasOpen && sidebarReturnFocus && sidebarReturnFocus.isConnected) {
      sidebarReturnFocus.focus();
    }
    sidebarReturnFocus = null;
  }

  function openSidebar() {
    if (!elements.appShell.classList.contains('sidebar-open')) {
      sidebarReturnFocus = elements.menuButton;
    }
    elements.appShell.classList.add('sidebar-open');
    elements.menuButton.setAttribute('aria-expanded', 'true');
    syncSidebarInteractivity();
    const focusNavigation = () => {
      if (elements.sidebar.inert || elements.appShell.inert || !elements.appShell.classList.contains('sidebar-open')) return;
      const current = elements.sidebar.querySelector('.recent-session[aria-current="page"]:not(:disabled)');
      const target = current && current.getClientRects().length ? current : elements.sidebarCollapseButton;
      target.focus({ preventScroll: true });
      if (target === current) current.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(focusNavigation);
    else focusNavigation();
  }

  function trapSidebarFocus(event) {
    if (event.key !== 'Tab' || !mobileSidebarQuery.matches || !elements.appShell.classList.contains('sidebar-open')) return;
    const focusable = Array.from(elements.sidebar.querySelectorAll(
      'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [href], [tabindex]:not([tabindex="-1"])',
    )).filter((node) => !node.hidden && node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden');
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function nearBottom() {
    const distance = elements.messageScroll.scrollHeight - elements.messageScroll.scrollTop - elements.messageScroll.clientHeight;
    return distance < 160;
  }

  function syncScrollAffordance(element) {
    if (!element) return;
    const maxTop = Math.max(0, element.scrollHeight - element.clientHeight);
    const verticalOnly = element === elements.messageScroll
      || element === elements.projectList
      || element === elements.projectChatBody
      || element === elements.inspectorContent;
    const horizontalScrollable = !verticalOnly && getComputedStyle(element).overflowX !== 'hidden';
    const maxLeft = horizontalScrollable ? Math.max(0, element.scrollWidth - element.clientWidth) : 0;
    const scrollLeft = horizontalScrollable ? element.scrollLeft : 0;
    const before = element.scrollTop > 4 || scrollLeft > 4;
    const after = maxTop - element.scrollTop > 4 || maxLeft - scrollLeft > 4;
    if (element.classList.contains('has-scroll-before') !== before) {
      element.classList.toggle('has-scroll-before', before);
    }
    if (element.classList.contains('has-scroll-after') !== after) {
      element.classList.toggle('has-scroll-after', after);
    }
  }

  function syncAllScrollAffordances() {
    [elements.messageScroll, elements.projectList, elements.projectChatBody, elements.inspectorContent]
      .forEach(syncScrollAffordance);
  }

  function updateMessageNavigation() {
    elements.jumpEarlier.disabled = state.loadingEarlierMessages;
    const overflow = elements.messageScroll.scrollHeight > elements.messageScroll.clientHeight + 8;
    const hasEarlierPage = state.earliestMessagePosition > 0;
    elements.jumpEarlier.classList.toggle('is-visible', hasEarlierPage);
    elements.jumpBottom.classList.toggle('is-visible', overflow && !nearBottom());
    syncScrollAffordance(elements.messageScroll);
  }

  function scrollToBottom(force) {
    if (!force && !state.stickToBottom) return;
    elements.messageScroll.scrollTop = elements.messageScroll.scrollHeight;
    updateMessageNavigation();
  }

  const appleKeyboard = /Mac|iPhone|iPad/i.test(navigator.platform);
  function controlShortcut(key) { return (appleKeyboard ? '⌃ ' : 'Ctrl ') + key; }
  document.querySelectorAll('[data-control-key]').forEach(key => { key.textContent = controlShortcut(key.dataset.controlKey); });
  document.querySelectorAll('[data-primary-key]').forEach(key => { key.textContent = (appleKeyboard ? '⌘' : 'Ctrl ') + key.dataset.primaryKey; });

  function renderTurnStatus() {
    const busy = state.busy;
    const label = state.turnLabel;
    const inReply = state.pendingApproval || (state.streaming || document.body.dataset.mode === 'chat') && busy
      && (!label || label === copy.thinking || label === copy.working);
    elements.turnStatus.classList.toggle('is-working', busy && !inReply);
    const statusLabel = inReply || label === copy.approvalRequired ? '' : label || (busy ? copy.thinking : '');
    if (elements.turnStatus.textContent !== statusLabel) elements.turnStatus.textContent = statusLabel;
  }

  function setBusy(busy, label) {
    state.busy = busy;
    syncPaletteAvailability();
    elements.appShell.classList.toggle('is-busy', busy);
    if (!busy) {
      state.stopping = false;
      state.observingRemoteTurn = false;
    }
    elements.sendButton.classList.toggle('is-stop', busy);
    elements.sendGlyph.textContent = busy ? '■' : '↑';
    elements.sendButton.setAttribute('aria-label', busy ? copy.stopAction : copy.sendAction);
    elements.contextPickerButton.disabled = busy;
    elements.clearContextButton.disabled = busy;
    elements.buildPlanButton.disabled = busy || !state.ready;
    elements.parallelImproveButton.disabled = busy || !state.ready;
    elements.contextFileList.querySelectorAll('button').forEach((button) => { button.disabled = busy; });
    if (busy) {closeContextPicker({ skipRestore: true });modelPicker.dismiss();}
    document.querySelectorAll(
      '#modelSelectTrigger, #effortSelect, #providerSelect, #modelSelect, #permissionSelect, #searchToggle, #settingsPanel input:not(#settingsSpecimenMotion), #settingsPanel select, #settingsPanel button:not([data-theme-value]):not([data-html-preview]):not([data-output-swipe]):not([data-startup-view]):not([data-settings-target]):not(#inspectorClose):not(#desktopUpdateAction)',
    ).forEach((control) => { control.disabled = busy; });
    [elements.providerSelect, elements.modelSelect, elements.permissionSelect, byId('effortSelect')].forEach(syncSelectControl);
    for(const key of ['imageModel','videoModel']) {
      const select=byId(key);
      select.disabled = busy || select.options.length < 2;
    }
    elements.settingsPanel.querySelectorAll('.native-select-proxy').forEach(syncSelectControl);
    syncSearchSettings(Boolean(state.status && state.status.tools && state.status.tools.webSearch && state.status.tools.webSearch.enabled));
    syncSkillControls(Boolean(
      state.skills
        ? state.skills.enabled
        : state.status && state.status.skills && state.status.skills.enabled
    ));
    state.turnLabel = label;
    renderTurnStatus();
    updateSendButtonState();
    renderPromptQueue();
  }

  const {canNavigateWorkspace, syncNavigationControls} = ${createWorkspaceNavigation.toString()}(
    state, elements, byId, () => uploadingImages(), busy => projectArchive.setBusy(busy)
  );

  function updateSendButtonState() {
    syncQueueAvailability();
    const ready = state.ready && !state.sessionChanging && !state.projectLaunchPending;
    syncNavigationControls();
    elements.prompt.readOnly = state.sessionChanging || state.projectLaunchPending || state.bindingWorkspace;
    syncAttachmentButton();
    elements.prompt.setAttribute('aria-busy', String(!ready));
    const hasPrompt = Boolean(elements.prompt.value.trim() || state.pastedSnippets.length);
    elements.contextPickerButton.disabled = state.busy || !ready;
    elements.buildPlanButton.disabled = state.busy || !ready;
    elements.parallelImproveButton.disabled = state.busy || !ready;
    elements.queueButton.hidden = !state.busy || document.body.dataset.mode === 'chat';
    elements.queueButton.disabled = !ready || !hasPrompt || uploadingImages() || state.stopping || state.queueSubmitting || state.promptQueue.length >= 12;
    elements.steerButton.hidden = elements.queueButton.hidden || !hasPrompt;
    elements.steerButton.disabled = elements.queueButton.disabled;
    elements.denyApprovalButton.disabled = elements.approveApprovalButton.disabled = !ready || Boolean(state.approvalSubmitting);
    const connect = !state.busy && needsConnectionFor(elements.prompt.value);
    elements.connectModel.hidden = !connect;
    if (connect) elements.connectModel.textContent = modelPicker.available()
      ? elements.connectModel.dataset.choose : elements.connectModel.dataset.connect;
    elements.connectModel.disabled = !ready;
    elements.sendButton.hidden = connect;
    elements.sendButton.disabled = state.busy
      ? !ready || state.stopping || state.observingRemoteTurn
      : !ready || !hasPrompt || uploadingImages();
  }

  function setEmptyState() {
    const hasMessages = elements.messages.childElementCount > 0 || Boolean(state.pendingApproval);
    elements.emptyState.hidden = hasMessages;
    elements.conversation.classList.toggle('has-messages', hasMessages);
    const target = hasMessages ? elements.composerAnchor : elements.emptyComposerSlot;
    if (hasMessages) {
      if (elements.composerDock.nextElementSibling !== elements.composerAnchor) {
        elements.composerAnchor.before(elements.composerDock);
      }
    } else if (elements.composerDock.parentElement !== target) {
      target.append(elements.composerDock);
    }
  }

  const formatShortTime = ${formatShortTime.toString()};
  const formatTime = (value) => formatShortTime(value, language);
`;
