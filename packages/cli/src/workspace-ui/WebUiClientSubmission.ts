import { taskFromDataset, taskIdentity } from "../workspace-protocol/TaskActions.js";
import type { WebUiDraftSnapshot } from "../workspace-protocol/Snapshots.js";
import type { BrowserAttachment } from "./WebUiClientAttachments.js";
import type { createConversationDrafts } from "./WebUiClientDrafts.js";
import { createTurnIntents, createTurnSender, type TurnIntent } from "./WebUiClientTurnIntents.js";

type Snippets = WebUiDraftSnapshot["snippets"];
type SubmissionOptions = {
  replay?: { position: number; reply: string; question: string };
  snippets?: Snippets;
  restoreDraft?: string;
  attachmentIds?: string[];
};

/** These commands run entirely in the workspace, even when no model account is connected. */
export function localComposerAction(text: string, mode?: string) {
  const value = text.trim();
  if (mode === "task" && /^\/diff$/i.test(value)) return { action: "diff" } as const;
  if (/^\/export(?:\s+(?:md|markdown))?$/i.test(value)) return { action: "export" } as const;
  const fork = value.match(/^\/fork(?:\s+(.*))?$/i);
  if (fork) return { action: "fork", title: fork[1]?.trim() || undefined } as const;
}

interface SubmissionHost {
  localAction: typeof localComposerAction;
  prompt: HTMLTextAreaElement;
  state: {
    status?: { session?: { activeId?: string }; workspaceScope?: string; queueReceipts?: boolean };
    busy: boolean;
    ready: boolean;
    sessionChanging: boolean;
    projectLaunchPending: boolean;
    submitting: boolean;
    settingsPromise?: Promise<unknown>;
    attachments: BrowserAttachment[];
    activeTurnId: string | null;
    controlTurnId: string | null;
    controlPrompt: string;
    externalTurn: boolean;
    streaming: { root: HTMLElement } | null;
    streamingTurnId: string | null;
  };
  drafts: ReturnType<typeof createConversationDrafts>;
  copy: Record<"waitForConnection" | "settingsSaving" | "thinking" | "running" | "working", string>;
  prepareTurnIntent: ReturnType<typeof createTurnIntents>;
  send: ReturnType<typeof createTurnSender>["send"];
  taskFromDataset: typeof taskFromDataset;
  taskIdentity: typeof taskIdentity;
  uploadingImages(): boolean;
  flushComposerDraft(): Promise<void>;
  resolvePendingQueue(
    value: string,
    composer: { rawText: string; snippets: Snippets },
  ): Promise<boolean>;
  closeSlashCommands(): void;
  autoSizePrompt(): void;
  updateSendButtonState(): void;
  setWorkbench(tab: "changes", expand: boolean): void;
  exportConversationMarkdown(): void;
  updateSession(action: { action: "fork"; title?: string }): Promise<unknown>;
  showToast(text: string, kind: "warning" | "error"): void;
  setBusy(busy: boolean, label: string): void;
  needsConnectionFor(text: string): boolean;
  openPicker(): void;
  closeContextPicker(options: { skipRestore: boolean }): void;
  isControlCommand(text: string): boolean;
  upsertControlTurn(id: string, text: string, kind: "running" | "failed", reveal: boolean): void;
  addActivity(text: string, detail: string, key: string): void;
  createStreamingTurn(text: string, id: string): void;
  setStreamingProgress(text: string, status: string): void;
  changeSubmittedSnippets(scope: string | null, snippets: Snippets, restore?: boolean): void;
  setComposerExpanded(expanded: boolean): void;
  closeSidebar(): void;
  consumeAttachments(ids: string[], attachments: BrowserAttachment[]): void;
  finishTurn(result: Record<string, unknown>): Promise<void>;
  reconcileStatus(): void;
  renderMessages(): Promise<unknown>;
  formatActionableError(message: string): string;
}

