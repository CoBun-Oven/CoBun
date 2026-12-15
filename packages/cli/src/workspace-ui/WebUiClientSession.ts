import { createSessionButton } from "./WebUiNavigationRows.js";
import { WEB_UI_CLIENT_CONNECTION_SCRIPT } from "./WebUiClientConnection.js";
import { WEB_UI_CLIENT_SUBMISSION_SCRIPT } from "./WebUiClientSubmission.js";
import { createMaintenanceClient } from "./WebUiClientMaintenance.js";
import { renderRuntimeStatus } from "./WebUiClientRuntimeStatus.js";
import { renderUiIcon } from "./WebUiIcon.js";
import { renderReviewResults, verificationSummary } from "./WebUiClientReview.js";
import { renderArchivedChatsSettings } from "./WebUiProjectArchive.js";
import { BUILTIN_SLASH_COMMANDS } from "../workspace-input/SlashCommandCatalog.js";
import {
  renderModelSelectOptions,
  settingsModelSelection,
  renderProviderSelectOptions,
} from "./WebUiModelSelectOptions.js";

const WEB_UI_CONTROL_COMMANDS = JSON.stringify(BUILTIN_SLASH_COMMANDS);

/** Runtime status, settings mutations, turn lifecycle, and server-sent events. */
export const WEB_UI_CLIENT_SESSION_SCRIPT = String
  .raw`  const controlCommands = ${WEB_UI_CONTROL_COMMANDS};
  const renderReviewResults = ${renderReviewResults.toString()};
  const verificationSummary = ${verificationSummary.toString()};
  const renderRuntimeStatus = ${renderRuntimeStatus.toString()};
  const fillModelSelectOptions = ${renderModelSelectOptions.toString()};
  const settingsSelection = ${settingsModelSelection.toString()};
  const fillProviderSelectOptions = ${renderProviderSelectOptions.toString()};
  const renderArchivedChats = ${renderArchivedChatsSettings.toString()};

  const maintainRuntime = (${createMaintenanceClient.toString()})({
    api, notify: showToast, translate: stageCopy,
    busy: () => state.busy || state.sessionChanging || state.projectLaunchPending,
    refresh: async () => { await Promise.all([loadStatus(), loadSlashCommands()]); },
  });

  function formatPermissionMode(value) {
    return {
      strict: copy.modeStrict,
      normal: copy.modeNormal,
      auto: copy.modeAuto,
      plan: copy.modePlan,
    }[value] || value;
  }

  function fillRuntime(data) {
    const context = data.context || {};
    const metric = (value) => Number(value || 0).toLocaleString();
    const contextUsage = context.maxContextTokens
      ? metric(context.estimatedHistoryTokens) + ' / ' + (context.estimatedLimit ? '≈' : '') + metric(context.maxContextTokens)
      : '—';
    const sessionGoal = data.session && typeof data.session.goal === 'string'
      ? data.session.goal.trim()
      : '';
    const hasMeaningfulGoal = Boolean(sessionGoal) && sessionGoal !== 'REPL Interactive Shell Started';
    const rows = [
      [copy.models, (data.modelRouting === 'auto' ? 'Auto · ' : '') + (data.activeModel || '—')],
      [copy.mode, formatPermissionMode(data.permissions && data.permissions.mode || '') || '—'],
      ...(hasMeaningfulGoal ? [[copy.goal, sessionGoal]] : []),
      [copy.contextWindow, contextUsage],
      ...(context.compactAtTokens ? [[stageCopy('Auto-compact at', '自动压缩阈值', '自動壓縮門檻'),
        context.autoCompact === false ? stageCopy('Off', '关闭', '關閉') : metric(context.compactAtTokens) + ' tokens']] : []),
      [copy.tokens, metric(data.session && data.session.inputTokens) + ' / ' + metric(data.session && data.session.outputTokens)],
      [copy.cost, data.session && data.session.costKnown === false ? (language === 'en' ? 'unknown' : chinese('未知', '未知')) : '$' + Number(data.session && data.session.cost || 0).toFixed(4)],
      [copy.messages, metric(data.session && data.session.historyMessages)],
      [copy.cache, metric(data.session && data.session.cacheReadTokens)],
      [language !== 'en' ? chinese('任务计划', '任務計畫') : 'Task plan', String(data.plan && data.plan.completed || 0) + ' / ' + String(data.plan && data.plan.count || 0)],
      [language !== 'en' ? chinese('智能体团队', '智慧體團隊') : 'Agent team', data.agentTeam ? data.agentTeam.preset + ' · ' + String(data.agentTeam.maxReviewConcurrency || 1) : '—'],
    ];
    const metrics = data.session && data.session.metrics;
    if (metrics) {
      rows.push([
        language !== 'en' ? chinese('工具成功率', '工具成功率') : 'Tool reliability',
        String(metrics.toolRuns - metrics.toolFailures) + ' / ' + String(metrics.toolRuns),
      ]);
      rows.push([
        language !== 'en' ? chinese('文件 / 压缩', '檔案 / 壓縮') : 'Files / compactions',
        String(metrics.filesChanged) + ' / ' + String(metrics.compactions),
      ]);
      rows.push([
        language !== 'en' ? chinese('路由 (快 / 质)', '路由 (快 / 質)') : 'Routes (fast / quality)',
        String(Number(metrics.fastRoutes || 0)) + ' / ' + String(Number(metrics.qualityRoutes || 0)),
      ]);
    }
    elements.runtime.replaceChildren();
    for (const row of rows) {
      const wrapper = document.createElement('div');
      wrapper.className = 'runtime-item';
      const dt = document.createElement('dt');
      const dd = document.createElement('dd');
      dt.textContent = row[0];
      dd.textContent = String(row[1]);
      wrapper.append(dt, dd);
      elements.runtime.append(wrapper);
    }
    renderRuntimeStatus(data, contextUsage, formatPermissionMode, stageCopy, maintainRuntime);
    renderWorkspaceState(data);
    renderTaskOverview(data);
    renderAgentRuns(data.agentRuns);
    renderChangeReview(data.review || {});
    renderToolHistory(data.review || {});
  }

  function renderToolHistory(review) {
    const tools = Array.isArray(review.toolCalls) ? review.toolCalls : [];
    elements.toolHistoryCount.textContent = String(tools.length);
    elements.toolHistory.replaceChildren();
    if (!tools.length) {
      const empty = document.createElement('p');
      empty.className = 'review-empty';
      empty.textContent = copy.noToolCalls;
      elements.toolHistory.append(empty);
      return;
    }
    for (const tool of tools) {
      const row = document.createElement('div');
      row.className = 'tool-history-row is-' + tool.status;
      const stateMark = document.createElement('span');
      stateMark.className = 'tool-history-mark';
      stateMark.textContent = tool.status === 'success' ? '✓' : tool.status === 'denied' ? '−' : tool.status === 'pending' ? '●' : '×';
      const content = document.createElement('span');
      const title = document.createElement('strong');
      title.textContent = tool.name || 'tool';
      const meta = document.createElement('small');
      const timing = Number.isFinite(tool.durationMs) ? (tool.durationMs < 1000 ? tool.durationMs + ' ms' : (tool.durationMs / 1000).toFixed(1) + ' s') : '—';
      meta.textContent = [tool.status, tool.risk, tool.decision, timing].filter(Boolean).join(' · ');
      content.append(title, meta);
      const time = document.createElement('time');
      time.textContent = relativeSessionTime(tool.startedAt);
      row.append(stateMark, content, time);
      elements.toolHistory.append(row);
    }
  }

  function renderWorkspaceState(data) {
    const plan = data.plan || {};
    const memory = data.memory || {};
    const render = (container, items, emptyText, kind) => {
      container.replaceChildren();
      if (!items.length) {
        const empty = document.createElement('p');
        empty.className = 'review-empty';
        empty.textContent = emptyText;
        container.append(empty);
        return;
      }
      for (const item of items) {
        const row = document.createElement('div');
        row.className = 'review-row' + (item.status ? ' is-' + item.status : '');
        const marker = document.createElement('span');
        marker.className = 'review-marker';
        marker.textContent = item.status === 'completed' ? '✓' : item.status === 'in_progress' ? '●' : '○';
        const text = document.createElement('span');
        text.className = 'review-text';
        text.textContent = item.text || '';
        row.append(marker, text);
        if (kind === 'memory') {
          const remove = document.createElement('button');
          remove.type = 'button';
          remove.className = 'review-action';
          remove.dataset.memoryRemove = item.id;
          remove.innerHTML = '${renderUiIcon("archive")}';
          remove.setAttribute('aria-label', language !== 'en' ? chinese('删除记忆', '刪除記憶') : 'Remove memory');
          row.append(remove);
        }
        container.append(row);
      }
    };
    const planItems = Array.isArray(plan.items) ? plan.items : [];
    const memoryItems = Array.isArray(memory.entries) ? memory.entries : [];
    elements.planCount.textContent = String(planItems.length);
    elements.memoryCount.textContent = String(memoryItems.length) + (memory.enabled === false ? (language !== 'en' ? chinese(' · 已暂停', ' · 已暫停') : ' · paused') : '');
    render(elements.planReview, planItems, language !== 'en' ? chinese('当前对话暂无计划步骤。', '目前對話尚無計畫步驟。') : 'No plan steps for this chat.', 'plan');
    render(elements.memoryReview, memoryItems, language !== 'en' ? chinese('暂无显式项目记忆。', '尚無明確的專案記憶。') : 'No explicit project memory.', 'memory');
  }

  function renderChangeReview(review) {
    state.changeReview = review;
    const signature = JSON.stringify([state.status?.session?.activeId, state.changeQuery, review.fileChanges, review.checkpoints, review.verification]);
    if (state.reviewSignature === signature) return;
    state.reviewSignature = signature;
    const rawChanges = Array.isArray(review.fileChanges) ? review.fileChanges : [];
    const latestByPath = new Map();
    for (const change of rawChanges) {
      if (change && change.path && !latestByPath.has(change.path)) latestByPath.set(change.path, change);
    }
    const allChanges = Array.from(latestByPath.values());
    const changesTabCount = byId('changesTabCount');
    changesTabCount.textContent = String(allChanges.length);
    changesTabCount.classList.toggle('is-nonzero', allChanges.length > 0);
    const query = state.changeQuery.trim().toLowerCase();
    const changes = query
      ? allChanges.filter((change) => String(change.path || '').toLowerCase().includes(query))
      : allChanges;
    elements.changeCount.textContent = query
      ? String(changes.length) + '/' + String(allChanges.length)
      : String(allChanges.length);
    const openPaths = new Set(Array.from(elements.changesList.querySelectorAll('details[open]'), card => card.dataset.path));
    const toggleAllBtn = document.getElementById('toggleAllChanges');
    if (toggleAllBtn) {
      toggleAllBtn.hidden = changes.length < 2;
      const anyClosed = changes.some((c) => !openPaths.has(c.path));
      toggleAllBtn.textContent = anyClosed ? (toggleAllBtn.dataset.expand || 'Expand all') : (toggleAllBtn.dataset.collapse || 'Collapse all');
    }
    elements.changesList.replaceChildren();
    if (!changes.length) {
      const empty = document.createElement('p');
      empty.className = 'review-empty';
      empty.textContent = query && allChanges.length
        ? (language === 'en' ? 'No matching changed files.' : chinese('没有匹配的变更文件。', '沒有相符的變更檔案。'))
        : copy.noChanges;
      elements.changesList.append(empty);
    } else {
      for (const change of changes) {
        const card = document.createElement('details');
        card.className = 'change-card';
        card.dataset.path = change.path;
        card.open = openPaths.has(change.path);
        const summary = document.createElement('summary');
        const path = document.createElement('strong');
        path.textContent = change.path;
        const diff = document.createElement('pre');
        diff.className = 'change-diff';
        let added = 0, removed = 0;
        for (const line of String(change.diff || '').split('\n')) {
          const row = document.createElement('span');
          row.className = 'change-diff-line';
          if (line.startsWith('+') && !line.startsWith('+++')) { row.classList.add('is-added'); added++; }
          else if (line.startsWith('-') && !line.startsWith('---')) { row.classList.add('is-deleted'); removed++; }
          else if (line.startsWith('@@')) row.classList.add('is-hunk');
          row.textContent = line || ' ';
          diff.append(row);
        }
        const meta = document.createElement('span');
        meta.className = 'change-summary-meta';
        if (added || removed) {
          const stat = document.createElement('em');
          stat.className = 'change-diff-stats';
          stat.textContent = (added ? '+' + added : '') + (added && removed ? ' ' : '') + (removed ? '-' + removed : '');
          meta.append(stat);
        }
        meta.append(document.createTextNode(relativeSessionTime(change.createdAt)));
        summary.append(path, meta);
        const actions = document.createElement('div');
        actions.className = 'change-actions';
        const restore = document.createElement('button');
        restore.type = 'button';
        restore.className = 'secondary-button change-restore';
        restore.dataset.rollbackFile = change.path;
        restore.setAttribute('aria-label', copy.restoreFile + ': ' + change.path);
        restore.textContent = copy.restoreFile;
        const copyDiff = document.createElement('button');
        copyDiff.type = 'button';
        copyDiff.className = 'secondary-button change-copy';
        copyDiff.setAttribute('aria-label', copy.copyDiff + ': ' + change.path);
        copyDiff.textContent = copy.copyDiff;
        copyDiff.addEventListener('click', async () => {
          try { await navigator.clipboard.writeText(change.diff || ''); showToast(copy.diffCopied, 'success'); }
          catch { showToast(copy.error, 'error'); }
        });
        actions.append(copyDiff, restore);
        card.append(summary, diff, actions);
        elements.changesList.append(card);
      }
    }

    const checkpoints = Array.isArray(review.checkpoints) ? review.checkpoints : [];
    elements.checkpointCount.textContent = String(checkpoints.length);
    elements.checkpointList.replaceChildren();
    if (!checkpoints.length) {
      const empty = document.createElement('p');
      empty.className = 'review-empty';
      empty.textContent = copy.noCheckpoints;
      elements.checkpointList.append(empty);
    } else {
      for (const checkpoint of checkpoints) {
        const row = document.createElement('div');
        row.className = 'checkpoint-row';
        const content = document.createElement('span');
        const title = document.createElement('strong');
        title.className = 'checkpoint-title';
        const seal = document.createElement('span');
        seal.className = 'checkpoint-seal-wrap';
        seal.setAttribute('aria-hidden', 'true');
        seal.innerHTML = '<svg class="checkpoint-seal" width="15" height="15" viewBox="0 0 20 20" fill="none"><circle class="seal-ring" cx="10" cy="10" r="7.5"/><path class="seal-cut" d="M7.2 7.4l2.4 2.8m1.6-3l2.4 2.8"/></svg>';
        const titleText = document.createElement('span');
        titleText.className = 'checkpoint-title-text';
        titleText.textContent = checkpoint.files && checkpoint.files.length
          ? checkpoint.files.slice(0, 2).join(', ') + (checkpoint.files.length > 2 ? ' +' + (checkpoint.files.length - 2) : '')
          : checkpoint.id.slice(0, 12);
        title.append(seal, titleText);
        title.setAttribute("aria-description", (checkpoint.files || []).join(', '));
        const meta = document.createElement('small');
        meta.textContent = relativeSessionTime(checkpoint.timestamp) + ' · ' + checkpoint.id.slice(0, 12);
        content.append(title, meta);
        const rewind = document.createElement('button');
        rewind.type = 'button';
        rewind.className = 'secondary-button checkpoint-rewind';
        rewind.dataset.rewindCheckpoint = checkpoint.id;
        rewind.setAttribute('aria-label', copy.rewindCheckpoint + ': ' + checkpoint.id.slice(0, 12));
        rewind.textContent = copy.rewindCheckpoint;
        row.append(content, rewind);
        elements.checkpointList.append(row);
      }
    }

    renderReviewResults(allChanges.length, review.verification || [], (en, zh, tw) => language === 'en' ? en : chinese(zh, tw), relativeSessionTime, verificationSummary);
  }

  async function applyReviewAction(action, button) {
    if (state.busy || button.disabled) return;
    const defaultLabel = action.action === 'rewind' ? copy.rewindCheckpoint : copy.restoreFile;
    if (button.dataset.confirmReview !== 'true') {
      button.dataset.confirmReview = 'true';
      button.textContent = copy.restoreConfirm;
      button._confirmTimer = window.setTimeout(() => {
        if (button.isConnected && !button.disabled) { delete button.dataset.confirmReview; button.textContent = defaultLabel; }
      }, 3500);
      return;
    }
    window.clearTimeout(button._confirmTimer);
    button.disabled = true;
    const controlId = 'review-' + String(action.action === 'rewind' ? action.checkpointId : action.path).replace(/[^a-zA-Z0-9_-]/g, '-');
    const controlPrompt = action.action === 'rewind' ? '/rewind ' + action.checkpointId : '/rollback ' + action.path;
    upsertControlTurn(controlId, controlPrompt, 'running', false);
    try {
      const result = await api('review', { json: action });
      upsertControlTurn(controlId, controlPrompt, 'completed', false);
      showToast(result.message || copy.restored, 'success');
      await Promise.all([renderMessages(), loadStatus()]);
    } catch (error) {
      upsertControlTurn(controlId, controlPrompt, 'failed', false);
      showToast(error.message || String(error), 'error');
    } finally {
      button.disabled = false;
      delete button.dataset.confirmReview;
      if (button.isConnected) button.textContent = defaultLabel;
    }
  }

  async function exportDiagnostics() {
    elements.exportTraceButton.disabled = true;
    try {
      const trace = await api('trace', { query: { history: '1' } });
      const blob = new Blob([JSON.stringify(trace, null, 2) + '\n'], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'cobun-diagnostics-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json';
      document.body.append(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      showToast(copy.traceExported, 'success');
    } catch (error) {
      showToast(error.message || String(error), 'error');
    } finally {
      elements.exportTraceButton.disabled = false;
    }
  }

  function isDefaultTask(path) {
    return Boolean(path && state.status?.defaultTaskPath)
      && projectPathKey(path) === projectPathKey(state.status.defaultTaskPath);
  }

  function syncTaskWorkspace() {
    const chat = document.body.dataset.mode === 'chat';
    const workspace = state.status?.workspace;
    const noProject = !chat && !document.body.classList.contains('choosing-project')
      && (isDefaultTask(workspace) || (workspace && workspace === decodeURIComponent(document.body.dataset.chatPath || '')));
    document.body.classList.toggle('task-no-project', Boolean(noProject));
    const prompt = elements.prompt.dataset;
    const placeholder = chat ? prompt.chatPlaceholder
      : noProject ? prompt.taskNoProjectPlaceholder || prompt.taskPlaceholder : prompt.taskPlaceholder;
    if (placeholder) elements.prompt.placeholder = placeholder;
  }

  function workspaceName(path) {
    if (isDefaultTask(path)) return 'CoBun';
    const parts = String(path || '').replace(/\\/g, '/').split('/').filter(Boolean);
    return parts[parts.length - 1] || 'CoBun';
  }

  function syncProviderOptions(data) {
    fillProviderSelectOptions(elements.providerSelect, data.provider || {});
    syncSelectControl(elements.providerSelect);
  }

  function needsChatModel() {
    if (document.body.dataset.mode !== 'chat' || !state.settingsCatalogLoaded) return false;
    const active = state.settingsProviders.find(profile => profile.id === state.status?.provider?.id);
    return active?.requiresApiKey === true && active.hasKey === false;
  }

  function openModelSettings(returnFocus) {
    setInspector(true, 'settings');
    providerAuth.showModelList();
    navigateSettingsSection('settingsModels');
    if (returnFocus) state.inspectorReturnFocus = returnFocus;
    if (needsChatModel() && !elements.settingsModelSelect.hidden) elements.settingsModelSelect.focus();
    else elements.inspectorContent.scrollTop = 0;
  }

  function syncSettingsModel(data) {
    const disconnected = needsChatModel();
    const choices = settingsSelection(data, state.settingsProviders, language, disconnected ? undefined : state.newConversationModel || null);
    if (disconnected) {
      const connected = new Set(state.settingsProviders.filter(p => p.hasKey).map(p => p.id));
      choices.modelOptions = choices.modelOptions.filter(option => connected.has(option.providerId));
    }
    const empty = disconnected && !choices.modelOptions.length;
    const fixed = state.newConversationModel;
    const target = fixed?.provider || data.provider?.id;
    const profile = state.settingsProviders.find(item => item.id === target);
    byId('customModelProvider').textContent = profile?.name || target || '';
    elements.settingsModelSelect.hidden = empty;
    const notice = byId('modelDisconnected');
    notice.hidden = !empty;
    const description = elements.settingsModelSelect.closest('.settings-row').querySelector('.settings-row-desc');
    description.textContent = empty ? notice.dataset.hint : notice.dataset.connected;
    elements.connectModel.textContent = empty ? elements.connectModel.dataset.connect : elements.connectModel.dataset.choose;
    updateSendButtonState();
    fillModelSelectOptions([elements.settingsModelSelect], choices, language);
  }

  function syncModelOptions(data) {
    fillModelSelectOptions([elements.modelSelect], data, language);
    syncSettingsModel(data);
    syncSelectControl(elements.modelSelect);
  }

  function relativeSessionTime(value) {
    const timestamp = Date.parse(value || '');
    if (!Number.isFinite(timestamp)) return '';
    const delta = Math.max(0, Date.now() - timestamp);
    const minutes = Math.floor(delta / 60000);
    if (minutes < 1) return language !== 'en' ? chinese('刚刚', '剛剛') : 'now';
    if (minutes < 60) return language !== 'en' ? minutes + chinese(' 分钟', ' 分鐘') : minutes + 'm';
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return language !== 'en' ? hours + chinese(' 小时', ' 小時') : hours + 'h';
    const days = Math.floor(hours / 24);
    return language !== 'en' ? days + ' 天' : days + 'd';
  }

  const createSessionButton = ${createSessionButton.toString()};
  function renderSessionNavigation(sessionData) {
    state.sessionData = sessionData || {};
    const sessions = Array.isArray(sessionData && sessionData.recent)
      ? sessionData.recent
      : [];
    const archivedSessions = Array.isArray(sessionData && sessionData.archived)
      ? sessionData.archived
      : [];
    const active = sessions.find((session) => session.active);
    const activeTitle = state.status?.projectArchivedAt ? byId('archivedWorkspace').querySelector('h2').textContent : active && active.title || copy.untitledTask;
    byId('workspaceName').textContent = activeTitle;
    const query = state.sessionQuery.trim().toLocaleLowerCase();
    const matchingSessions = query
      ? sessions.filter((session) => [session.title, session.model]
          .filter(Boolean)
          .some((value) => String(value).toLocaleLowerCase().includes(query)))
      : sessions;
    const visibleSessions = matchingSessions.slice(0, state.sessionLimit);
    const running = session => state.status?.backgroundSessions?.includes(session.id);
    const sessionMeta = session => running(session) ? copy.running : relativeSessionTime(session.updatedAt);
    const renderList = (container, items, standalone = false) => reconcileNavigation(
      container, items, session => session.id,
      session => [session.title, session.model, Boolean(session.active), Boolean(session.pinned), sessionMeta(session)],
      session => {
        const isActive = Boolean(session.active);
        const isPinned = Boolean(session.pinned);
        const row = document.createElement('div');
        row.className = 'session-row'
          + (isPinned ? ' is-pinned' : '')
          + (isActive ? ' is-active' : '');
        const button = createSessionButton(session, standalone, session.title || copy.untitledTask,
          copy.recentSession, sessionMeta(session));
        row.append(button);
        if (running(session)) row.dataset.background = 'true';
        if (standalone || running(session)) return row;
        const actions = document.createElement('span');
        actions.className = 'session-actions';
        const menuTrigger = document.createElement('button');
        menuTrigger.type = 'button';
        menuTrigger.className = 'session-action session-menu-trigger';
        menuTrigger.dataset.sessionMenu = 'active';
        menuTrigger.dataset.sessionId = session.id;
        menuTrigger.dataset.sessionActive = isActive ? 'true' : 'false';
        menuTrigger.dataset.sessionPinned = isPinned ? 'true' : 'false';
        menuTrigger.setAttribute('aria-haspopup', 'menu');
        menuTrigger.setAttribute('aria-expanded', 'false');
        const moreLabel = language === 'en' ? 'More actions' : '更多操作';
        menuTrigger.setAttribute('aria-label', moreLabel);
        menuTrigger.innerHTML = '<svg class="ui-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><circle cx="6" cy="12" r="1.35"/><circle cx="12" cy="12" r="1.35"/><circle cx="18" cy="12" r="1.35"/></svg>';
        actions.append(menuTrigger);
        pinnedSidebar.attachChatPin(actions, session, isPinned, false, copy);
        row.append(actions);
        return row;
      }
    );
    const hoistPinned = document.body.dataset.mode !== 'chat' && document.body.dataset.chatOnly !== 'true' && !query && !state.status?.projectArchivedAt && !pinnedSidebar.isCurrentPinned();
    const pinnedVisible = hoistPinned ? matchingSessions.filter((session) => session.pinned) : [];
    const regularVisible = hoistPinned ? matchingSessions.filter((session) => !session.pinned).slice(0, state.sessionLimit) : visibleSessions;
    if (pinnedSidebar.chatHost()) renderList(pinnedSidebar.chatHost(), pinnedVisible, false);
    pinnedSidebar.syncCurrentChats(pinnedVisible.length);
    renderList(elements.recentSessions, regularVisible, false);
    const standalone = state.status?.standaloneChats?.recent || [];
    byId('standaloneSection').hidden = !standalone.length;
    renderList(elements.standaloneSessions, standalone.slice(0, state.standaloneLimit), true);
    byId('standaloneShowMore').hidden = standalone.length <= state.standaloneLimit;
    renderArchivedChats(archivedSessions, {
      projectTitle: document.body?.dataset?.chatOnly !== 'true' && state.status?.workspace && !isDefaultTask(state.status.workspace)
        ? workspaceName(state.status.workspace)
        : '',
      untitledTask: copy.untitledTask,
      fallbackRestore: copy.restoreSession || 'Restore',
      formatTime: relativeSessionTime,
    });
    elements.sessionSearchField.hidden = sessions.length < 12 && !query;
    elements.sessionShowMore.hidden = visibleSessions.length >= matchingSessions.length;
    elements.recentEmpty.textContent = query ? copy.noMatchingChats : copy.noRecentTasks;
    elements.recentEmpty.hidden = regularVisible.length > 0;
    syncScrollAffordance(elements.projectChatBody);
  }

  function renderProjectNavigation(projects, currentWorkspace) {
    const current = projectPathKey(currentWorkspace || '');
    pinnedSidebar.syncProjects(projects, currentWorkspace, state.status?.workspaceProjectId, state.status?.backgroundSessions || [], copy.running);
    const recentProjects = (Array.isArray(projects) ? projects : [])
      .filter((item) => item.available === true && !item.archivedAt && !item.pinnedAt && item.id !== state.status?.workspaceProjectId && projectPathKey(item.path || '') !== current && item.path !== decodeURIComponent(document.body.dataset.chatPath || ''));
    const hints = projectFolderHints([
      ...(currentWorkspace && !isDefaultTask(currentWorkspace)
        ? [{ name: workspaceName(currentWorkspace), path: currentWorkspace }] : []),
      ...recentProjects.map(p => ({name: p.name || workspaceName(p.path), path: p.path})),
    ]);
    reconcileNavigation(elements.projectList, recentProjects, project => project.id || project.path,
      project => [project.name, project.path, hints.get(project.path), pinnedSidebar.previewSignature(project.recentChats)],
      project => pinnedSidebar.projectGroup(project, hints.get(project.path)));
    elements.recentProjectsShell.hidden = elements.projectList.childElementCount === 0;
    syncScrollAffordance(elements.projectList);
    window.dispatchEvent(new Event('cobun:projects-updated'));
  }

  async function updateSession(action) {
    if ((action.action === 'new' || action.action === 'resume') && canNavigateWorkspace() &&
      (state.busy || (action.sessionId && state.status?.backgroundSessions?.includes(action.sessionId)))) {
      const intent = action.action === 'new' ? { newSession: true } : { sessionId: action.sessionId };
      return launchProject(state.status.workspace, elements.newTaskButton, false, false, intent);
    }
    if (!state.ready || state.busy || state.sessionChanging || state.projectLaunchPending) return;
    state.sessionChanging = true;
    const target = Array.from(elements.recentSessions.querySelectorAll('[data-session-id]'))
      .find(button => button.dataset.sessionId === action.sessionId && button.classList.contains('recent-session'));
    if (action.action === 'resume' && target) target.setAttribute('aria-busy', 'true');
    const navigates = action.action === 'new' || action.action === 'resume' || action.action === 'fork';
    updateSendButtonState();
    try {
      await api(action.action === 'rename-chat' ? 'changeProject' : 'changeSession', {
        json: action,
      });
      if (action.action === 'delete' && state.status) {
        const deleted = drafts.key(state.status.workspace || '', action.sessionId);
        drafts.write(deleted, '');
        discardAttachmentDraft(deleted);
      }
      if (navigates) {
        const snapshot = await loadStatus();
        if (!snapshot) connectEvents();
      } else {
        await loadStatus();
      }
      if (navigates) {
        closeSidebar();
        elements.prompt.focus();
      }
    } catch (error) {
      showToast(formatActionableError(error.message || String(error)), 'error');
      connectEvents();
    } finally {
      target?.removeAttribute('aria-busy');
      state.sessionChanging = false;
      updateSendButtonState();
    }
  }

  async function loadStatus() {
    const epoch = state.statusEpoch, request = ++state.statusRequest;
    let requestedTurn = state.activeTurnId;
    const data = await api('status');
    if (epoch !== state.statusEpoch || request !== state.statusRequest) return;
    const sessionId = data.session?.activeId || '';
    const previousRevision = state.status?.context?.revision;
    const previousId = state.status?.session?.activeId;
    const previousWorkspace = state.status?.workspace;
    const workspaceChanged = previousWorkspace !== undefined && previousWorkspace !== (data.workspace || '');
    const sessionOrWorkspaceChanged =
      (previousId !== undefined && previousId !== sessionId)
      || workspaceChanged;
    if (sessionOrWorkspaceChanged || state.status?.turn?.id !== data.turn?.id) {
      state.agentSteeringId = null;
      state.agentSteeringDraft = '';
    }
    if (workspaceChanged) {
      state.settingsCatalogPromise = null;
      state.settingsCatalogLoaded = false;
      state.skills = null;
      state.skillsPromise = null;
      state.skillRequestId++;
      cachedWorkspaceFiles = [];
      closeContextPicker({ skipRestore: true });
    }
    if (sessionOrWorkspaceChanged) {
      cancelScheduledStreamFlush();
      state.pendingDelta = state.pendingThinking = state.streamText = '';
      state.currentThinkingRow = null;
      state.toolRows.clear();
      requestedTurn = state.activeTurnId = state.controlTurnId = null;
      state.controlPrompt = '';
      state.stopping = state.externalTurn = state.observingRemoteTurn = false;
      renderPendingApproval(null);
      setBusy(false, '');
      clearActivity();
      state.controlTurns.clear();
      state.changeQuery = '';
      if (elements.changeFilter) elements.changeFilter.value = '';
      resetConversationHistory();
    }
    if (data.movedDraft && sessionId) drafts.write(drafts.key(data.workspace, sessionId), data.movedDraft);
    activateComposerDraft(data.workspace || '', sessionId);
    state.status = data;
    if (data.canBackground && data.workspaceMode && (document.body.dataset.mode !== data.workspaceMode ||
        (state.bindingWorkspace && sessionOrWorkspaceChanged))) {
      showWorkspaceMode(data.workspaceMode, false, state.bindingWorkspace);
    } else if (previousWorkspace === undefined || workspaceChanged) {
      syncTaskWorkspace();
      window.dispatchEvent(new Event('cobun:workspace-mode-changed'));
    }
    state.promptQueue = Array.isArray(data.inputQueue) ? data.inputQueue : [];
    renderPromptQueue();
    const recovery = data.session && data.session.recovery;
    if (recovery) {
      const recoveryKey = recovery.sessionId + ':' + recovery.recoveryCount;
      if (state.lastRecoveryKey !== recoveryKey) {
        state.lastRecoveryKey = recoveryKey;
        const details = [];
        if (recovery.repairedToolCalls) details.push(String(recovery.repairedToolCalls) + (language !== 'en' ? chinese(' 个工具调用已封口', ' 個工具呼叫已封口') : ' tool call(s) sealed'));
        if (recovery.resetPlanItems) details.push(String(recovery.resetPlanItems) + (language !== 'en' ? chinese(' 个计划项已退回待办', ' 個計畫項目已退回待辦') : ' plan item(s) returned to pending'));
        upsertControlTurn(
          'recovery-' + recoveryKey.replace(/[^a-zA-Z0-9_-]/g, '-'),
          copy.sessionRecovered,
          'completed',
          false,
        );
        showToast(copy.sessionRecovered + (details.length ? ' · ' + details.join(' · ') : ''), 'warning');
      }
    }
    const projectPath = isDefaultTask(data.workspace) ? '' : data.workspace || '';
    const name = projectPath ? workspaceName(projectPath) : '';
    byId('workspacePath').textContent = name;
    byId('workspaceFolder').textContent = projectPath;
    byId('sidebarWorkspace').textContent = name;
    byId('sidebarWorkspace').removeAttribute('title');
    elements.projectToggle.removeAttribute('title');
    elements.projectToggle.dataset.sidebarTip = projectPath;
    elements.projectToggle.setAttribute('aria-description', projectPath);
    const archiveSources = [...(data.projects || [])];
    if (data.standaloneChats?.archived?.length) {
      archiveSources.push({ id: data.standaloneChats.id, path: '', name: byId('standaloneHeading').textContent,
        archivedChats: data.standaloneChats.archived });
    }
    projectArchive.render(archiveSources, data.workspaceProjectId);
    if (previousWorkspace === undefined || workspaceChanged) {
      setProjectExpanded(pinnedSidebar.restoreExpansion(data.projectExpansion || [], data.workspaceProjectId));
    }
    renderProjectNavigation(data.projects || [], data.workspace);
    renderSessionNavigation(data.session || {});
    syncNavigationControls(true);
    if (sessionOrWorkspaceChanged || (previousId !== undefined && state.messageSessionId !== sessionId)) {
      await renderMessages({ forceBottom: true, resetHistory: true });
    } else if (previousRevision && data.context?.revision && previousRevision !== data.context.revision && !state.busy) {
      await renderMessages();
    }
    if (epoch !== state.statusEpoch || request !== state.statusRequest) return;
    elements.runtimeUpdated.textContent = formatTime(data.updatedAt);
    fillRuntime(data);
    syncProviderOptions(data);
    syncModelOptions(data);
    modelPicker.sync(data);
    if (!state.settingsCatalogLoaded) {
      await loadSettingsCatalog();
    }
    elements.settingsAgentProfileSelect.value = data.agent && data.agent.profile || '';
    const contextCount = Number(data.context && data.context.relevantFiles || 0);
    elements.contextChipCount.textContent = String(contextCount);
    elements.contextChipCount.hidden = contextCount === 0;
    elements.contextChipCount.setAttribute('aria-label', String(contextCount));
    elements.contextPickerButton.setAttribute(
      'aria-label',
      copy.context + (contextCount ? ' · ' + contextCount : ''),
    );
    renderContextShelf(data.context || {});
    if (epoch !== state.statusEpoch || request !== state.statusRequest) return;
    renderPendingApproval(data.approval);
    setEmptyState();

    const activeLanguage = data.language || language;
    elements.languageOptions.querySelectorAll('[data-language-value]').forEach((button) => {
      const active = button.dataset.languageValue === activeLanguage;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    const permissions = data.permissions || {};
    const mode = permissions.mode || 'normal';
    const auto = elements.permissionSelect.querySelector('option[value="auto"]');
    auto.dataset.displayLabel = mode === 'auto' && !permissions.fullAccess
      ? stageCopy('Auto (limited)', '自动（受限）', '自動（受限）') : auto.textContent;
    elements.permissionSelect.value = mode;
    syncSelectControl(elements.permissionSelect);
    elements.permissionSegments.querySelectorAll('[data-mode]').forEach((button) => {
      const active = button.dataset.mode === mode;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    const modeSummary = mode === 'auto'
      ? (permissions.fullAccess ? copy.permissionFullAccess : copy.permissionAutoLimited)
      : mode === 'strict'
        ? copy.permissionStrict
        : mode === 'plan'
          ? copy.permissionPlan
          : copy.permissionNormal;
    const hardGuardsEnabled = permissions.dangerousCommandsBlocked !== false
      && permissions.secretsProtected !== false
      && permissions.workspaceBoundary !== false;
    const permissionSummary = modeSummary + ' ' + (permissions.fullAccess
      ? copy.permissionNoGuards
      : hardGuardsEnabled
        ? copy.permissionGuards
        : copy.permissionGuardsReduced);
    if (elements.permissionSummary.textContent !== permissionSummary) {
      elements.permissionSummary.textContent = permissionSummary;
    }
    elements.permissionSummary.classList.toggle('is-full-access', Boolean(permissions.fullAccess));
    elements.permissionSummary.classList.toggle('is-warning', !hardGuardsEnabled || (mode === 'auto' && !permissions.fullAccess));
    elements.agentMaxIterations.value = String(data.agent && data.agent.maxIterations || 200);
    const webSearch = data.tools && data.tools.webSearch || {};
    elements.searchProvider.value = webSearch.provider || 'auto';
    syncSelectControl(elements.searchProvider);
    elements.searchMax.value = webSearch.maxResults || 8;
    syncSearchSettings(Boolean(webSearch.enabled));
    const skills = data.skills || {};
    elements.skillsEnabled.checked = Boolean(skills.enabled);
    elements.skillsMaxActive.value = String(skills.maxActive == null ? 3 : skills.maxActive);
    elements.skillActivationSegments.querySelectorAll('[data-skill-activation]').forEach((button) => {
      const active = button.dataset.skillActivation === (skills.activation || 'auto');
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    syncSkillControls(Boolean(skills.enabled));
    if (!state.skills && document.body.dataset.mode === 'task') await loadSkills();
    elements.cache.textContent = data.cacheDiagnostics || '—';
    const hitTokens = data.session && data.session.cacheReadTokens || 0;
    elements.cacheSummary.textContent = hitTokens ? String(hitTokens) + ' tokens' : '—';

    if (requestedTurn === state.activeTurnId && data.turn && data.turn.active) {
      state.observingRemoteTurn = data.turn.observed === true;
      state.activeTurnId = data.turn.id;
      state.stopping = Boolean(data.turn.cancelRequested);
      setBusy(true, state.stopping ? copy.stopping : copy.working);
      ensureStreamingTurn(data.turn.id);
    } else if (requestedTurn === state.activeTurnId && state.busy && !state.submitting) {
      if (requestedTurn && !state.externalTurn && !sessionOrWorkspaceChanged) {
        // A replay gap can outlive the terminal event. Resolve the exact admission before
        // clearing the in-flight view; the shared workspace may already have accepted another turn.
        const receipt = await api('turn', { query: { turnId: requestedTurn, sessionId } })
          .catch(error => { if (error.status !== 404) throw error; });
        if (epoch !== state.statusEpoch || request !== state.statusRequest || requestedTurn !== state.activeTurnId) return;
        if (receipt?.turnId === requestedTurn && receipt.sessionId === sessionId) {
          if (receipt.status === 'running') {
            state.observingRemoteTurn = true;
            return data;
          }
          if (['completed', 'failed', 'aborted', 'interrupted'].includes(receipt.status)) {
            await finishTurn(receipt, false);
            return data;
          }
        }
      }
      state.observingRemoteTurn = false;
      cancelScheduledStreamFlush();
      flushStream();
      state.activeTurnId = null;
      state.externalTurn = false;
      setBusy(false, '');
      await renderMessages();
    }
    return data;
  }

  async function loadSettingsCatalog(force) {
    if (!force && state.settingsCatalogPromise) return state.settingsCatalogPromise;
    if (state.settingsCatalogLoaded && !force) return;
    const request = (async () => {
      const data = await api('settings');
      if (state.settingsCatalogPromise !== request) return;
      const select = elements.settingsAgentProfileSelect;
      const automaticLabel = select.options[0] && select.options[0].textContent
        || (language === 'en' ? 'Default · no profile' : chinese('默认 · 不使用配置', '預設 · 不使用設定'));
      select.replaceChildren();
      const automatic = document.createElement('option');
      automatic.value = '';
      automatic.textContent = automaticLabel;
      select.append(automatic);
      for (const profile of data.agentProfileOptions || []) {
        const option = document.createElement('option');
        option.value = profile.id;
        if (profile.isolation === 'worktree') {
          option.disabled = true;
          option.label = profile.label + ' · ' + stageCopy('Requires isolated launch', '需要隔离启动', '需要隔離啟動');
        }
        option.textContent = profile.label + (profile.source ? ' · ' + profile.source : '');
        option.setAttribute("aria-description", [profile.description, profile.provider, profile.model, profile.isolation,
          profile.mcpServerCount !== null && profile.mcpServerCount !== undefined
            ? 'MCP ' + profile.mcpServerCount
            : '',
          profile.hookEvents && profile.hookEvents.length
            ? 'hooks: ' + profile.hookEvents.join(', ')
            : '']
          .filter(Boolean)
          .join(' · '));
        select.append(option);
      }
      select.value = data.agentProfile || '';
      state.newConversationModel = data.newConversationModel || null;
      state.settingsProviders = data.providerProfiles || [];
      providerAuth.render(state.settingsProviders);
      state.settingsCatalogLoaded = true;
      if (state.status) { syncSettingsModel(state.status); modelPicker.sync(state.status); }
    })();
    state.settingsCatalogPromise = request;
    try {
      await request;
    } finally {
      if (state.settingsCatalogPromise === request) state.settingsCatalogPromise = null;
    }
  }

  function syncSearchSettings(enabled) {
    const supportsTools = !(
      state.status
      && state.status.provider
      && state.status.provider.toolCalls === false
    );
    elements.searchEnabled.checked = enabled;
    elements.searchToggle.hidden = !supportsTools;
    elements.searchToggle.setAttribute('aria-pressed', enabled ? 'true' : 'false');
    const disabled = !enabled || state.busy;
    elements.searchDependencies.classList.toggle('is-disabled', !enabled);
    elements.searchDependencies.setAttribute('aria-disabled', disabled ? 'true' : 'false');
    elements.searchProvider.disabled = disabled;
    syncSelectControl(elements.searchProvider);
    elements.searchMax.disabled = disabled;
  }

  function reconcileStatus() {
    if (state.statusRefresh) return state.statusRefresh;
    const refresh = loadStatus()
      .catch((error) => showToast(error.message || String(error), 'error'))
      .finally(() => {
        if (state.statusRefresh === refresh) state.statusRefresh = null;
      });
    state.statusRefresh = refresh;
    return refresh;
  }

  function syncActivityControls() {
    elements.clearActivity.disabled = state.activityRows === 0;
  }

  function addActivity(message, kind, key) {
    elements.activityEmpty.hidden = true;
    if (key) {
      const existing = key === 'thinking' ? state.currentThinkingRow : state.toolRows.get(key);
      if (existing) {
        existing.querySelector('span').textContent = message;
        existing.className = 'activity-row' + (kind ? ' is-' + kind : '');
        existing.dataset.activityKind = kind || 'running';
        applyActivityFilter();
        return existing;
      }
    }
    const row = document.createElement('div');
    row.className = 'activity-row' + (kind ? ' is-' + kind : '');
    row.dataset.activityKind = kind || 'running';
    const text = document.createElement('span');
    text.textContent = message;
    const time = document.createElement('time');
    time.className = 'activity-time';
    time.textContent = formatTime();
    row.append(text, time);
    elements.events.append(row);
    state.activityRows += 1;
    if (key === 'thinking') state.currentThinkingRow = row;
    else if (key) state.toolRows.set(key, row);
    while (state.activityRows > 80) {
      const first = elements.events.querySelector('.activity-row');
      if (!first) break;
      if (state.currentThinkingRow === first) state.currentThinkingRow = null;
      for (const [rowKey, row] of state.toolRows) {
        if (row === first) state.toolRows.delete(rowKey);
      }
      first.remove();
      state.activityRows -= 1;
    }
    syncActivityControls();
    applyActivityFilter();
    return row;
  }

  function applyActivityFilter() {
    elements.activityFilters.querySelectorAll('[data-activity-filter]').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.activityFilter === state.activityFilter));
    });
    let visibleCount = 0;
    elements.events.querySelectorAll('.activity-row').forEach((row) => {
      const kind = row.dataset.activityKind || 'running';
      row.hidden = state.activityFilter === 'issues'
        ? !['error', 'warning'].includes(kind)
        : state.activityFilter === 'running' ? kind !== 'running' : false;
      if (!row.hidden) visibleCount += 1;
    });
    elements.activityEmpty.hidden = visibleCount > 0;
  }

  function clearActivity() {
    elements.events.querySelectorAll('.activity-row').forEach((row) => row.remove());
    elements.activityEmpty.hidden = false;
    state.activityRows = 0;
    state.currentThinkingRow = null;
    state.toolRows.clear();
    syncActivityControls();
  }

  async function applySettings(patch, quiet) {
    const previousRequest = state.settingsPromise;
    const touchesSkills = Object.keys(patch).some((key) => key.startsWith('skills'));
    if (touchesSkills) changeSkillSettingsPending(1);
    const request = (async () => {
      if (previousRequest) await previousRequest.catch(() => {});
      let settingsSaved = false;
      try {
        await api('saveSettings', {
          json: patch,
        });
        settingsSaved = true;
        await loadStatus();
        if ('newConversationModel' in patch || 'agentProfile' in patch) {
          await loadSettingsCatalog(true);
        }
        if (touchesSkills) await loadSkills(true);
      } catch (error) {
        error.settingsSaved = settingsSaved;
        const recovery = [loadStatus().catch(() => {})];
        if (touchesSkills) recovery.push(loadSkills(true).catch(() => {}));
        await Promise.all(recovery);
        showToast(error.message || String(error), 'error');
        throw error;
      }
    })();
    state.settingsPromise = request;
    try {
      await request;
    } finally {
      if (state.settingsPromise === request) state.settingsPromise = null;
      if (touchesSkills) changeSkillSettingsPending(-1);
    }
  }

  function isControlCommand(value) {
    if (value.startsWith('!')) return true;
    const name = value.split(/\s+/, 1)[0].toLowerCase();
    return controlCommands.includes(name);
  }

  function renderPromptQueue() {
    const activeEditor = document.activeElement && document.activeElement.closest
      ? document.activeElement.closest('[data-queue-editor]')
      : null;
    const restoreEditorFocus = Boolean(
      activeEditor && activeEditor.dataset.queueEditor === state.queueEditingId,
    );
    const selectionStart = restoreEditorFocus ? activeEditor.selectionStart : null;
    const selectionEnd = restoreEditorFocus ? activeEditor.selectionEnd : null;
    elements.promptQueueList.replaceChildren();
    elements.promptQueue.hidden = state.promptQueue.length === 0;
    byId('queueCount').textContent = String(state.promptQueue.length);
    if (!state.promptQueue.length) elements.promptQueue.open = false;
    if (!state.promptQueue.some((item) => item.id === state.queueEditingId)) {
      state.queueEditingId = null;
      state.queueEditDraft = '';
    }
    for (let index = 0; index < state.promptQueue.length; index += 1) {
      const row = document.createElement('div');
      row.className = 'prompt-queue-row';
      row.dataset.queueId = state.promptQueue[index].id;
      const number = document.createElement('span');
      number.className = 'prompt-queue-number';
      number.textContent = String(index + 1);
      const item = state.promptQueue[index];
      if (state.queueEditingId === item.id) {
        row.classList.add('is-editing');
        const editor = document.createElement('textarea');
        editor.className = 'prompt-queue-editor';
        editor.dataset.queueEditor = item.id;
        editor.value = state.queueEditDraft;
        editor.maxLength = 100000;
        editor.rows = 2;
        editor.setAttribute('aria-label', copy.editQueued);
        const editActions = document.createElement('div');
        editActions.className = 'prompt-queue-edit-actions';
        const save = document.createElement('button');
        save.type = 'button';
        save.dataset.queueAction = 'save';
        save.dataset.queueId = item.id;
        save.textContent = copy.saveQueued;
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.dataset.queueAction = 'cancel-edit';
        cancel.dataset.queueId = item.id;
        cancel.textContent = copy.cancelQueueEdit;
        editActions.append(save, cancel);
        row.append(number, editor, editActions);
        elements.promptQueueList.append(row);
        continue;
      }
      const text = document.createElement('span');
      text.className = 'prompt-queue-text';
      text.textContent = item.text + (item.attachmentCount ? ' · 📎 ' + item.attachmentCount : '') + (item.mode === 'steer' ? ' · ↯' : '');
      const actions = document.createElement('div');
      actions.className = 'prompt-queue-actions';
      actions.setAttribute('aria-label', copy.queueActions);
      const addAction = (action, label, glyph, disabled) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.queueAction = action;
        button.dataset.queueId = item.id;
        button.textContent = glyph;
        button.setAttribute('aria-label', label);
        button.disabled = Boolean(disabled);
        actions.append(button);
      };
      addAction('edit', copy.editQueued, '✎', false);
      addAction('move-up', copy.moveQueuedEarlier, '↑', index === 0);
      addAction('move-down', copy.moveQueuedLater, '↓', index === state.promptQueue.length - 1);
      addAction('steer', copy.steerQueued, '↯', item.mode === 'steer' || !state.busy);
      addAction('remove', copy.removeQueued, '×', false);
      row.append(number, text, actions);
      elements.promptQueueList.append(row);
    }
    if (restoreEditorFocus && state.queueEditingId) {
      const editor = elements.promptQueueList.querySelector(
        '[data-queue-editor="' + CSS.escape(state.queueEditingId) + '"]',
      );
      if (editor) {
        editor.focus();
        if (selectionStart !== null && selectionEnd !== null) {
          editor.setSelectionRange(selectionStart, selectionEnd);
        }
      }
    }
  }

  function changeInputQueue(action) {
    return api('inputQueue', { json: { ...action, sessionId: state.status?.session?.activeId || undefined } });
  }

  function confirmQueuedDraft(scope, attachments, attachmentIds, composer) {
    consumeAttachments(attachmentIds, attachments);
    if (composer.snippets) changeSubmittedSnippets(scope, composer.snippets);
    if (drafts.active !== scope && scope && drafts.read(scope) === composer.rawText) drafts.write(scope, '');
    if (drafts.active === scope && elements.prompt.value === composer.rawText) {
      elements.prompt.value = '';
      drafts.save('');
      autoSizePrompt();
    }
  }

  function queueIdentity(sessionId, mode, prompt, attachmentIds) {
    return [sessionId, 'inputQueue', mode, prompt, attachmentIds];
  }

  async function queueRequest(action, intent, sessionId, mode, prompt, attachmentIds) {
    const result = await api('inputQueue', { json: { action, requestId: intent.id, sessionId, mode, prompt, attachmentIds } });
    if (result.requestId !== intent.id || result.sessionId !== sessionId ||
      !(result.inputId === null || (typeof result.inputId === 'string' && /^input_[a-zA-Z0-9_-]+$/.test(result.inputId)))) {
      throw new Error('CoBun API returned an invalid queue receipt.');
    }
    return result.inputId !== null;
  }

  // Pressing Send after a busy task becomes idle must not run a consumed follow-up again.
  async function resolvePendingQueue(value, composer) {
    if (!state.status?.queueReceipts) return false;
    if (state.queueSubmitting) return true;
    const scope = drafts.active;
    const sessionId = state.status.session?.activeId;
    const attachments = state.attachments;
    const ids = attachments.map(item => item.id);
    state.queueSubmitting = true;
    try {
      let accepted = false;
      const resolved = [];
      for (const mode of ['follow_up', 'steer']) {
        const pending = await prepareTurnIntent.find(scope || '', queueIdentity(sessionId, mode, value, ids));
        if (pending) {
          accepted = await queueRequest('settle', pending, sessionId, mode, value, ids) || accepted;
          resolved.push(pending);
        }
      }
      if (accepted) confirmQueuedDraft(scope, attachments, ids, composer);
      for (const intent of resolved) intent.clear();
      return accepted || scope !== drafts.active || sessionId !== state.status?.session?.activeId ||
        composer.rawText !== elements.prompt.value || state.busy;
    } catch (error) {
      showToast(formatActionableError(error.message || String(error)), 'error');
      return true;
    } finally {
      state.queueSubmitting = false;
      updateSendButtonState();
    }
  }

  async function queuePrompt(prompt, mode, composer) {
    const value = String(prompt || '').trim();
    if (!state.ready || state.sessionChanging || state.projectLaunchPending || state.stopping || state.queueSubmitting || !value) return;
    const attachments = state.attachments;
    const attachmentIds = attachments.map(attachment => attachment.id);
    const scope = drafts.active;
    const sessionId = state.status?.session?.activeId;
    const queueMode = mode === 'steer' ? 'steer' : 'follow_up';
    state.queueSubmitting = true;
    if (document.activeElement === elements.queueButton || document.activeElement === elements.steerButton)
      elements.prompt.focus();
    updateSendButtonState();
    let intent;
    try {
      if (state.status?.queueReceipts && sessionId) {
        intent = await prepareTurnIntent(scope || '', queueIdentity(sessionId, queueMode, value, attachmentIds));
        if (scope !== drafts.active || sessionId !== state.status?.session?.activeId) {
          if (!intent.retry) intent.clear();
          return;
        }
        try {
          if (!await queueRequest('enqueue', intent, sessionId, queueMode, value, attachmentIds)) {
            intent.clear();
            return;
          }
        } catch (error) {
          if (!intent.retry && [400, 401, 403, 404, 409, 413, 422, 429].includes(error.status)) intent.clear();
          throw error;
        }
      } else {
        await changeInputQueue({ action: 'enqueue', prompt: value, mode: queueMode, attachmentIds });
      }
      confirmQueuedDraft(scope, attachments, attachmentIds, composer || { rawText: prompt });
      intent?.clear();
      await loadStatus();
    } catch (error) {
      showToast(error.message || String(error), 'error');
    } finally {
      state.queueSubmitting = false;
      updateSendButtonState();
    }
  }

  async function removeQueuedPrompt(inputId) {
    if (!inputId) return;
    try {
      await changeInputQueue({ action: 'remove', inputId });
      await loadStatus();
    } catch (error) {
      showToast(error.message || String(error), 'error');
    }
  }

  let queueEditorRequest = 0;
  async function openQueueEditor(inputId) {
    const serial = ++queueEditorRequest;
    const sessionId = state.status?.session?.activeId;
    const item = state.promptQueue.find(entry => entry.id === inputId);
    if (!item) return;
    try {
      const detail = state.status?.queueEditor
        ? await changeInputQueue({ action: 'read', inputId })
        : { prompt: item.text, inputId, sessionId };
      if (serial !== queueEditorRequest || sessionId !== state.status?.session?.activeId ||
        !state.promptQueue.some(entry => entry.id === inputId)) return;
      if (detail.inputId !== inputId || detail.sessionId !== sessionId || typeof detail.prompt !== 'string' ||
        (state.status?.queueEditor && !/^[a-f0-9]{64}$/.test(detail.revision))) {
        throw new Error('CoBun returned an invalid queued message.');
      }
      state.queueEditingId = inputId;
      state.queueEditSession = sessionId;
      state.queueEditRevision = detail.revision;
      state.queueEditDraft = detail.prompt;
      renderPromptQueue();
      const editor = elements.promptQueueList.querySelector('[data-queue-editor]');
      if (editor) {
        editor.focus();
        editor.setSelectionRange(editor.value.length, editor.value.length);
      }
    } catch (error) {
      if (serial === queueEditorRequest && sessionId === state.status?.session?.activeId)
        showToast(formatActionableError(error.message || String(error)), 'error');
    }
  }

  async function updateQueuedPrompt(inputId, patch) {
    if (!inputId) return false;
    try {
      await changeInputQueue({ action: 'update', inputId, ...patch });
      state.queueEditingId = null;
      state.queueEditDraft = '';
      await loadStatus();
      return true;
    } catch (error) {
      showToast(error.message || String(error), 'error');
      return false;
    }
  }

  async function moveQueuedPrompt(inputId, direction) {
    if (!inputId) return false;
    try {
      await changeInputQueue({ action: 'move', inputId, direction });
      await loadStatus();
      return true;
    } catch (error) {
      showToast(error.message || String(error), 'error');
      return false;
    }
  }

  async function clearPromptQueue() {
    try {
      await changeInputQueue({ action: 'clear' });
      await loadStatus();
    } catch (error) {
      showToast(error.message || String(error), 'error');
    }
  }

  function formatActionableError(raw) {
    const text = String(raw || '').trim() || copy.failed;
    if (/is already open in another Task instance/i.test(text)) {
      return language === 'en'
        ? 'This session is already open in another window. Close it there before switching.'
        : chinese('该会话已在另一个窗口中打开，请先关闭后再切换。', '該工作階段已在另一個視窗中開啟，請先關閉後再切換。');
    }
    if (/(?:401|unauthorized|invalid.*api.?key|api.?key.*(?:missing|required|invalid)|not configured)/i.test(text)) {
      const hint = language === 'en'
        ? 'Press \u2318, to configure your API key in Settings.'
        : chinese('按 \u2318, 打开设置配置 API Key。', '按 \u2318, 開啟設定配置 API Key。');
      return text + ' · ' + hint;
    }
    return text;
  }

  function exportConversationMarkdown() {
    const active = state.status && state.status.session || {};
    const title = active.title || copy.untitledTask || 'CoBun Session';
    const rows = ['# ' + title, '', '- Session: ' + (active.activeId || 'local'), '- Exported: ' + new Date().toISOString(), ''];
    for (const msgEl of elements.messages.querySelectorAll('.message')) {
      if (msgEl.classList.contains('is-control')) continue;
      const role = msgEl.classList.contains('user') ? 'User' : 'CoBun';
      const text = (msgEl.querySelector('.message-content')?.textContent || '').trim();
      if (!text) continue;
      rows.push('## ' + role, '', text, '');
    }
    const blob = new Blob([rows.join('\n').trimEnd() + '\n'], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = (title.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'cobun-session') + '.md';
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(language !== 'en' ? chinese('已导出 Markdown 对话记录', '已匯出 Markdown 對話記錄') : 'Exported Markdown transcript', 'success');
  }

${WEB_UI_CLIENT_SUBMISSION_SCRIPT}

  async function stopTurn() {
    if (!state.busy || !state.ready || !state.activeTurnId || state.stopping || state.observingRemoteTurn) return;
    const turnId = state.activeTurnId;
    const sessionId = state.status?.session?.activeId;
    const stillActive = () => state.activeTurnId === turnId && state.status?.session?.activeId === sessionId;
    state.stopping = true;
    setBusy(true, copy.stopping);
    try {
      const receipt = await api('cancelTurn', { json: { turnId, sessionId } });
      if (stillActive() && receipt.turnId === turnId && ['completed', 'aborted', 'failed', 'interrupted'].includes(receipt.status)) {
        await finishTurn(receipt);
      }
    } catch (error) {
      if (!stillActive()) return;
      state.stopping = false;
      setBusy(true, copy.working);
      showToast(error.message || String(error), 'error');
    }
  }

  function handleCoBunEvent(event) {
    const payload = event.payload || {};
    const activeSessionId = state.status && state.status.session && state.status.session.activeId;
    if (!shouldHandleCoBunEvent(event, { sessionId: activeSessionId, turnId: state.activeTurnId })) return;

    if (event.type === 'ui_turn_started' && payload.source === 'terminal') {
      if (state.busy) return;
      const turnId = payload.turnId || 'terminal-' + Date.now();
      state.activeTurnId = turnId;
      state.externalTurn = true;
      state.controlTurnId = null;
      setBusy(true, copy.working);
      createStreamingTurn(payload.prompt || '', turnId);
      addActivity(copy.terminalTurn + ' · ' + copy.running, '', 'external');
    } else if (event.type === 'ui_turn_started' && payload.source === 'web') {
      completeStreamingTurnVisual();
      createStreamingTurn(payload.prompt || '', payload.turnId || 'queued-' + Date.now());
      addActivity((language === 'en' ? 'Queued follow-up' : chinese('排队后续', '佇列後續')) + ' · ' + copy.running, '', 'queued-turn');
    } else if (event.type === 'ui_turn_completed' && payload.source === 'terminal') {
      if (!state.externalTurn || payload.turnId !== state.activeTurnId) return;
      void finishTurn({
        turnId: payload.turnId,
        status: payload.status,
        message: payload.message,
      });
    } else if (event.type === 'ui_turn_completed' && payload.source === 'web') {
      completeStreamingTurnVisual();
      addActivity((language === 'en' ? 'Queued follow-up' : chinese('排队后续', '佇列後續')) + ' · ' + (payload.status === 'completed' ? copy.done : copy.error), payload.status === 'completed' ? 'success' : 'error', 'queued-turn');
    } else if (event.type === 'model_delta' && state.streaming) {
      state.pendingDelta += payload.text || '';
      scheduleStreamFlush();
    } else if (event.type === 'thinking_delta' && state.streaming) {
      state.pendingThinking += payload.text || '';
      addActivity(copy.thinking, '', 'thinking');
      setStreamingProgress(progressThinkingLabel(), 'running');
      scheduleStreamFlush();
    } else if (event.type === 'model_routing') {
      const lane = payload.lane || 'balanced';
      addActivity((payload.model || copy.models) + ' · ' + lane + ' · ' + (payload.reason || ''), '', 'routing');
    } else if (event.type === 'model_request') {
      setStreamingModel(payload.model || '');
      addActivity((payload.model || copy.models) + ' · ' + copy.running, '', 'model');
      setStreamingProgress(document.body.dataset.mode === 'chat'
        ? progressThinkingLabel() : (payload.model || copy.models) + ' · ' + copy.running, 'running');
      setBusy(true, copy.thinking);
    } else if (event.type === 'model_response') {
      addActivity((payload.model || copy.models) + ' · ' + copy.done, 'success', 'model');
      setStreamingProgress((payload.model || copy.models) + ' · ' + copy.done, 'success');
    } else if (event.type === 'tool_proposal') {
      const key = 'tool-' + (payload.toolCallId || payload.toolName || Date.now());
      addActivity((payload.toolName || copy.tool) + ' · ' + copy.running, '', key);
      upsertStreamingTool(payload, 'running');
    } else if (event.type === 'file_diff') {
      appendStreamingDiff(payload);
      if (payload.filePath) addActivity(payload.filePath + ' · diff', 'info', 'diff-' + payload.filePath);
      void reconcileStatus();
    } else if (event.type === 'skill_activated') {
      addActivity(skillActivationMessage(payload), payload.truncated ? 'warning' : 'info', 'skill-' + (payload.name || ''));
    } else if (event.type === 'web_approval_requested') {
      addActivity(copy.approvalRequired, 'warning', 'approval');
      setBusy(true, copy.approvalRequired);
      if (state.pendingApproval?.id !== payload.approvalId) renderPendingApproval(null);
      if (state.ready) void loadStatus().catch(error => showToast(error.message, 'error'));
    } else if (event.type === 'web_approval_resolved') {
      addActivity(payload.kind === 'change' ? copy.reviewClosed : payload.approved ? copy.approvalApproved : copy.approvalDenied, payload.approved ? 'success' : 'warning', 'approval');
      if (state.pendingApproval?.id === payload.approvalId) renderPendingApproval(null);
      if (state.ready) void loadStatus().catch(error => showToast(error.message, 'error'));
    } else if (event.type === 'tool_result') {
      const key = 'tool-' + (payload.toolCallId || payload.toolName || '');
      addActivity((payload.toolName || copy.tool) + ' · ' + (payload.error ? copy.error : copy.done), payload.error ? 'error' : 'success', key);
      upsertStreamingTool(payload, payload.error ? 'error' : 'success');
    } else if (event.type === 'background_task_started') {
      void reconcileStatus();
      addActivity(payload.taskId + ' · ' + copy.running, '', 'background-' + payload.taskId);
      setStreamingProgress(payload.taskId + ' · ' + copy.running, 'running');
    } else if (event.type === 'background_task_completed') {
      const failed = !['completed'].includes(payload.status);
      addActivity(payload.taskId + ' · ' + payload.status + (payload.exitCode === null ? '' : ' · exit ' + payload.exitCode), failed ? (payload.status === 'killed' ? 'warning' : 'error') : 'success', 'background-' + payload.taskId);
      setStreamingProgress(payload.taskId + ' · ' + payload.status, failed ? 'warning' : 'success');
      void reconcileStatus();
    } else if (event.type === 'verification_started') {
      addActivity(copy.verification + ' · ' + copy.running, '', 'verification');
      setStreamingProgress(copy.verification + ' · ' + copy.running, 'running');
      const vDot = document.getElementById('verificationTabDot'); if (vDot) vDot.className = 'workbench-tab-dot is-running';
    } else if (event.type === 'verification_ended') {
      addActivity(copy.verification + ' · ' + (payload.success ? copy.done : copy.error), payload.success ? 'success' : 'error', 'verification');
      setStreamingProgress(copy.verification + ' · ' + (payload.success ? copy.done : copy.error), payload.success ? 'success' : 'error');
      void reconcileStatus();
    } else if (['agent_start', 'agent_spawn', 'agent_status', 'agent_completed'].includes(event.type)) {
      const agentId = payload.childId || payload.taskId || payload.role || 'agent';
      const role = payload.role || payload.task || agentId;
      const paused = event.type === 'agent_completed' && payload.status === 'aborted';
      const status = paused ? 'paused' : (payload.status || (event.type === 'agent_completed' ? (payload.success ? copy.done : copy.error) : copy.running));
      const kind = event.type === 'agent_completed' ? (paused ? 'warning' : (payload.success ? 'success' : 'error')) : '';
      addActivity(role + ' · ' + status, kind, 'agent-' + agentId);
      void reconcileStatus();
    } else if (['agent_input_queued', 'agent_input_consumed', 'agent_input_removed', 'agent_input_updated', 'agent_input_moved', 'agent_input_queue_cleared'].includes(event.type)) {
      void loadStatus();
    } else if (event.type === 'cache_update' || event.type === 'cost_update') {
      loadStatus().catch(() => {});
    } else if (event.type === 'warning') {
      addActivity(payload.message || 'Warning', 'warning');
      setStreamingProgress(payload.message || 'Warning', 'warning');
    } else if (event.type === 'error') {
      addActivity(payload.message || copy.error, 'error');
      setStreamingProgress(payload.message || copy.error, 'error');
      showToast(formatActionableError(payload.message || copy.failed), 'error');
    } else if (event.type === 'info' && payload.message) {
      addActivity(payload.message, '');
    }
  }

  async function finishTurn(event, refreshStatus = true) {
    if (event.turnId && state.activeTurnId && event.turnId !== state.activeTurnId) return;
    const receiptKey = JSON.stringify([state.status?.workspace, event.sessionId || state.status?.session?.activeId, event.turnId]);
    if (event.turnId && !state.activeTurnId && state.lastFinishedReceipt === receiptKey) return;
    state.lastFinishedReceipt = receiptKey;
    state.observingRemoteTurn = false;
    cancelScheduledStreamFlush();
    flushStream();
    const status = event.status || (event.ok === false ? 'failed' : 'completed');
    const failed = status === 'failed' || status === 'interrupted';
    const aborted = status === 'aborted';
    const activeModel = state.status && state.status.activeModel || copy.models;
    const resultKind = aborted ? 'warning' : failed ? 'error' : 'success';
    const resultLabel = aborted ? copy.stopped : failed ? copy.error : copy.done;
    const completedControlCommand =
      state.controlTurnId && state.controlTurnId === state.activeTurnId;
    const completedControlPrompt = state.controlPrompt || 'Command';
    if (completedControlCommand) {
      upsertControlTurn(
        state.controlTurnId,
        completedControlPrompt,
        aborted ? 'aborted' : failed ? 'failed' : 'completed',
        false,
      );
      addActivity(completedControlPrompt + ' · ' + resultLabel, resultKind, 'control');
    } else if (state.externalTurn) {
      addActivity(copy.terminalTurn + ' · ' + resultLabel, resultKind, 'external');
    } else {
      addActivity(activeModel + ' · ' + resultLabel, resultKind, 'model');
    }
    addActivity(
      aborted ? copy.stopped : failed ? copy.failed : copy.completed,
      aborted ? 'warning' : failed ? 'error' : 'success',
    );
    setBusy(false, '');
    state.activeTurnId = null;
    state.controlTurnId = null;
    state.controlPrompt = '';
    state.externalTurn = false;
    state.currentThinkingRow = null;
    // Activity keys only coalesce updates within one turn. Keeping them
    // across turns rewrites old model/verification rows with new timestamps
    // and makes the audit trail claim an earlier turn used the new model.
    state.toolRows.clear();
    await Promise.all([renderMessages(), refreshStatus && loadStatus()]).catch((error) => {
      showToast(error.message || String(error), 'error');
    });
    if (event.message && failed && !Array.from(state.messageCache.values()).some(
      message => event.turnId && message.turnId === event.turnId && message.failureMessage
    )) showToast(formatActionableError(event.message), 'error');
    elements.prompt.focus();
  }

  const connectEvents = (${WEB_UI_CLIENT_CONNECTION_SCRIPT})({
    state, copy, parseWebUiStreamEvent, loadStatus, renderMessages, recoverAuthenticatedSession,
    updateSendButtonState,
    setConnection(kind, label) {
      setConnection(kind, label);
      if (kind === 'connected' && openTaskOnConnect) {
        openTaskOnConnect = false;
        selectDesktopMode('task');
      }
    },
    gapMessage: () => language === 'en' ? 'Some events expired; syncing the latest state…' : chinese('部分事件已过期，正在同步最新状态…','部分事件已過期，正在同步最新狀態…'),
    eventUrl() {
      const params = new URLSearchParams();
      if (state.useBearerTransport && webSessionToken) params.set('access_token', webSessionToken);
      if (state.eventCursor) params.set('cursor', state.eventCursor);
      return workspaceRoutes.events.path + (params.size ? '?' + params : '');
    },
    restoreSnapshot(snapshot, data) {
      const turn = snapshot.activeTurn;
      if (!turn || turn.id !== data.turn?.id || turn.sessionId !== data.session?.activeId) return;
      state.activeTurnId = turn.id;
      state.externalTurn = turn.terminal === true;
      if (turn.id === state.controlTurnId) return;
      state.streaming?.root.remove();
      createStreamingTurn('', turn.id);
      const previous = state.streaming.root.previousElementSibling;
      const saved = previous && state.messageCache.get(previous.dataset.messageId);
      const cards = new Map(Array.from(previous?.querySelectorAll('.tool-card') || [], card => [card.dataset.toolId, card]));
      const sameTurn = saved?.role === 'assistant' && (saved.turnId === turn.id ||
        (!saved.turnId && turn.tools?.some(tool => tool.toolCallId && cards.has(tool.toolCallId))));
      if (sameTurn) {
        state.streaming.savedMessageId = saved.id;
        const blocks = saved.blocks || [];
        for (const [type, key] of [['text', 'savedText'], ['thinking', 'savedThinking']]) {
          state.streaming[key] = blocks.filter(block => block.type === type).map(block => block.text).join('');
        }
        for (const [id, card] of cards) state.streamingTools.set(id, card);
      }
      state.pendingDelta = turn.text || '';
      state.pendingThinking = turn.thinking || '';
      flushStream();
      for (const tool of turn.tools || []) {
        const card = state.streamingTools.get(tool.toolCallId);
        if (tool.status === 'running' && card?.matches('.is-success,.is-error')) continue;
        upsertStreamingTool(tool, tool.status);
      }
    },
    handleEvent(event, syncConnection) {
      confirmSubmissionFromEvent(event);
      if (requiresSessionRefresh(event, state.status?.session?.activeId)) {
        if (event.kind === 'sessions_changed' && event.mcpChanged && !state.sessionChanging) void loadSlashCommands();
        if (!state.sessionChanging) void loadStatus().catch(error => showToast(error.message, 'error'));
      } else if (event.kind === 'system' || event.kind === 'heartbeat') {
        if (!state.ready || state.observingRemoteTurn) syncConnection();
      } else if (event.kind === 'turn_cancel_state') {
        if (event.turnId === state.activeTurnId) {
          state.stopping = event.cancelRequested;
          setBusy(true, state.stopping ? copy.stopping : copy.working);
        }
      } else if (event.kind === 'turn_started') {
        state.activeTurnId = event.turnId;
        setBusy(true, copy.working);
        if (state.controlTurnId !== event.turnId) {
          ensureStreamingTurn(event.turnId);
          addActivity(copy.working, '');
        }
      } else if (event.kind === 'turn_done') {
        finishTurn(event);
      } else if (event.kind === 'cobun_event') {
        handleCoBunEvent(event);
      } else if (event.kind === 'desktop_browser_request') {
        window.dispatchEvent(new CustomEvent('cobun:desktop-browser-request', { detail: event }));
      }
    },
  });

`;
