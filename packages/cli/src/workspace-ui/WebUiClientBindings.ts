import { sanitizeLocalWebUiUrl } from "../workspace-protocol/ProjectHandoff.js";
import { renderUiIcon } from "./WebUiIcon.js";

/** DOM event bindings, accessibility shortcuts, and client bootstrap. */
export const WEB_UI_CLIENT_BINDINGS_SCRIPT = String
  .raw`  elements.composer.addEventListener('submit', (event) => {
    event.preventDefault();
    if (state.busy) stopTurn();
    else submitComposer();
  });
  function focusPendingApproval() {
    if (!state.pendingApproval) return;
    showConversation();
    elements.approvalPanel.focus({ preventScroll: true });
    elements.approvalPanel.scrollIntoView({ block: 'nearest' });
  }
  elements.jumpApproval.addEventListener('click', focusPendingApproval);
  elements.approvalDiffButton.addEventListener('click', () => {
    setWorkbench('changes', false);
    byId('approvalDiffTitle').focus({ preventScroll: true });
    byId('approvalDiffTitle').scrollIntoView({ block: 'nearest' });
  });
  byId('returnToApproval').addEventListener('click', () => {
    setWorkbench(null, false);
    focusPendingApproval();
  });
  byId('browserPreviewButton').addEventListener('click', () => closeContextPicker({ skipRestore: true }));
  elements.steerButton.addEventListener('click', () => void submitComposer('steer'));
  elements.denyApprovalButton.addEventListener('click', () => void respondToApproval(false));
  elements.approveApprovalButton.addEventListener('click', () => void respondToApproval(true));
  elements.buildPlanButton.addEventListener('click', () => void startTaskAction(elements.buildPlanButton));
  elements.parallelImproveButton.addEventListener('click', () => void startTaskAction(elements.parallelImproveButton));

  elements.prompt.addEventListener('input', (event) => {
    autoSizePrompt();
    drafts.save(elements.prompt.value);
    updateSendButtonState();
    if (event.isComposing) return;
    slashCommandSelection = 0;
    renderSlashCommands();
  });

  elements.prompt.addEventListener('focus', renderSlashCommands);
  elements.prompt.addEventListener('blur', () => {
    window.setTimeout(() => {
      if (!elements.slashCommandMenu.contains(document.activeElement)) closeSlashCommands();
    }, 0);
  });

  onShortcutKeydown(elements.prompt, (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (!state.busy) elements.composer.requestSubmit();
      else if (document.body.dataset.mode !== 'chat') void submitComposer(event.ctrlKey || event.metaKey ? 'steer' : 'follow_up');
    }
  });
  elements.attachmentButton.addEventListener('click', () => elements.attachmentInput.click());
  elements.attachmentInput.addEventListener('change', () => void addAttachmentFiles(elements.attachmentInput.files));
  elements.attachmentList.addEventListener('click', (event) => {
    const button = event.target.closest('[data-attachment-remove]');
    if (button) void removeAttachment(button.dataset.attachmentRemove);
  });
  elements.prompt.addEventListener('paste', (event) => {
    const files = Array.from(event.clipboardData && event.clipboardData.files || [])
      .filter((file) => file.type.startsWith('image/'));
    if (files.length) {
      event.preventDefault();
      void addAttachmentFiles(files);
      return;
    }
    foldPastedText(event);
  });
  elements.composer.addEventListener('dragover', (event) => {
    if (!Array.from(event.dataTransfer && event.dataTransfer.items || []).some((item) => item.kind === 'file' && (!item.type || item.type.startsWith('image/')))) return;
    event.preventDefault();
    elements.composer.classList.add('is-dragging');
  });
  elements.composer.addEventListener('dragleave', (event) => {
    if (!(event.relatedTarget instanceof Node && elements.composer.contains(event.relatedTarget))) elements.composer.classList.remove('is-dragging');
  });
  elements.composer.addEventListener('drop', (event) => {
    elements.composer.classList.remove('is-dragging');
    const files = Array.from(event.dataTransfer && event.dataTransfer.files || [])
      .filter((file) => file.type.startsWith('image/') || /\.(png|jpe?g|gif|webp)$/i.test(file.name));
    if (!files.length) return;
    event.preventDefault();
    void addAttachmentFiles(files);
  });
  elements.queueButton.addEventListener('click', () => void submitComposer('follow_up'));
  elements.clearQueueButton.addEventListener('click', () => void clearPromptQueue());
  elements.promptQueueList.addEventListener('click', (event) => {
    const button = event.target.closest('[data-queue-action]');
    if (!button) return;
    const inputId = button.dataset.queueId;
    const action = button.dataset.queueAction;
    if (action === 'edit') {
      state.queueEditingId = inputId;
      state.queueEditDraft = String((state.promptQueue.find((item) => item.id === inputId) || {}).text || '');
      renderPromptQueue();
      const editor = elements.promptQueueList.querySelector('[data-queue-editor]');
      if (editor) {
        editor.focus();
        editor.setSelectionRange(editor.value.length, editor.value.length);
      }
      return;
    }
    if (action === 'cancel-edit') {
      state.queueEditingId = null;
      state.queueEditDraft = '';
      renderPromptQueue();
      return;
    }
    button.disabled = true;
    if (action === 'save') {
      const row = button.closest('.prompt-queue-row');
      const editor = row && row.querySelector('[data-queue-editor]');
      const prompt = String(editor && editor.value || '').trim();
      if (!prompt) {
        button.disabled = false;
        if (editor) editor.focus();
        return;
      }
      void updateQueuedPrompt(inputId, { prompt }).then((ok) => {
        if (!ok) button.disabled = false;
      });
    } else if (action === 'move-up' || action === 'move-down') {
      void moveQueuedPrompt(inputId, action === 'move-up' ? 'up' : 'down').then((ok) => {
        if (!ok) button.disabled = false;
      });
    } else if (action === 'steer') {
      void updateQueuedPrompt(inputId, { mode: 'steer' }).then((ok) => {
        if (!ok) button.disabled = false;
      });
    } else if (action === 'remove') {
      void removeQueuedPrompt(inputId);
    }
  });
  elements.promptQueueList.addEventListener('input', (event) => {
    const editor = event.target.closest('[data-queue-editor]');
    if (editor) state.queueEditDraft = editor.value;
  });
  onShortcutKeydown(elements.promptQueueList, (event) => {
    const editor = event.target.closest('[data-queue-editor]');
    if (!editor) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      state.queueEditingId = null;
      state.queueEditDraft = '';
      renderPromptQueue();
    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      const row = editor.closest('.prompt-queue-row');
      const save = row && row.querySelector('[data-queue-action="save"]');
      if (save) save.click();
    }
  });

  elements.messageScroll.addEventListener('scroll', () => {
    state.stickToBottom = nearBottom();
    updateMessageNavigation();
    if (
      elements.messageScroll.scrollTop < 48 &&
      state.earliestMessagePosition > 0 &&
      !state.loadingEarlierMessages
    ) {
      void loadEarlierMessages().catch((error) => {
        showToast(error.message || String(error), 'error');
      });
    }
  }, { passive: true });

  [elements.projectList, elements.projectChatBody, elements.inspectorContent, elements.runContent, elements.changesPanel].forEach((element) => {
    element.addEventListener('scroll', () => syncScrollAffordance(element), { passive: true });
  });
  window.addEventListener('resize', syncAllScrollAffordances, { passive: true });

  elements.jumpEarlier.addEventListener('click', async () => {
    state.stickToBottom = false;
    try {
      const loaded = await loadEarlierMessages({ revealStart: true });
      if (!loaded) {
        elements.messageScroll.scrollTop = 0;
        updateMessageNavigation();
      }
    } catch (error) {
      showToast(error.message || String(error), 'error');
    }
  });

  elements.jumpBottom.addEventListener('click', () => {
    state.stickToBottom = true;
    scrollToBottom(true);
  });

  elements.menuButton.addEventListener('click', () => {
    toggleNavigation();
  });
  elements.sidebarCollapseButton.addEventListener('click', () => mobileSidebarQuery.matches ? closeSidebar() : setDesktopSidebarCollapsed(true));
  elements.sidebarBackdrop.addEventListener('click', closeSidebar);
  document.querySelectorAll('[data-close-sidebar]').forEach((button) => button.addEventListener('click', closeSidebar));
  if (typeof mobileSidebarQuery.addEventListener === 'function') {
    mobileSidebarQuery.addEventListener('change', syncSidebarInteractivity);
  } else {
    mobileSidebarQuery.addListener(syncSidebarInteractivity);
  }
  const syncSystemTheme = () => {
    if (readLocalStorage('cobun.webui.theme', 'system') === 'system') applyTheme('system');
  };
  if (typeof systemThemeQuery.addEventListener === 'function') {
    systemThemeQuery.addEventListener('change', syncSystemTheme);
  } else {
    systemThemeQuery.addListener(syncSystemTheme);
  }
  syncSidebarInteractivity();

  elements.inspectorButton.addEventListener('click', () => {
    setInspector(!elements.inspector.classList.contains('is-open'), 'settings');
  });
  elements.tasksButton.addEventListener('click', toggleTaskDetails);
  elements.changesButton.addEventListener('click', () => {
    setWorkbench('changes', false);
    const first = elements.changesList.querySelector('summary');
    if (first) { first.parentElement.open = true; first.focus(); }
    else elements.changeFilter.focus();
  });
  byId('verificationResultButton').addEventListener('click', () => {
    setWorkbench('verification', false);
    const result = elements.verificationList.querySelector('.is-error') || elements.verificationList.firstElementChild;
    if (result) { result.tabIndex = -1; result.focus(); }
  });
  const runtimeStatus = byId('runtimeStatus');
  byId('openRuntimeActivity').addEventListener('click', () => {
    runtimeStatus.open = false;
    setInspector(true, 'activity');
  });
  document.addEventListener('pointerdown', event => {
    if (!runtimeStatus.contains(event.target)) runtimeStatus.open = false;
  });
  runtimeStatus.addEventListener('keydown', event => {
    if (event.key === 'Escape' && runtimeStatus.open) {
      event.stopPropagation();
      runtimeStatus.open = false;
      elements.contextMeter.focus();
    }
  });
  elements.inspectorClose.addEventListener('click', () => setInspector(false));
  elements.inspectorBackdrop.addEventListener('click', () => setInspector(false));
  elements.inspector.addEventListener('keydown', trapInspectorFocus);
  elements.sidebar.addEventListener('keydown', trapSidebarFocus);
  elements.commandPalette.addEventListener('keydown', trapCommandPaletteFocus);
  elements.connectionState.addEventListener('click', () => {
    if (!state.ready) void initialize();
  });
  byId('retryConnection').addEventListener('click', () => void initialize());
  elements.tasksTab.addEventListener('click', () => selectInspectorTab('tasks'));
  elements.activityTab.addEventListener('click', () => selectInspectorTab('activity'));
  elements.tasksTab.addEventListener('keydown', handleInspectorTabKeydown);
  elements.activityTab.addEventListener('keydown', handleInspectorTabKeydown);
  elements.clearActivity.addEventListener('click', clearActivity);
  elements.memoryReview.addEventListener('click', (event) => {
    const button = event.target.closest('[data-memory-remove]');
    if (!button || state.busy) return;
    void submitTurn('/memory remove ' + button.dataset.memoryRemove);
  });
  elements.reviewPresets.addEventListener('click', (event) => {
    const button = event.target.closest('[data-review-preset]');
    if (!button) return;
    const command = '/review ' + button.dataset.reviewPreset;
    setInspector(false);
    if (state.busy) {
      void queuePrompt(command, 'follow_up');
      return;
    }
    void submitTurn(command);
  });
  elements.agentRunList.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-agent-action]');
    if (!button || button.disabled) return;
    const action = button.dataset.agentAction;
    const agentId = button.dataset.agentId;
    const runId = button.dataset.runId;
    if (action === 'open-steer') {
      state.agentSteeringId = agentId;
      state.agentSteeringDraft = '';
      renderAgentRuns((state.status && state.status.agentRuns) || []);
      const editor = elements.agentRunList.querySelector('[data-agent-steer-editor="' + agentId + '"]');
      if (editor) editor.focus();
      return;
    }
    if (action === 'cancel-steer') {
      state.agentSteeringId = null;
      state.agentSteeringDraft = '';
      renderAgentRuns((state.status && state.status.agentRuns) || []);
      return;
    }
    const prompt = action === 'submit-steer' ? state.agentSteeringDraft.trim() : '';
    if (action === 'submit-steer' && !prompt) {
      const editor = elements.agentRunList.querySelector('[data-agent-steer-editor="' + agentId + '"]');
      if (editor) editor.focus();
      return;
    }
    button.disabled = true;
    try {
      await api('controlAgent', {
        json: action === 'submit-steer'
          ? { action: 'steer', agentId, prompt }
          : action === 'resume'
            ? { action: 'resume', runId, agentId }
            : { action: 'abort', agentId },
      });
      if (action === 'submit-steer') {
        state.agentSteeringId = null;
        state.agentSteeringDraft = '';
        showToast(copy.agentSteered, 'success');
      } else if (action === 'resume') {
        showToast(copy.agentResumed, 'success');
      } else {
        showToast(copy.agentAborted, 'success');
      }
      await loadStatus();
      const nextAction = action === 'abort'
        ? 'resume'
        : action === 'resume' || action === 'submit-steer'
          ? 'open-steer'
          : '';
      const nextControl = nextAction
        ? elements.agentRunList.querySelector('[data-agent-action="' + nextAction + '"][data-agent-id="' + agentId + '"]')
        : null;
      if (nextControl) nextControl.focus();
    } catch (error) {
      button.disabled = false;
      showToast(error.message || String(error), 'error');
    }
  });
  elements.agentRunList.addEventListener('input', (event) => {
    const editor = event.target.closest('[data-agent-steer-editor]');
    if (editor) state.agentSteeringDraft = editor.value;
  });
  onShortcutKeydown(elements.agentRunList, (event) => {
    const editor = event.target.closest('[data-agent-steer-editor]');
    if (!editor) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      state.agentSteeringId = null;
      state.agentSteeringDraft = '';
      renderAgentRuns((state.status && state.status.agentRuns) || []);
      return;
    }
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      const button = editor.closest('.agent-card').querySelector('[data-agent-action="submit-steer"]');
      if (button) button.click();
    }
  });
  elements.changesList.addEventListener('click', (event) => {
    const button = event.target.closest('[data-rollback-file]');
    if (!button) return;
    void applyReviewAction({ action: 'rollback-file', path: button.dataset.rollbackFile }, button);
  });
  elements.checkpointList.addEventListener('click', (event) => {
    const button = event.target.closest('[data-rewind-checkpoint]');
    if (!button) return;
    void applyReviewAction({ action: 'rewind', checkpointId: button.dataset.rewindCheckpoint }, button);
  });
  elements.exportTraceButton.addEventListener('click', () => void exportDiagnostics());

  document.querySelectorAll('[data-suggestion]').forEach((button) => {
    button.addEventListener('click', () => {
      const prompt = suggestionPrompts[Number(button.dataset.suggestion)] || '';
      setComposerValue(prompt);
    });
  });

  document.querySelectorAll('[data-fill]').forEach((button) => {
    button.addEventListener('click', () => {
      if (state.busy) return;
      setComposerValue(button.dataset.fill || '');
      closeSidebar();
    });
  });

  document.querySelectorAll('[data-open-context]').forEach((button) => {
    button.addEventListener('click', () => {
      openContextPicker();
      closeSidebar();
    });
  });

  elements.contextPickerClose.addEventListener('click', () => closeContextPicker());
  elements.clearContextButton.addEventListener('click', clearContextFiles);
  elements.contextSearch.addEventListener('input', queueContextPickerRefresh);
  onShortcutKeydown(elements.contextSearch, (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveContextPickerSelection(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveContextPickerSelection(-1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      setContextPickerBoundary(false);
    } else if (event.key === 'End') {
      event.preventDefault();
      setContextPickerBoundary(true);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      addContextFile(contextPickerSelection);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      closeContextPicker();
    }
  });

  document.querySelectorAll('[data-command]').forEach((button) => {
    button.addEventListener('click', () => {
      const command = button.dataset.command || '';
      if (command === '/doctor' || command === '/help') {
        setInspector(true, 'activity');
      }
      closeSidebar();
      submitTurn(command);
    });
  });

  elements.newTaskButton.addEventListener('click', () => {
    closeContextPicker({ skipRestore: true });
    void updateSession({ action: 'new' });
  });
  function setProjectPathMessage(message = '', invalid = false) {
    elements.projectPathMessage.textContent = message;
    if (invalid) elements.projectPathInput.setAttribute('aria-invalid', 'true');
    else elements.projectPathInput.removeAttribute('aria-invalid');
  }
  elements.projectPathInput.addEventListener('input', () => setProjectPathMessage());
  const closeProjectDialog = (restoreFocus = true) => {
    if (elements.projectDialog.hidden) return;
    if (state.projectLaunchPending || state.projectPickerPending) return;
    elements.projectDialog.hidden = true;
    elements.projectDialog.setAttribute('aria-hidden', 'true');
    syncApplicationModalState();
    if (restoreFocus && state.projectDialogReturnFocus) state.projectDialogReturnFocus.focus();
    state.projectDialogReturnFocus = null;
  };
  const openProjectDialog = (event) => {
    if (!state.ready || state.busy || state.sessionChanging || state.projectLaunchPending || state.projectPickerPending) return;
    setProjectPathMessage();
    state.projectDialogReturnFocus = event?.currentTarget || document.activeElement;
    elements.projectDialog.hidden = false;
    elements.projectDialog.setAttribute('aria-hidden', 'false');
    syncApplicationModalState();
    elements.projectPathInput.focus();
    elements.projectPathInput.select();
  };
  async function launchProject(path, trigger, create = false, silent = false) {
    if (!state.ready || state.busy || state.sessionChanging || state.projectLaunchPending || state.projectPickerPending) return;
    const fromDialog = !trigger;
    path = String(fromDialog ? elements.projectPathInput.value : path).trim();
    if (!path) {
      setProjectPathMessage(copy.projectPathRequired, true);
      elements.projectPathInput.focus();
      return;
    }
    if (hasAttachmentDrafts() && !window.confirm(copy.leaveProjectImages)) return;
    drafts.save(elements.prompt.value);
    const button = trigger || elements.projectDialogCreate;
    const originalLabel = elements.projectDialogCreate.textContent;
    state.projectLaunchPending = true;
    updateSendButtonState();
    button.setAttribute('aria-busy', 'true');
    if (fromDialog) {
      setProjectPathMessage();
      elements.projectPathInput.readOnly = true;
      elements.projectDialog.setAttribute('aria-busy', 'true');
      elements.projectDialogBackdrop.disabled = elements.projectDialogCancel.disabled = true;
      elements.projectDialogBrowse.disabled = elements.projectDialogCreate.disabled = true;
      elements.projectDialogCreate.textContent = copy.projectCreating;
    } else {
      button.classList.add('is-switching');
    }
    try {
      const result = await api('changeProject', {
        json: { action: fromDialog || create ? 'create' : 'open', path, ...(trigger?.dataset?.projectSessionId ? { sessionId: trigger.dataset.projectSessionId } : {}), ...(desktopPolish?.snapshotLayout ? { layout: desktopPolish.snapshotLayout() } : {}) },
      });
      const url = (${sanitizeLocalWebUiUrl.toString()})(result.url);
      if (!url) throw new Error(copy.projectSwitchFailed);
      window.location.replace(url);
    } catch (error) {
      document.body.classList.remove('is-mode-switching');
      const currentMode = document.body.dataset.mode === 'chat' ? 'chat' : 'task';
      chatMode.setAttribute('aria-pressed', String(currentMode === 'chat'));
      taskMode.setAttribute('aria-pressed', String(currentMode === 'task'));
      state.projectLaunchPending = false;
      elements.projectPathInput.readOnly = false;
      elements.projectDialog.removeAttribute('aria-busy');
      elements.projectDialogBackdrop.disabled = elements.projectDialogCancel.disabled = false;
      elements.projectDialogBrowse.disabled = elements.projectDialogCreate.disabled = false;
      elements.projectDialogCreate.textContent = originalLabel;
      button.classList.remove('is-switching');
      button.removeAttribute('aria-busy');
      updateSendButtonState();
      if (fromDialog) {
        setProjectPathMessage(projectErrorMessage(error), ['absolute_path_required', 'filesystem_root', 'project_missing', 'project_not_directory', 'parent_missing', 'parent_not_directory'].includes(error?.projectErrorCode));
        elements.projectPathInput.focus();
      } else {
        showToast(projectErrorMessage(error), 'error');
        button.focus();
      }
    }
  }
  const pickProjectFolder = async () => {
    if (state.busy || state.projectPickerPending) return;
    state.projectPickerPending = true;
    setProjectPathMessage();
    elements.projectDialogBrowse.disabled = true;
    elements.projectDialogBrowse.setAttribute('aria-busy', 'true');
    elements.projectDialogCreate.disabled = true;
    elements.newProjectButton.disabled = true;
    try {
      const result = await api('changeProject', {
        json: { action: 'pick' },
      });
      if (result.cancelled || !result.path) return;
      elements.projectPathInput.value = result.path;
      elements.projectPathInput.focus();
      elements.projectPathInput.select();
    } catch (error) {
      setProjectPathMessage(projectErrorMessage(error));
    } finally {
      state.projectPickerPending = false;
      elements.projectDialogBrowse.disabled = false;
      elements.projectDialogBrowse.removeAttribute('aria-busy');
      elements.projectDialogCreate.disabled = false;
      if (document.activeElement !== elements.projectPathInput) elements.projectDialogBrowse.focus();
      updateSendButtonState();
    }
  };
  const chatMode = byId('chatMode');
  const taskMode = byId('taskMode');
  let modeEnterTimer = 0;
  function finishModeEnter() {
    document.body.classList.remove('is-mode-switching');
    document.body.classList.remove('is-mode-entering');
    void document.body.offsetWidth;
    document.body.classList.add('is-mode-entering');
    if (modeEnterTimer) window.clearTimeout(modeEnterTimer);
    modeEnterTimer = window.setTimeout(() => {
      document.body.classList.remove('is-mode-entering');
      modeEnterTimer = 0;
    }, 180);
  }
  function showWorkspaceMode(mode, landing, moveFocus = true) {
    const home = decodeURIComponent(document.body.dataset.chatPath || '');
    const noProject = mode === 'task'
      && !landing
      && Boolean(state.status)
      && !state.status.canSwitchWorkspaceMode
      && state.status.workspace === home;
    document.body.dataset.mode = mode;
    byId('taskLanding').hidden = !landing;
    document.body.classList.toggle('choosing-project', landing);
    document.body.classList.toggle('task-no-project', noProject);
    chatMode.setAttribute('aria-pressed', String(mode === 'chat'));
    taskMode.setAttribute('aria-pressed', String(mode === 'task'));
    const heading = byId('emptyStateHeading');
    if (heading) {
      heading.classList.remove('from-specimen', 'swapping', 'leaving');
      heading.removeAttribute('aria-label');
      const nextTitle = mode === 'chat' ? heading.dataset.chatTitle : heading.dataset.taskTitle;
      if (nextTitle) heading.textContent = nextTitle;
    }
    const nextPlaceholder = mode === 'chat'
      ? elements.prompt.dataset.chatPlaceholder
      : noProject
      ? (elements.prompt.dataset.taskNoProjectPlaceholder || elements.prompt.dataset.taskPlaceholder)
      : elements.prompt.dataset.taskPlaceholder;
    if (nextPlaceholder) elements.prompt.placeholder = nextPlaceholder;
    setWorkbench(null, false);
    window.dispatchEvent(new Event('cobun:workspace-mode-changed'));
    if (!moveFocus) {
      if (landing && elements.prompt === document.activeElement) byId('openTaskFolder').focus();
      return;
    }
    if (mobileSidebarQuery.matches) closeSidebar();
    if (landing) byId('openTaskFolder').focus();
    else elements.prompt.focus();
  }
  async function switchWorkspaceModeInPlace(mode) {
    if (!state.ready || state.busy || state.sessionChanging || state.projectLaunchPending) return;
    const previousMode = document.body.dataset.mode === 'chat' ? 'chat' : 'task';
    if (previousMode === mode) return;
    const previousLanding = document.body.classList.contains('choosing-project');
    drafts.save(elements.prompt.value);
    state.sessionChanging = true;
    updateSendButtonState();
    chatMode.setAttribute('aria-pressed', String(mode === 'chat'));
    taskMode.setAttribute('aria-pressed', String(mode === 'task'));
    document.body.classList.add('is-mode-switching');
    try {
      const result = await api('changeProject', { json: { action: 'mode', mode } });
      if (!result || !result.ok) {
        throw new Error(result && result.message || copy.projectSwitchFailed);
      }
      showWorkspaceMode(mode, false);
      await Promise.all([loadStatus(), loadSlashCommands()]);
      finishModeEnter();
    } catch (error) {
      document.body.classList.remove('is-mode-switching');
      showWorkspaceMode(previousMode, previousLanding, false);
      showToast(projectErrorMessage(error), 'error');
    } finally {
      state.sessionChanging = false;
      updateSendButtonState();
    }
  }
  function selectDesktopMode(mode) {
    if (!state.ready || state.busy || state.sessionChanging || state.projectLaunchPending) return;
    if (document.body.dataset.mode === mode) return;
    if (state.status && state.status.canSwitchWorkspaceMode) {
      void switchWorkspaceModeInPlace(mode);
      return;
    }
    const home = decodeURIComponent(document.body.dataset.chatPath);
    if (mode === 'chat' && state.status.workspace !== home) {
      try { window.sessionStorage.removeItem('cobun.webui.pendingMode'); } catch {}
      chatMode.setAttribute('aria-pressed', 'true');
      taskMode.setAttribute('aria-pressed', 'false');
      document.body.classList.add('is-mode-switching');
      void launchProject(home, chatMode, true, true);
      return;
    }
    if (mode === 'task' && state.status.workspace === home) {
      const firstProject = elements.projectList.querySelector('[data-project-path]');
      if (firstProject && firstProject.dataset.projectPath) {
        chatMode.setAttribute('aria-pressed', 'false');
        taskMode.setAttribute('aria-pressed', 'true');
        document.body.classList.add('is-mode-switching');
        void launchProject(firstProject.dataset.projectPath, taskMode, false, true);
        return;
      }
      showWorkspaceMode(mode, false);
      finishModeEnter();
      return;
    }
    showWorkspaceMode(mode, false);
    finishModeEnter();
  }
  byId('composerCommands').addEventListener('click', () => elements.commandsButton.click());
  chatMode.addEventListener('click', () => selectDesktopMode('chat'));
  taskMode.addEventListener('click', () => selectDesktopMode('task'));
  byId('openTaskFolder').addEventListener('click', openProjectDialog);
  elements.newProjectButton.addEventListener('click', openProjectDialog);
  elements.projectDialogBackdrop.addEventListener('click', () => closeProjectDialog());
  elements.projectDialogCancel.addEventListener('click', () => closeProjectDialog());
  elements.projectDialogBrowse.addEventListener('click', () => void pickProjectFolder());
  elements.projectDialogCreate.addEventListener('click', () => void launchProject());
  elements.projectList.addEventListener('click', (event) => {
    const archive = event.target.closest('[data-project-action="archive"]');
    const pin = event.target.closest('[data-project-action="pin"]');
    if (!state.ready || state.busy || state.projectLaunchPending || state.sessionChanging) return;
    if (archive) { projectArchive.request(archive.dataset.projectId); return; }
    if (pin) { pinnedSidebar.mutate('pin', pin.dataset.projectId); return; }
    const button = event.target.closest('[data-project-path]');
    if (button) void launchProject(button.dataset.projectPath, button);
  });
  onShortcutKeydown(elements.projectPathInput, (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void launchProject();
    }
  });
  elements.projectDialog.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab') return;
    const focusable = [elements.projectPathInput, elements.projectDialogBrowse, elements.projectDialogCancel, elements.projectDialogCreate]
      .filter((control) => !control.disabled);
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
  });
  const closeSessionDeleteDialog = (restoreFocus = true) => {
    if (elements.sessionDeleteDialog.hidden) return;
    elements.sessionDeleteDialog.hidden = true;
    elements.sessionDeleteDialog.setAttribute('aria-hidden', 'true');
    syncApplicationModalState();
    state.pendingSessionDeleteId = null;
    if (restoreFocus && state.sessionDeleteReturnFocus) state.sessionDeleteReturnFocus.focus();
    state.sessionDeleteReturnFocus = null;
  };
  const openSessionDeleteDialog = (button, sessionId) => {
    const row = button.closest('.session-row');
    const title = row && row.querySelector('.recent-session-title');
    state.pendingSessionDeleteId = sessionId;
    state.sessionDeleteReturnFocus = button;
    elements.sessionDeleteName.textContent = title && title.textContent || copy.untitledTask;
    elements.sessionDeleteDialog.hidden = false;
    elements.sessionDeleteDialog.setAttribute('aria-hidden', 'false');
    syncApplicationModalState();
    elements.sessionDeleteConfirm.focus();
  };
  const sessionPopoverMenu = document.createElement('div');
  sessionPopoverMenu.id = 'sessionPopoverMenu';
  sessionPopoverMenu.className = 'session-popover-menu';
  sessionPopoverMenu.setAttribute('role', 'menu');
  sessionPopoverMenu.hidden = true;
  document.body.append(sessionPopoverMenu);
  let activeSessionMenuTrigger = null;
  let sessionPopoverCloseTimer = 0;
  function cancelSessionPopoverClose() {
    if (sessionPopoverCloseTimer) {
      window.clearTimeout(sessionPopoverCloseTimer);
      sessionPopoverCloseTimer = 0;
    }
  }
  function scheduleSessionPopoverClose() {
    cancelSessionPopoverClose();
    if (sessionPopoverMenu.hidden) return;
    sessionPopoverCloseTimer = window.setTimeout(() => {
      sessionPopoverCloseTimer = 0;
      if (!sessionPopoverMenu.hidden) {
        closeSessionPopover({ restoreFocus: false });
      }
    }, 260);
  }
  function closeSessionPopover({ restoreFocus = false } = {}) {
    cancelSessionPopoverClose();
    const trigger = activeSessionMenuTrigger;
    activeSessionMenuTrigger = null;
    if (trigger) {
      trigger.setAttribute('aria-expanded', 'false');
      const row = trigger.closest('.session-row');
      if (row) row.classList.remove('is-menu-open');
    }
    sessionPopoverMenu.hidden = true;
    sessionPopoverMenu.replaceChildren();
    if (restoreFocus && trigger && trigger.isConnected) {
      trigger.focus({ preventScroll: true });
    }
  }
  function openSessionPopover(trigger, sessionId, archived, focusFirst = false) {
    if (activeSessionMenuTrigger === trigger && !sessionPopoverMenu.hidden) {
      closeSessionPopover({ restoreFocus: false });
      return;
    }
    closeSessionPopover({ restoreFocus: false });
    activeSessionMenuTrigger = trigger;
    trigger.setAttribute('aria-expanded', 'true');
    const row = trigger.closest('.session-row');
    if (row) row.classList.add('is-menu-open');
    const isActive = trigger.dataset.sessionActive === 'true';
    const isPinned = trigger.dataset.sessionPinned === 'true';
    const menuItems = [];

    if (!archived) {
      if (document.body.dataset.mode !== 'chat' && document.body.dataset.chatOnly !== 'true') {
        const pinItem = document.createElement('button');
        pinItem.type = 'button';
        pinItem.className = 'session-popover-item';
        pinItem.setAttribute('role', 'menuitem');
        pinItem.dataset.sessionAction = isPinned ? 'unpin' : 'pin';
        pinItem.dataset.sessionId = sessionId;
        pinItem.innerHTML = '${
          renderUiIcon("pin")
        }<span class="session-popover-label"></span><span class="session-popover-shortcut" aria-hidden="true">P</span>';
        pinItem.querySelector('.session-popover-label').textContent = isPinned
          ? copy.unpinSession
          : copy.pinSession;
        menuItems.push(pinItem);
      }

      const renameItem = document.createElement('button');
      renameItem.type = 'button';
      renameItem.className = 'session-popover-item';
      renameItem.setAttribute('role', 'menuitem');
      renameItem.dataset.sessionAction = 'rename';
      renameItem.dataset.sessionId = sessionId;
      renameItem.innerHTML = '${
        renderUiIcon("edit")
      }<span class="session-popover-label"></span><span class="session-popover-shortcut" aria-hidden="true">R</span>';
      renameItem.querySelector('.session-popover-label').textContent = copy.renameSession;
      menuItems.push(renameItem);
      if (typeof forkUi !== 'undefined') menuItems.push(forkUi.createMenuItem(sessionId));
    }

    const primaryItem = document.createElement('button');
    primaryItem.type = 'button';
    primaryItem.className = 'session-popover-item';
    primaryItem.setAttribute('role', 'menuitem');
    primaryItem.dataset.sessionAction = archived ? 'restore' : 'archive';
    primaryItem.dataset.sessionId = sessionId;
    primaryItem.innerHTML = (archived ? '${renderUiIcon("restore")}' : '${
      renderUiIcon("archive")
    }') + '<span class="session-popover-label"></span><span class="session-popover-shortcut" aria-hidden="true">A</span>';
    primaryItem.querySelector('.session-popover-label').textContent = archived
      ? copy.restoreSession
      : copy.archiveSession;
    menuItems.push(primaryItem);

    const deleteItem = document.createElement('button');
    deleteItem.type = 'button';
    deleteItem.className = 'session-popover-item is-danger';
    deleteItem.setAttribute('role', 'menuitem');
    deleteItem.dataset.sessionAction = 'delete';
    deleteItem.dataset.sessionId = sessionId;
    deleteItem.innerHTML = '${renderUiIcon("delete")}<span class="session-popover-label"></span>';
    deleteItem.querySelector('.session-popover-label').textContent = copy.deleteSession;
    menuItems.push(deleteItem);

    sessionPopoverMenu.replaceChildren(...menuItems);
    sessionPopoverMenu.hidden = false;
    const rect = trigger.getBoundingClientRect();
    const sidebarRect = trigger.closest('.sidebar')?.getBoundingClientRect();
    const menuRect = sessionPopoverMenu.getBoundingClientRect();
    const preferredLeft = sidebarRect ? sidebarRect.right + 8 : rect.right + 10;
    const left = preferredLeft + menuRect.width <= window.innerWidth - 8
      ? preferredLeft
      : Math.max(8, Math.min(rect.right - menuRect.width, window.innerWidth - menuRect.width - 8));
    const preferredTop = rect.top - 4;
    const top = preferredTop + menuRect.height <= window.innerHeight - 8
      ? Math.max(8, preferredTop)
      : Math.max(8, rect.bottom - menuRect.height + 4);
    sessionPopoverMenu.style.left = Math.round(left) + 'px';
    sessionPopoverMenu.style.top = Math.round(top) + 'px';
    if (focusFirst && menuItems[0]) menuItems[0].focus({ preventScroll: true });
  }
  function startInlineSessionRename(row, sessionId, currentTitle) {
    if (!row || state.busy) return;
    const button = row.querySelector('.recent-session');
    const titleEl = row.querySelector('.recent-session-title');
    if (!button || !titleEl || row.querySelector('.session-rename-input')) return;
    const labelEl = titleEl.querySelector('.recent-session-title-text') || titleEl;
    const initial = String(currentTitle || labelEl.textContent || '').trim();
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'session-rename-input';
    input.value = initial;
    input.maxLength = 120;
    input.setAttribute('aria-label', copy.renameSession);
    titleEl.hidden = true;
    titleEl.after(input);
    let finished = false;
    const cleanup = () => {
      if (input.isConnected) input.remove();
      titleEl.hidden = false;
    };
    const commit = () => {
      if (finished) return;
      finished = true;
      const nextTitle = input.value.trim().slice(0, 120);
      cleanup();
      if (nextTitle && nextTitle !== initial) {
        void updateSession({ action: 'rename', sessionId, title: nextTitle });
      }
    };
    const cancel = () => {
      if (finished) return;
      finished = true;
      cleanup();
      button.focus({ preventScroll: true });
    };
    input.addEventListener('click', (event) => event.stopPropagation());
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        commit();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        cancel();
      }
    });
    input.addEventListener('blur', commit);
    input.focus();
    input.select();
  }
  function runSessionActionButton(actionButton, trigger) {
    if (!actionButton || state.busy) return;
    const action = actionButton.dataset.sessionAction;
    const sessionId = actionButton.dataset.sessionId;
    if (!action || !sessionId) return;
    if (action === 'rename') {
      startInlineSessionRename(
        trigger ? trigger.closest('.session-row') : null,
        sessionId,
        trigger ? trigger.dataset.sessionTitle : '',
      );
      return;
    }
    void updateSession({ action, sessionId });
  }
  sessionPopoverMenu.addEventListener('click', (event) => {
    const actionButton = event.target.closest('[data-session-action]');
    if (!actionButton || state.busy) return;
    if (actionButton.dataset.sessionAction === 'delete' && actionButton.dataset.confirmDelete !== 'true') {
      actionButton.dataset.confirmDelete = 'true';
      actionButton.classList.add('is-confirming');
      const labelEl = actionButton.querySelector('.session-popover-label');
      const text = language === 'en' ? 'Confirm delete' : language === 'zh-TW' ? '確認刪除' : '确认删除';
      if (labelEl) labelEl.textContent = text;
      actionButton.setAttribute('aria-label', text);
      return;
    }
    const trigger = activeSessionMenuTrigger;
    closeSessionPopover({ restoreFocus: false });
    runSessionActionButton(actionButton, trigger);
  });
  sessionPopoverMenu.addEventListener('pointerenter', () => {
    cancelSessionPopoverClose();
  });
  sessionPopoverMenu.addEventListener('pointerleave', (event) => {
    if (event.pointerType !== 'mouse' || sessionPopoverMenu.hidden) return;
    const related = event.relatedTarget;
    if (
      activeSessionMenuTrigger &&
      related instanceof Element &&
      related.closest('[data-session-menu]') === activeSessionMenuTrigger
    ) {
      return;
    }
    scheduleSessionPopoverClose();
  });
  document.addEventListener('pointerover', (event) => {
    if (event.pointerType !== 'mouse' || !activeSessionMenuTrigger || sessionPopoverMenu.hidden) return;
    const target = event.target;
    if (target instanceof Element && target.closest('[data-session-menu]') === activeSessionMenuTrigger) {
      cancelSessionPopoverClose();
    }
  });
  document.addEventListener('pointerout', (event) => {
    if (event.pointerType !== 'mouse' || !activeSessionMenuTrigger || sessionPopoverMenu.hidden) return;
    const target = event.target;
    if (!(target instanceof Element) || target.closest('[data-session-menu]') !== activeSessionMenuTrigger) return;
    const related = event.relatedTarget;
    if (
      related instanceof Element &&
      (sessionPopoverMenu.contains(related) || related.closest('[data-session-menu]') === activeSessionMenuTrigger)
    ) {
      return;
    }
    scheduleSessionPopoverClose();
  });
  sessionPopoverMenu.addEventListener('keydown', (event) => {
    const items = Array.from(sessionPopoverMenu.querySelectorAll('.session-popover-item'));
    if (!items.length) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeSessionPopover({ restoreFocus: true });
      return;
    }
    if (event.key === 'Tab') {
      closeSessionPopover({ restoreFocus: false });
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const index = Math.max(0, items.indexOf(document.activeElement));
      const nextIndex = event.key === 'ArrowDown'
        ? (index + 1) % items.length
        : (index - 1 + items.length) % items.length;
      items[nextIndex].focus({ preventScroll: true });
      return;
    }
    const lowerKey = event.key.toLowerCase();
    if (lowerKey === 'p' || lowerKey === 'r' || lowerKey === 'f' || lowerKey === 'a') {
      const selector = lowerKey === 'p'
        ? '[data-session-action="pin"], [data-session-action="unpin"]'
        : lowerKey === 'r'
        ? '[data-session-action="rename"]'
        : lowerKey === 'f'
        ? '[data-session-action="fork"]'
        : '[data-session-action="archive"], [data-session-action="restore"]';
      const target = sessionPopoverMenu.querySelector(selector);
      if (target) {
        event.preventDefault();
        target.click();
      }
    }
  });
  document.addEventListener('pointerdown', (event) => {
    if (sessionPopoverMenu.hidden) return;
    if (
      sessionPopoverMenu.contains(event.target)
      || event.target.closest('[data-session-menu]')
    ) {
      return;
    }
    closeSessionPopover({ restoreFocus: false });
  });
  elements.projectChatBody.addEventListener('scroll', () => {
    if (!sessionPopoverMenu.hidden) closeSessionPopover({ restoreFocus: false });
  }, { passive: true });
  const handleSessionListClick = (event) => {
    const menuButton = event.target.closest('[data-session-menu]');
    if (menuButton) {
      if (state.busy) return;
      const sessionId = menuButton.dataset.sessionId;
      if (!sessionId) return;
      openSessionPopover(
        menuButton,
        sessionId,
        menuButton.dataset.sessionMenu === 'archived',
        event.detail === 0,
      );
      return;
    }
    const actionButton = event.target.closest('[data-session-action]');
    if (actionButton) {
      runSessionActionButton(actionButton, actionButton);
      return;
    }
    if (!sessionPopoverMenu.hidden) closeSessionPopover({ restoreFocus: false });
    const button = event.target.closest('.recent-session[data-session-id]');
    if (!button || state.busy || button.closest('.is-archived')) return;
    if (button.closest('.is-active')) {
      focusMessageComposer();
      return;
    }
    void updateSession({ action: 'resume', sessionId: button.dataset.sessionId });
  };
  elements.recentSessions.addEventListener('click', handleSessionListClick);
  elements.archivedSessions.addEventListener('click', handleSessionListClick);
  pinnedSidebar.bind(handleSessionListClick, launchProject);
  elements.sessionSearch.addEventListener('input', () => {
    state.sessionQuery = elements.sessionSearch.value;
    state.sessionLimit = 24;
    renderSessionNavigation(state.sessionData || {});
  });
  elements.sessionShowMore.addEventListener('click', () => {
    state.sessionLimit += 24;
    renderSessionNavigation(state.sessionData || {});
  });
  const setProjectExpanded = (expanded) => {
    elements.projectToggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    elements.projectChatBody.hidden = !expanded;
    writeLocalStorage('cobun.webui.project', expanded ? 'expanded' : 'collapsed');
    window.requestAnimationFrame(() => syncScrollAffordance(elements.projectChatBody));
  };
  elements.projectToggle.addEventListener('click', () => {
    setProjectExpanded(elements.projectToggle.getAttribute('aria-expanded') !== 'true');
  });
  elements.archiveToggle.addEventListener('click', () => {
    const expanded = elements.archiveToggle.getAttribute('aria-expanded') === 'true';
    elements.archiveToggle.setAttribute('aria-expanded', expanded ? 'false' : 'true');
    elements.archivedPanel.hidden = expanded;
    if (expanded && !elements.archivedSessions.childElementCount) {
      elements.archiveToggle.hidden = true; elements.projectToggle.focus();
    }
  });
  elements.sessionDeleteBackdrop.addEventListener('click', () => closeSessionDeleteDialog());
  elements.sessionDeleteCancel.addEventListener('click', () => closeSessionDeleteDialog());
  elements.sessionDeleteConfirm.addEventListener('click', () => {
    const sessionId = state.pendingSessionDeleteId;
    if (!sessionId || state.busy) return;
    closeSessionDeleteDialog(false);
    void updateSession({ action: 'delete', sessionId });
  });
  elements.sessionDeleteDialog.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab') return;
    const first = elements.sessionDeleteCancel;
    const last = elements.sessionDeleteConfirm;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });
  const closeFullAccessDialog = (restoreFocus = true, approved = false) => {
    if (elements.fullAccessDialog.hidden) return;
    const request = state.fullAccessRequest;
    if (request && request.submitting) return;
    elements.fullAccessDialog.hidden = true;
    elements.fullAccessDialog.setAttribute('aria-hidden', 'true');
    elements.fullAccessDialog.removeAttribute('aria-busy');
    elements.fullAccessBackdrop.disabled = false;
    elements.fullAccessCancel.disabled = false;
    elements.fullAccessConfirm.disabled = false;
    syncApplicationModalState();
    state.fullAccessRequest = null;
    if (restoreFocus && state.fullAccessReturnFocus) state.fullAccessReturnFocus.focus();
    state.fullAccessReturnFocus = null;
    if (request) request.resolve(approved);
    if (!approved) void loadStatus().catch(() => {});
  };
  const requestPermissionMode = (mode, quiet = false) => {
    if (mode === 'auto' && state.status && state.status.permissions && state.status.permissions.fullAccess) {
      return Promise.resolve(true);
    }
    if (mode !== 'auto') {
      return applySettings({ permissionMode: mode }, quiet);
    }
    if (state.fullAccessRequest) return state.fullAccessRequest.promise;
    let resolveRequest;
    const promise = new Promise((resolve) => { resolveRequest = resolve; });
    state.fullAccessReturnFocus = document.activeElement;
    state.fullAccessRequest = {
      quiet,
      promise,
      resolve: resolveRequest,
      submitting: false,
    };
    elements.fullAccessDialog.hidden = false;
    elements.fullAccessDialog.setAttribute('aria-hidden', 'false');
    syncApplicationModalState();
    elements.fullAccessConfirm.focus();
    return promise;
  };
  elements.fullAccessBackdrop.addEventListener('click', () => closeFullAccessDialog());
  elements.fullAccessCancel.addEventListener('click', () => closeFullAccessDialog());
  elements.fullAccessConfirm.addEventListener('click', async () => {
    const request = state.fullAccessRequest;
    if (!request || request.submitting) return;
    request.submitting = true;
    elements.fullAccessDialog.setAttribute('aria-busy', 'true');
    elements.fullAccessBackdrop.disabled = true;
    elements.fullAccessCancel.disabled = true;
    elements.fullAccessConfirm.disabled = true;
    try {
      await applySettings({ permissionMode: 'auto', fullAccessConfirmed: true }, request.quiet);
      request.submitting = false;
      closeFullAccessDialog(true, true);
    } catch {
      request.submitting = false;
      closeFullAccessDialog();
    }
  });
  elements.fullAccessDialog.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab') return;
    const first = elements.fullAccessCancel;
    const last = elements.fullAccessConfirm;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });
  byId('findConversation').addEventListener('click', (event) => openCommandPalette('navigation', event.currentTarget));
  elements.commandsButton.addEventListener('click', (event) => openCommandPalette(null, event.currentTarget));
  byId('commandPaletteClose').addEventListener('click', closeCommandPalette);
  elements.commandPaletteBackdrop.addEventListener('click', closeCommandPalette);
  elements.commandSearch.addEventListener('input', () => {
    paletteSelection = 0;
    renderCommandPalette();
  });
  onShortcutKeydown(elements.commandSearch, (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      movePaletteSelection(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      movePaletteSelection(-1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      paletteSelection = 0;
      syncPaletteSelection();
    } else if (event.key === 'End') {
      event.preventDefault();
      paletteSelection = Math.max(0, paletteActions.length - 1);
      syncPaletteSelection();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      executePaletteAction(paletteSelection);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      closeCommandPalette();
    }
  });

  elements.providerSelect.addEventListener('change', () => {
    applySettings({ provider: elements.providerSelect.value }, true).catch(() => {});
  });

  elements.modelSelect.addEventListener('change', () => {
    applySettings({ model: elements.modelSelect.value }, true).catch(() => {});
  });

  elements.settingsModelSelect.addEventListener('change', () => {
    applySettings({ model: elements.settingsModelSelect.value }, true).catch(() => {});
  });

  elements.settingsAgentProfileSelect.addEventListener('change', () => {
    applySettings({ agentProfile: elements.settingsAgentProfileSelect.value }).catch(() => {});
  });

  async function submitCustomModel() {
    const model = elements.customModel.value.trim();
    if (!model || state.busy || state.customModelPending) return;
    state.customModelPending = true;
    syncCustomModelAction();
    try {
      await applySettings({ model });
      elements.customModel.value = '';
    } catch {}
    finally {
      state.customModelPending = false;
      syncCustomModelAction();
    }
  }

  elements.customModel.addEventListener('input', syncCustomModelAction);
  onShortcutKeydown(elements.customModel, (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    void submitCustomModel();
  });
  elements.applyModel.addEventListener('click', () => void submitCustomModel());
  syncCustomModelAction();

  elements.settingsPanel.addEventListener('keydown', handleSettingsTabKeydown);
  elements.settingsPanel.addEventListener('click', (event) => {
    const button = event.target.closest('[data-settings-target]');
    if (!button) return;
    navigateSettingsSection(button.dataset.settingsTarget);
  });

  elements.permissionSelect.addEventListener('change', () => {
    requestPermissionMode(elements.permissionSelect.value, true).catch(() => {});
  });

  elements.languageOptions.querySelectorAll('[data-language-value]').forEach((button) => {
    button.addEventListener('click', async () => {
      const nextLanguage = button.dataset.languageValue;
      if (!nextLanguage || nextLanguage === language) return;
      try {
        await applySettings({ language: nextLanguage }, true);
        window.location.reload();
      } catch {}
    });
  });

  elements.permissionSegments.querySelectorAll('[data-mode]').forEach((button) => {
    button.addEventListener('click', () => requestPermissionMode(button.dataset.mode).catch(() => {}));
  });

  elements.agentMaxIterations.addEventListener('change', () => {
    applySettings({ agentMaxIterations: Number(elements.agentMaxIterations.value) }, true).catch(() => {});
  });

  elements.searchToggle.addEventListener('click', () => {
    const enabled = elements.searchToggle.getAttribute('aria-pressed') !== 'true';
    applySettings({ webSearchEnabled: enabled }, true).catch(() => {});
  });
  elements.searchEnabled.addEventListener('change', () => {
    applySettings({ webSearchEnabled: elements.searchEnabled.checked }, true).catch(() => {});
  });
  elements.searchProvider.addEventListener('change', () => {
    applySettings({ webSearchProvider: elements.searchProvider.value }, true).catch(() => {});
  });
  elements.searchMax.addEventListener('change', () => {
    applySettings({ webSearchMaxResults: Number(elements.searchMax.value) }, true).catch(() => {});
  });
  elements.skillsEnabled.addEventListener('change', () => {
    applySettings({ skillsEnabled: elements.skillsEnabled.checked }, true).catch(() => {});
  });
  const setCapabilityKind = (kind) => {
    clearCapabilityError();
    state.capabilityKind = kind === 'workflow' ? 'workflow' : 'skill';
    elements.capabilityDescription.maxLength = state.capabilityKind === 'workflow' ? 240 : 2000;
    elements.capabilityKind.querySelectorAll('[data-capability-kind]').forEach((button) => {
      const active = button.dataset.capabilityKind === state.capabilityKind;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    elements.capabilitySkillFields.hidden = state.capabilityKind !== 'skill';
    elements.capabilityWorkflowFields.hidden = state.capabilityKind !== 'workflow';
    updateCapabilityPreview();
  };
  const capabilityTemplates = {
    review: {
      kind: 'skill',
      name: 'code-review',
      description: language !== 'en'
        ? chinese('基于证据审查代码质量、安全性、测试与可维护性。', '依據證據審查程式碼品質、安全性、測試與可維護性。')
        : 'Review code quality, security, tests, and maintainability with evidence.',
      instructions: language !== 'en'
        ? chinese('先阅读相关代码和测试，按影响排序报告问题。每个问题给出文件位置、证据、风险和最小修复建议。不要修改文件，除非用户明确要求。', '先閱讀相關程式碼與測試，依影響排序回報問題。每個問題提供檔案位置、證據、風險與最小修正建議。除非使用者明確要求，否則不要修改檔案。')
        : 'Read the relevant code and tests first. Report findings by impact with file locations, evidence, risk, and the smallest safe fix. Do not modify files unless explicitly asked.',
      skills: '',
      argumentHint: '',
    },
    research: {
      kind: 'skill',
      name: 'research-brief',
      description: language !== 'en'
        ? chinese('整理来源、核对事实并生成结构化研究简报。', '整理來源、核對事實並產生結構化研究簡報。')
        : 'Synthesize sources, verify claims, and produce a structured research brief.',
      instructions: language !== 'en'
        ? chinese('明确研究问题和时效要求，优先使用一手来源，区分事实与推断，记录出处、冲突和不确定性，最后给出结论与下一步。', '明確研究問題與時效要求，優先使用第一手來源，區分事實與推論，記錄出處、衝突與不確定性，最後提供結論與下一步。')
        : 'Clarify the question and freshness requirements, prefer primary sources, separate facts from inference, record citations and uncertainty, then provide conclusions and next steps.',
      skills: '',
      argumentHint: '',
    },
    mcm: {
      kind: 'workflow',
      name: 'mcm-paper',
      description: language !== 'en'
        ? chinese('从 PDF、CSV 与题目材料生成可复核的数模论文工作流。', '從 PDF、CSV 與題目材料產生可複核的數模論文工作流程。')
        : 'Turn PDFs, CSV data, and problem materials into a reproducible modeling paper workflow.',
      instructions: language !== 'en'
        ? chinese('盘点输入材料，提取变量与约束，验证数据质量，提出并比较模型，完成求解、敏感性分析、图表、摘要与论文结构。明确记录假设、公式、代码产物和复现步骤。', '盤點輸入材料，擷取變數與限制，驗證資料品質，提出並比較模型，完成求解、敏感度分析、圖表、摘要與論文結構。明確記錄假設、公式、程式產物與重現步驟。')
        : 'Inventory the inputs, extract variables and constraints, validate data quality, compare candidate models, solve, run sensitivity analysis, create figures, and draft the paper. Record assumptions, equations, code artifacts, and reproduction steps.',
      skills: '',
      argumentHint: '<problem.pdf> <data.csv> [requirements]',
    },
  };
  function updateCapabilityPreview() {
    const name = elements.capabilityName.value.trim().toLowerCase();
    const argumentHint = state.capabilityKind === 'workflow'
      ? elements.capabilityArgumentHint.value.trim()
      : '';
    elements.capabilityPreview.textContent = name
      ? (state.capabilityKind === 'workflow' ? '/' : '$') + name + (argumentHint ? ' ' + argumentHint : ' ')
      : '—';
  }
  function applyCapabilityTemplate(template) {
    clearCapabilityError();
    elements.capabilityStages.value = '';
    elements.capabilityStagesDetails.open = false;
    updateWorkflowStageStatus();
    if (template === 'blank' || !capabilityTemplates[template]) {
      elements.capabilityName.value = '';
      elements.capabilityDescription.value = '';
      elements.capabilityInstructions.value = '';
      elements.capabilitySkills.value = '';
      elements.capabilityArgumentHint.value = '';
      elements.capabilityScope.value = 'local';
      setCapabilityKind('skill');
      return;
    }
    const value = capabilityTemplates[template];
    elements.capabilityName.value = value.name;
    elements.capabilityDescription.value = value.description;
    elements.capabilityInstructions.value = value.instructions;
    elements.capabilitySkills.value = value.skills;
    elements.capabilityArgumentHint.value = value.argumentHint;
    setCapabilityKind(value.kind);
  }
  const closeCapabilityCreator = () => {
    elements.capabilityCreator.hidden = true;
    elements.addCapabilityButton.setAttribute('aria-expanded', 'false');
    elements.capabilityCreator.reset();
    elements.capabilityStagesDetails.open = false;
    clearCapabilityError();
    setCapabilityKind('skill');
    updateCapabilityPreview();
    updateWorkflowStageStatus();
    elements.addCapabilityButton.focus();
  };
  elements.addCapabilityButton.addEventListener('click', () => {
    const opening = elements.capabilityCreator.hidden;
    elements.capabilityCreator.hidden = !opening;
    elements.addCapabilityButton.setAttribute('aria-expanded', opening ? 'true' : 'false');
    if (opening) {
      clearCapabilityError();
      elements.capabilityName.focus();
    }
  });
  elements.cancelCapabilityButton.addEventListener('click', closeCapabilityCreator);
  elements.capabilityKind.querySelectorAll('[data-capability-kind]').forEach((button) => {
    button.addEventListener('click', () => setCapabilityKind(button.dataset.capabilityKind));
  });
  elements.capabilityTemplate.addEventListener('change', () => {
    applyCapabilityTemplate(elements.capabilityTemplate.value);
  });
  elements.capabilityName.addEventListener('input', () => {
    clearCapabilityError();
    updateCapabilityPreview();
  });
  elements.capabilityDescription.addEventListener('input', clearCapabilityError);
  elements.capabilityInstructions.addEventListener('input', clearCapabilityError);
  elements.capabilitySkills.addEventListener('input', clearCapabilityError);
  elements.capabilityStages.addEventListener('input', () => {
    clearCapabilityError();
    updateWorkflowStageStatus();
  });
  elements.formatCapabilityStages.addEventListener('click', formatWorkflowStages);
  updateWorkflowStageStatus();
  elements.capabilityArgumentHint.addEventListener('input', updateCapabilityPreview);
  elements.activityFilters.addEventListener('click', (event) => {
    const button = event.target.closest('[data-activity-filter]');
    if (!button) return;
    state.activityFilter = button.dataset.activityFilter || 'all';
    applyActivityFilter();
  });
  elements.changeFilter.addEventListener('input', () => {
    state.changeQuery = elements.changeFilter.value;
    if (state.changeReview) renderChangeReview(state.changeReview);
  });
  elements.exportCapabilityCatalog.addEventListener('click', exportCapabilityCatalog);
  elements.capabilityCreator.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (state.busy || state.capabilityPending) return;
    const name = elements.capabilityName.value.trim().toLowerCase();
    const description = elements.capabilityDescription.value.trim();
    const instructions = elements.capabilityInstructions.value.trim();
    if (name.length > 48 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(name)) {
      showCapabilityError(copy.capabilityNameInvalid, elements.capabilityName);
      return;
    }
    if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(name)) {
      showCapabilityError(stageCopy('This name is reserved by Windows. Choose another name.', '该名称是 Windows 保留名称，请换一个名称。', '此名稱是 Windows 保留名稱，請使用其他名稱。'), elements.capabilityName);
      return;
    }
    if (!description) {
      showCapabilityError(copy.capabilityDescriptionRequired, elements.capabilityDescription);
      return;
    }
    if (description.length > elements.capabilityDescription.maxLength) {
      showCapabilityError(stageCopy('Description is too long. Maximum: ', '说明过长，字符上限：', '說明過長，字元上限：') + elements.capabilityDescription.maxLength, elements.capabilityDescription);
      return;
    }
    if (!instructions) {
      showCapabilityError(copy.capabilityInstructionsRequired, elements.capabilityInstructions);
      return;
    }
    const payload = { kind: state.capabilityKind, name, description, instructions };
    if (state.capabilityKind === 'skill') {
      payload.scope = elements.capabilityScope.value === 'versioned' ? 'versioned' : 'local';
    } else {
      const requestedSkills = elements.capabilitySkills.value.split(',')
        .map((skill) => skill.trim().toLowerCase())
        .filter(Boolean);
      if (requestedSkills.some((skill) => !/^[a-z0-9][a-z0-9-]{0,63}$/.test(skill))) {
        showCapabilityError(copy.capabilitySkillsInvalid, elements.capabilitySkills);
        return;
      }
      const uniqueSkills = requestedSkills
        .filter((skill, index, all) => all.indexOf(skill) === index);
      if (uniqueSkills.length > 8) {
        showCapabilityError(copy.capabilitySkillsLimit, elements.capabilitySkills);
        return;
      }
      payload.skills = uniqueSkills;
      if (!applyWorkflowStages(payload)) return;
      const knownSkills = new Set(
        (state.skills && state.skills.skills || []).map((skill) => skill.name),
      );
      const missingSkills = payload.skills.filter((skill) => !knownSkills.has(skill));
      if (missingSkills.length && state.skills && !state.skills.skillsTruncated) {
        showCapabilityError(
          copy.capabilitySkillsMissing + missingSkills.join(', '),
          elements.capabilitySkills,
        );
        return;
      }
      const argumentHint = elements.capabilityArgumentHint.value.trim();
      if (argumentHint) payload.argumentHint = argumentHint;
    }
    state.capabilityPending = true;
    syncCapabilityCreator();
    try {
      await api('createCapability', {
        json: payload,
      });
      closeCapabilityCreator();
      showToast(copy.capabilityCreated, 'success');
      await Promise.all([loadSkills(true), loadSlashCommands()]).catch(() => {
        showToast(stageCopy('Capability added, but the catalog could not refresh. Refresh Skills to update the list.', '能力已添加，但列表刷新失败。请刷新 Skill 列表。', '能力已新增，但清單重新整理失敗。請重新整理 Skill 清單。'), 'warning');
      });
    } catch (error) {
      showCapabilityError(error.message || String(error));
      showToast(error.message || String(error), 'error');
    } finally {
      state.capabilityPending = false;
      syncCapabilityCreator();
      if (elements.capabilityCreator.hidden) elements.addCapabilityButton.focus();
    }
  });
  elements.skillActivationSegments.querySelectorAll('[data-skill-activation]').forEach((button) => {
    button.addEventListener('click', () => {
      applySettings({ skillsActivation: button.dataset.skillActivation }).catch(() => {});
    });
  });
  elements.skillsMaxActive.addEventListener('change', () => {
    applySettings({ skillsMaxActive: Number(elements.skillsMaxActive.value) }, true).catch(() => {});
  });
  elements.refreshSkills.addEventListener('click', () => {
    loadSkills(true)
      .catch((error) => showToast(error.message || String(error), 'error'));
  });

  document.querySelectorAll('[data-theme-value]').forEach((button) => {
    button.addEventListener('click', () => applyTheme(button.dataset.themeValue));
  });

  function syncStartupView(view) {
    document.querySelectorAll('[data-startup-view]').forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.startupView === view));
    });
  }
  syncStartupView(readLocalStorage('cobun.webui.startupView', 'chat'));
  document.querySelectorAll('[data-startup-view]').forEach(button => {
    button.addEventListener('click', () => {
      const view = button.dataset.startupView;
      writeLocalStorage('cobun.webui.startupView', view);
      syncStartupView(view);
    });
  });
  const specimenMotion = byId('settingsSpecimenMotion');
  specimenMotion.checked = readLocalStorage('cobun.webui.specimenMotion', 'on') !== 'off';
  specimenMotion.addEventListener('change', () => {
    writeLocalStorage('cobun.webui.specimenMotion', specimenMotion.checked ? 'on' : 'off');
    document.dispatchEvent(new Event('cobun:specimen-motion'));
  });

  onShortcutKeydown(document, (event) => {
    if (event.key === 'Escape' && !event.defaultPrevented) {
      if (!elements.fullAccessDialog.hidden) {
        closeFullAccessDialog();
        return;
      }
      if (!elements.projectDialog.hidden) {
        closeProjectDialog();
        return;
      }
      if (!elements.sessionDeleteDialog.hidden) {
        closeSessionDeleteDialog();
        return;
      }
      if (closeOpenSelectControls(true)) return;
      if (!elements.contextPicker.hidden) {
        closeContextPicker();
        return;
      }
      if (!elements.commandPalette.hidden) {
        closeCommandPalette();
        return;
      }
      if (elements.inspector.classList.contains('is-open')) setInspector(false);
      else if (elements.appShell.classList.contains('sidebar-open')) closeSidebar();
      else if (!byId('workbench').hidden) {
        event.preventDefault();
        setWorkbench(null, byId('workbench').contains(document.activeElement));
      }
    }
    if ((event.ctrlKey || event.metaKey && event.key.toLowerCase() === 'k') && ['k', 'p'].includes(event.key.toLowerCase())) {
      event.preventDefault();
      if (elements.commandPalette.hidden) openCommandPalette();
      else closeCommandPalette();
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'n') {
      event.preventDefault();
      if (!state.busy) void updateSession({ action: 'new' });
    }
    if ((event.ctrlKey || event.metaKey) && event.key === ',') {
      event.preventDefault();
      setInspector(true, 'settings');
    }
    if ((event.ctrlKey || event.metaKey) && event.code === 'Backslash' && document.body.dataset.mode === 'task') {
      event.preventDefault();
      toggleTaskDetails();
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'b') {
      event.preventDefault();
      toggleNavigation();
    }
    if ((event.ctrlKey || event.metaKey) && (event.key === '1' || event.key === '2')
      && elements.fullAccessDialog.hidden
      && elements.projectDialog.hidden
      && elements.sessionDeleteDialog.hidden
      && elements.commandPalette.hidden) {
      event.preventDefault();
      void selectDesktopMode(event.key === '1' ? 'chat' : 'task');
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'l'
      && document.body.dataset.mode === 'task'
      && !document.body.classList.contains('choosing-project')
      && !document.body.classList.contains('project-is-archived')
      && elements.fullAccessDialog.hidden
      && elements.projectDialog.hidden
      && elements.sessionDeleteDialog.hidden
      && elements.commandPalette.hidden
      && !elements.inspector.classList.contains('is-open')) {
      event.preventDefault();
      setWorkbench('browser', false);
      const heroForm = document.getElementById('browserHeroForm');
      const heroInput = document.getElementById('browserHeroInput');
      const address = document.getElementById('browserAddress');
      const target = heroForm && heroForm.offsetParent !== null && heroInput instanceof HTMLInputElement
        ? heroInput
        : address;
      if (target instanceof HTMLInputElement) {
        target.focus();
        target.select();
      }
    }
  });

  window.addEventListener('beforeunload', () => {
    state.shuttingDown = true;
    if (state.eventRetryTimer) window.clearTimeout(state.eventRetryTimer);
    if (state.connectionNoticeTimer) window.clearTimeout(state.connectionNoticeTimer);
    if (state.eventSource) state.eventSource.close();
    for (const attachment of state.attachments) {
      if (attachment.previewUrl) URL.revokeObjectURL(attachment.previewUrl);
    }
  });

  let appliedStartupView = false;
  async function initialize() {
    if (state.initializing) return;
    state.initializing = true;
    state.ready = false;
    state.useBearerTransport = false;
    setConnection('connecting', copy.reconnecting);
    elements.sendButton.disabled = true;
    applyTheme(readLocalStorage('cobun.webui.theme', 'system'));
    elements.appShell.classList.toggle(
      'sidebar-collapsed',
      readLocalStorage('cobun.webui.sidebar', 'expanded') === 'collapsed',
    );
    setProjectExpanded(readLocalStorage('cobun.webui.project', 'expanded') !== 'collapsed');
    desktopPolish?.applyHandoffLayout?.(setWorkbench, setProjectExpanded);
    syncSidebarInteractivity();
    try {
      await bootstrapSession();
      await Promise.all([renderMessages({ forceBottom: true }), loadStatus(), loadSlashCommands()]);
      let pendingMode = '';
      try {
        pendingMode = window.sessionStorage.getItem('cobun.webui.pendingMode') || '';
        window.sessionStorage.removeItem('cobun.webui.pendingMode');
      } catch {}
      if (!appliedStartupView
        && document.body.dataset.mode === 'chat'
        && document.body.dataset.chatOnly !== 'true'
        && (pendingMode === 'task' || readLocalStorage('cobun.webui.startupView', 'chat') === 'task')) {
        showWorkspaceMode('task', false, false);
      }
      appliedStartupView = true;
      connectEvents();
      // Do not steal focus from an interaction that started while the initial
      // bootstrap was still settling (for example, editing a queued prompt).
      // The composer is the default target only while the document remains
      // otherwise idle.
      const activeElement = document.activeElement;
      if (elements.prompt.autofocus && (activeElement === document.body || activeElement === document.documentElement)) {
        elements.prompt.focus();
      }
    } catch (error) {
      if (state.eventSource) {
        state.eventSource.close();
        state.eventSource = null;
      }
      setConnection('disconnected', copy.disconnected);
      showToast(error.status === 401 ? copy.accessExpired : error.message || copy.accessExpired, 'error');
      updateSendButtonState();
    } finally {
      state.initializing = false;
    }
  }

  byId('dropFolderHint')?.addEventListener('click', openProjectDialog);
  initTaskWorkspacePicker();
  const desktopPolish = initDesktopPolish();
  initialize();
`;