/** Bind a submission to the initiating workspace, conversation and composer before the first await. */
function createSubmissions(host: SubmissionHost) {
  const { prompt, state, drafts, copy } = host;
  let preparing = false;
  const session = () => state.status?.session?.activeId || undefined;
  const blocked = () =>
    state.busy || state.sessionChanging || state.projectLaunchPending || state.submitting;
  function capture() {
    const workspace = state.status?.workspaceScope;
    const sessionId = session();
    const scope = drafts.active;
    const current = () =>
      sessionId === session() && state.status?.workspaceScope === workspace
      && drafts.active === scope;
    return { sessionId, scope, current };
  }

  async function prepare(
    owner: ReturnType<typeof capture>,
    identity: readonly unknown[],
    chatText?: string,
  ) {
    if (preparing || blocked() || !owner.current()) return;
    if (!state.ready) {
      host.showToast(copy.waitForConnection, "warning");
      if (chatText) prompt.focus();
      return;
    }
    preparing = true;
    try {
      if (state.settingsPromise) {
        host.setBusy(true, copy.settingsSaving);
        try {
          await state.settingsPromise;
        } catch {
          if (owner.current() && chatText) prompt.focus();
          return;
        } finally {
          if (owner.current() && !state.activeTurnId) host.setBusy(false, "");
        }
      }
      if (!owner.current() || blocked() || !state.ready || host.uploadingImages()) return;
      if (chatText && host.needsConnectionFor(chatText)) {
        host.openPicker();
        return;
      }
      await host.flushComposerDraft();
      if (!owner.current() || blocked()) return;
      const intent = await host.prepareTurnIntent(owner.scope || "", [
        owner.sessionId || "",
        ...identity,
      ]);
      if (!state.ready || blocked() || !owner.current() || host.uploadingImages()) {
        if (!intent.retry) intent.clear();
        return;
      }
      return intent;
    } finally {
      preparing = false;
    }
  }

  function begin(intent: TurnIntent, label: string, control = "") {
    state.submitting = true;
    state.activeTurnId = intent.id;
    state.controlTurnId = control ? intent.id : null;
    state.controlPrompt = control;
    state.externalTurn = false;
    host.setBusy(true, label);
  }

  function acknowledge(intent: TurnIntent, result: Record<string, unknown>) {
    if (state.activeTurnId && state.activeTurnId !== intent.id) return;
    state.submitting = false;
    host.updateSendButtonState();
    if (result.replayed && result.status !== "running" && state.activeTurnId === result.turnId) {
      void host.finishTurn(result);
    } else {
      host.reconcileStatus();
    }
  }

  function reset() {
    state.submitting = false;
    host.setBusy(false, "");
    state.activeTurnId = null;
    state.controlTurnId = null;
    state.controlPrompt = "";
  }

  async function report(error: unknown, current: () => boolean) {
    await host.renderMessages().catch(() => {});
    if (current())
      host.showToast(
        host.formatActionableError(error instanceof Error ? error.message : String(error)),
        "error",
      );
  }

  function clearCommand() {
    host.closeSlashCommands();
    prompt.value = "";
    drafts.save("");
    host.autoSizePrompt();
    host.updateSendButtonState();
  }

  async function submitTurn(text: string, options?: SubmissionOptions) {
    const value = String(text || "").trim();
    if (!value || preparing || blocked() || host.uploadingImages()) return;
    const owner = capture();
    const { scope, sessionId } = owner;
    const previousDraft = prompt.value;
    if (
      options?.snippets && state.status?.queueReceipts
      && await host.resolvePendingQueue(value, {
        rawText: previousDraft,
        snippets: options.snippets,
      })
    ) return;
    if (!owner.current() || blocked()) return;
    const action = host.localAction(value, document.body.dataset.mode);
    if (action) {
      clearCommand();
      if (action.action === "diff") host.setWorkbench("changes", false);
      else if (action.action === "export") host.exportConversationMarkdown();
      else await host.updateSession(action);
      return;
    }

    const snippets = options?.snippets || [];
    const preserveDraft = typeof options?.restoreDraft === "string";
    const attachments = state.attachments;
    const ids = options?.attachmentIds?.slice(0, 4)
      ?? (preserveDraft ? [] : attachments.map(item => item.id));
    const replay = options?.replay;
    const intent = await prepare(owner, ["chat", value, ids, ...(replay ? [replay] : [])], value);
    if (!intent) return;
    host.closeContextPicker({ skipRestore: true });
    host.closeSlashCommands();
    const control = host.isControlCommand(value);
    begin(intent, copy.thinking, control ? value : "");
    if (control) {
      host.upsertControlTurn(intent.id, value, "running", true);
      host.addActivity(value + " · " + copy.running, "", "control");
    } else {
      host.createStreamingTurn(value, intent.id);
    }
    if (!preserveDraft) {
      host.changeSubmittedSnippets(scope, snippets);
      if (options?.snippets) host.setComposerExpanded(false);
      if (prompt.value === previousDraft) {
        prompt.value = "";
        drafts.save("");
      }
      host.autoSizePrompt();
      host.updateSendButtonState();
    }
    host.closeSidebar();
    try {
      const result = await host.send(intent, {
        prompt: value,
        sessionId,
        attachmentIds: ids,
        ...(replay ? { replay } : {}),
      });
      host.consumeAttachments(ids, attachments);
      acknowledge(intent, result);
      return intent.id;
    } catch (error) {
      const current = state.activeTurnId === intent.id && owner.current();
      if (current) {
        reset();
        if (control) host.upsertControlTurn(intent.id, value, "failed", false);
      }
      if (!preserveDraft) host.changeSubmittedSnippets(scope, snippets, true);
      if (!preserveDraft && scope && (previousDraft || !snippets.length)) {
        const recovered = drafts.recover(scope, previousDraft || value, prompt.value);
        if (recovered !== undefined) {
          prompt.value = recovered;
          host.autoSizePrompt();
          host.updateSendButtonState();
        }
      }
      if (current) await report(error, owner.current);
    }
  }

  async function startTaskAction(button: { dataset: DOMStringMap }) {
    const task = button && host.taskFromDataset(button.dataset);
    if (!task) return;
    const owner = capture();
    const label = button.dataset.taskLabel || copy.working;
    const intent = await prepare(owner, host.taskIdentity(task));
    if (!intent) return;
    begin(intent, label);
    host.createStreamingTurn("", intent.id);
    host.setStreamingProgress(label, "running");
    host.addActivity(label + " · " + copy.running, "", "task-action");
    host.closeSidebar();
    try {
      acknowledge(intent, await host.send(intent, { ...task, sessionId: owner.sessionId }));
    } catch (error) {
      if (state.activeTurnId !== intent.id || !owner.current()) return;
      reset();
      state.streaming?.root.remove();
      state.streaming = null;
      state.streamingTurnId = null;
      await report(error, owner.current);
    }
  }

  return { submitTurn, startTaskAction };
}

