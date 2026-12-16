import { taskFromDataset, taskIdentity } from "../workspace-protocol/TaskActions.js";
import { createTurnIntents } from "./WebUiClientTurnIntents.js";

/** Chat and Task submissions share tab-scoped retry identity and receipt confirmation. */
export const WEB_UI_CLIENT_SUBMISSION_SCRIPT = String
  .raw`  const prepareTurnIntent = (${createTurnIntents.toString()})(() => sessionStorage, crypto);
  const taskFromDataset = ${taskFromDataset.toString()};
  const taskIdentity = ${taskIdentity.toString()};
  let preparingTurn = false;
  const submissionReceipts = new Map();

  async function prepareSubmission(sessionId, identity) {
    if (preparingTurn || state.busy) return;
    const scope = drafts.active || '';
    preparingTurn = true;
    try {
      if (uploadingImages()) return;
      await flushComposerDraft();
      const intent = await prepareTurnIntent(scope, [sessionId || '', ...identity]);
      if (!state.ready || state.busy || state.sessionChanging || state.projectLaunchPending
        || scope !== (drafts.active || '') || sessionId !== (state.status?.session?.activeId || undefined)) {
        if (!intent.retry) intent.clear();
        return;
      }
      return intent;
    } finally {
      preparingTurn = false;
    }
  }

  async function sendSubmission(route, intent, json) {
    const transport = new AbortController();
    const fromStream = new Promise(resolve => {
      submissionReceipts.set(intent.id, {
        sessionId: json.sessionId,
        confirm(receipt) {
          resolve(receipt);
          transport.abort();
        },
      });
    });
    try {
      const result = await Promise.race([
        api(route, { json: { ...json, turnId: intent.id }, signal: transport.signal }),
        fromStream,
      ]);
      intent.clear();
      return result;
    } catch (error) {
      // A rejection of a retry says nothing about the earlier attempt.
      if (!intent.retry && [400, 401, 403, 404, 409, 413, 422, 429].includes(error.status)) intent.clear();
      throw error;
    } finally {
      submissionReceipts.delete(intent.id);
    }
  }

  async function submitTurn(prompt, options) {
    const value = String(prompt || '').trim();
    if (!value || state.busy || state.sessionChanging || state.projectLaunchPending) return;
    if (options?.snippets && state.status?.queueReceipts &&
      await resolvePendingQueue(value, { rawText: elements.prompt.value, snippets: options.snippets })) return;
    if (/^\/diff$/i.test(value) && document.body.dataset.mode === 'task') {
      closeSlashCommands();
      elements.prompt.value = '';
      drafts.save('');
      autoSizePrompt();
      updateSendButtonState();
      setWorkbench('changes', false);
      return;
    }
    if (/^\/export(?:\s+(?:md|markdown))?$/i.test(value)) {
      closeSlashCommands();
      elements.prompt.value = '';
      drafts.save('');
      autoSizePrompt();
      updateSendButtonState();
      exportConversationMarkdown();
      return;
    }
    const forkMatch = value.match(/^\/fork(?:\s+(.*))?$/i);
    if (forkMatch) {
      closeSlashCommands();
      elements.prompt.value = '';
      drafts.save('');
      autoSizePrompt();
      updateSendButtonState();
      const titleArg = forkMatch[1] ? forkMatch[1].trim() : '';
      await updateSession(titleArg ? { action: 'fork', title: titleArg } : { action: 'fork' });
      return;
    }
    if (!state.ready) {
      showToast(copy.waitForConnection, 'warning');
      elements.prompt.focus();
      return;
    }
    const sessionId = state.status?.session?.activeId || undefined;
    if (state.settingsPromise) {
      setBusy(true, copy.settingsSaving);
      try {
        await state.settingsPromise;
      } catch {
        setBusy(false, '');
        elements.prompt.focus();
        return;
      }
      setBusy(false, '');
    }
    if (sessionId !== (state.status?.session?.activeId || undefined)) return;
    if (needsConnectionFor(value)) {
      modelPicker.open();
      return;
    }
    closeContextPicker({ skipRestore: true });
    closeSlashCommands();
    const previousDraft = elements.prompt.value;
    const snippets = options?.snippets || [];
    const preserveDraft = options && typeof options.restoreDraft === 'string';
    const scope = drafts.active;
    const attachments = state.attachments;
    const attachmentIds = Array.isArray(options && options.attachmentIds)
      ? options.attachmentIds.slice(0, 4)
      : preserveDraft ? [] : attachments.map((attachment) => attachment.id);
    const intent = await prepareSubmission(sessionId, ['chat', value, attachmentIds]);
    if (!intent) return;
    const turnId = intent.id;
    const controlCommand = isControlCommand(value);
    state.submitting = true;
    state.activeTurnId = turnId;
    state.controlTurnId = controlCommand ? turnId : null;
    state.controlPrompt = controlCommand ? value : '';
    state.externalTurn = false;
    setBusy(true, copy.thinking);
    if (controlCommand) {
      upsertControlTurn(turnId, value, 'running', true);
      addActivity(value + ' · ' + copy.running, '', 'control');
    } else {
      createStreamingTurn(value, turnId);
    }
    if (!preserveDraft) {
      changeSubmittedSnippets(scope, snippets);
      if (options?.snippets) setComposerExpanded(false);
      if (elements.prompt.value === previousDraft) {
        elements.prompt.value = '';
        drafts.save('');
      }
      autoSizePrompt();
      updateSendButtonState();
    }
    closeSidebar();
    try {
      const result = await sendSubmission('sendChat', intent, { prompt: value, sessionId, attachmentIds });
      consumeAttachments(attachmentIds, attachments);
      state.submitting = false;
      updateSendButtonState();
      if (result.replayed && result.status !== 'running' && state.activeTurnId === result.turnId) {
        void finishTurn(result);
      } else {
        void reconcileStatus();
      }
    } catch (error) {
      state.submitting = false;
      setBusy(false, '');
      state.activeTurnId = null;
      state.controlTurnId = null;
      state.controlPrompt = '';
      if (controlCommand) upsertControlTurn(turnId, value, 'failed', false);
      if (!preserveDraft) changeSubmittedSnippets(scope, snippets, true);
      if (!preserveDraft && scope && (previousDraft || !snippets.length)) {
        const recovered = drafts.recover(scope, previousDraft || value, elements.prompt.value);
        if (recovered !== undefined) {
          elements.prompt.value = recovered;
          autoSizePrompt();
          updateSendButtonState();
        }
      }
      await renderMessages().catch(() => {});
      showToast(formatActionableError(error.message || String(error)), 'error');
    }
  }

  async function startTaskAction(button) {
    if (state.busy) return;
    if (!state.ready) {
      showToast(copy.waitForConnection, 'warning');
      return;
    }
    const sessionId = state.status?.session?.activeId || undefined;
    const task = button && taskFromDataset(button.dataset);
    if (!task) return;
    const label = button.dataset.taskLabel || copy.working;
    if (state.settingsPromise) {
      setBusy(true, copy.settingsSaving);
      try {
        await state.settingsPromise;
      } catch {
        setBusy(false, '');
        return;
      }
      setBusy(false, '');
    }
    const intent = await prepareSubmission(sessionId, taskIdentity(task));
    if (!intent) return;
    const turnId = intent.id;
    state.submitting = true;
    state.activeTurnId = turnId;
    state.controlTurnId = null;
    state.controlPrompt = '';
    state.externalTurn = false;
    setBusy(true, label);
    createStreamingTurn('', turnId);
    setStreamingProgress(label, 'running');
    addActivity(label + ' · ' + copy.running, '', 'task-action');
    closeSidebar();
    try {
      const result = await sendSubmission('startTask', intent, { ...task, sessionId });
      state.submitting = false;
      updateSendButtonState();
      if (result.replayed && result.status !== 'running' && state.activeTurnId === result.turnId) {
        void finishTurn(result);
      } else {
        void reconcileStatus();
      }
    } catch (error) {
      state.submitting = false;
      setBusy(false, '');
      state.activeTurnId = null;
      state.controlTurnId = null;
      state.controlPrompt = '';
      if (state.streaming) state.streaming.root.remove();
      state.streaming = null;
      state.streamingTurnId = null;
      await renderMessages().catch(() => {});
      showToast(formatActionableError(error.message || String(error)), 'error');
    }
  }

  function confirmSubmissionFromEvent(event) {
    if (event.kind !== 'turn_started' && event.kind !== 'turn_done') return;
    const pending = submissionReceipts.get(event.turnId);
    if (pending && (pending.sessionId || '') === event.sessionId) {
      pending.confirm({ ok: true, turnId: event.turnId, sessionId: event.sessionId,
        status: event.kind === 'turn_started' ? 'running' : event.status, message: event.message });
    }
  }
`;