export const WEB_UI_CLIENT_SUBMISSION_SCRIPT =
  `const prepareTurnIntent = (${createTurnIntents.toString()})(() => sessionStorage, crypto);
  const localComposerAction = ${localComposerAction.toString()};
  const { send: sendTurn, confirmSubmissionFromEvent } = (${createTurnSender.toString()})(api);
  const { submitTurn, startTaskAction } = (${createSubmissions.toString()})({
    prompt: elements.prompt, state, drafts, copy, prepareTurnIntent, send: sendTurn, localAction: localComposerAction,
    taskFromDataset: ${taskFromDataset.toString()}, taskIdentity: ${taskIdentity.toString()},
    uploadingImages, flushComposerDraft, resolvePendingQueue, closeSlashCommands,
    autoSizePrompt, updateSendButtonState, setWorkbench, exportConversationMarkdown, updateSession,
    showToast, setBusy, needsConnectionFor, openPicker: () => modelPicker.open(), closeContextPicker,
    isControlCommand, upsertControlTurn, addActivity, createStreamingTurn, setStreamingProgress,
    changeSubmittedSnippets: (...args) => changeSubmittedSnippets(...args),
    setComposerExpanded: expanded => setComposerExpanded(expanded),
    closeSidebar, consumeAttachments, finishTurn, reconcileStatus, renderMessages, formatActionableError,
  });
`;
