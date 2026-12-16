type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** Keep unsent text with its workspace and chat, including when Safari storage is unavailable. */
export function createConversationDrafts(storage: () => DraftStorage, changed?: () => void) {
  const prefix = "cobun.webui.draft.";
  const fallback = new Map<string, string>();
  let active: string | null = null;

  function key(workspace: string, session: string): string {
    return prefix + JSON.stringify([workspace, session]);
  }

  function read(scope: string): string {
    if (fallback.has(scope)) return fallback.get(scope)!;
    try {
      return storage().getItem(scope) || "";
    } catch {
      return "";
    }
  }

  function write(scope: string, value: string): void {
    try {
      if (value) storage().setItem(scope, value);
      else storage().removeItem(scope);
      fallback.delete(scope);
    } catch {
      fallback.set(scope, value);
    }
    if (active && (scope === active || scope === active + ".pasted")) changed?.();
  }

  return {
    get active() {
      return active;
    },
    key,
    read,
    write,
    // Only retry unsynced input if the desktop still has the original revision.
    restore(scope: string, revision: string, text: string, snippets: string) {
      const marker = scope + ".unsynced";
      if (
        revision && read(marker) === revision
        && (read(scope) !== text || read(scope + ".pasted") !== snippets)
      ) return false;
      write(scope, text);
      write(scope + ".pasted", snippets);
      write(marker, "");
      return true;
    },
    save(value: string) {
      if (active !== null) write(active, value);
    },
    recover(scope: string, original: string, currentInput: string): string | undefined {
      const current = active === scope ? currentInput : read(scope);
      const recovered = current && current !== original ? original + "\n\n" + current : original;
      write(scope, recovered);
      return active === scope ? recovered : undefined;
    },
    activate(workspace: string, session: string, input: string, draft = false): string | undefined {
      // A new worker has its own turn identity. Unsent work belongs to the project.
      const next = key(workspace, draft ? "" : session);
      if (active === next) return;
      const first = active === null;
      active = next;
      const saved = read(next);
      const value = first ? [...new Set([saved, input].filter(Boolean))].join("\n\n") : saved;
      if (first && input) write(next, value);
      return value;
    },
  };
}

/** Bind draft ownership only after the authenticated status identifies a workspace and chat. */
export const WEB_UI_CLIENT_DRAFTS_SCRIPT = String
  .raw`  let changingComposer = false;
  let draftTimer, pendingDraft, writingDraft, savedRevision;
  const drafts = (${createConversationDrafts.toString()})(() => localStorage, scheduleDraft);
  function scheduleDraft() {
    if (changingComposer || !state.status?.composerDraft || state.submitting || state.busy) return;
    if (!pendingDraft && savedRevision) drafts.write(drafts.active + '.unsynced', savedRevision);
    pendingDraft = { scope: state.status.workspaceScope, key: drafts.active };
    clearTimeout(draftTimer);
    draftTimer = setTimeout(flushComposerDraft, 160);
  }
  async function flushComposerDraft() {
    clearTimeout(draftTimer);
    if (writingDraft) await writingDraft;
    const pending = pendingDraft;
    pendingDraft = undefined;
    if (!pending || pending.scope !== state.status?.workspaceScope ||
      pending.key !== drafts.active || !state.status?.composerDraft) return;
    const json = { text: drafts.read(pending.key), snippets: readPastedSnippets(pending.key), revision: savedRevision };
    writingDraft = api('saveDraft', { json }).then(receipt => {
      if (pending.scope !== state.status?.workspaceScope || pending.key !== drafts.active) return;
      savedRevision = receipt.revision;
      drafts.write(pending.key + '.unsynced', pendingDraft && savedRevision || '');
    }).catch(() => {
      if (pending.scope === state.status?.workspaceScope && !state.busy)
        showToast(stageCopy('Draft saved in this window only', '草稿仅保存在当前窗口', '草稿僅儲存在目前視窗'), 'warning');
    }).finally(() => { writingDraft = undefined; });
    await writingDraft;
  }
  window.addEventListener('pagehide', () => void flushComposerDraft());
  let draftRevision = 0;
  function activateComposerDraft(workspace, session, draft, saved) {
    changingComposer = true;
    try {
      bindComposerDraft(workspace, session, draft, saved);
    } finally {
      changingComposer = false;
    }
  }
  function bindComposerDraft(workspace, session, draft, saved) {
    const previousScope = drafts.active;
    const blank = drafts.key(workspace, '');
    if (saved && previousScope !== blank) {
      savedRevision = saved.revision;
      const restored = drafts.restore(blank, saved.revision, saved.text,
        saved.snippets.length ? JSON.stringify(saved.snippets) : '');
      if (!restored) queueMicrotask(() => {
        if (drafts.active === blank) scheduleDraft();
      });
    }
    const published = !draft && state.status?.session?.draft &&
      state.status.workspace === workspace && state.status.session.activeId === session;
    if (published) {
      const next = drafts.key(workspace, session);
      drafts.write(next, elements.prompt.value);
      drafts.write(previousScope, '');
      writePastedSnippets(next, state.pastedSnippets);
      drafts.write(previousScope + '.pasted', '');
      drafts.write(previousScope + '.unsynced', '');
    }
    const value = drafts.activate(workspace, session, elements.prompt.value, draft);
    if (value !== undefined) {
      elements.prompt.dataset.cobunDraftTarget = String(++draftRevision);
      switchAttachmentDraft(previousScope, drafts.active, published, saved?.images);
      closePastePreview();
      writePastedSnippets(drafts.active, previousScope === null
        ? [...readPastedSnippets(drafts.active), ...state.pastedSnippets]
        : readPastedSnippets(drafts.active));
      elements.prompt.value = value;
      autoSizePrompt();
      updateSendButtonState();
      closeSlashCommands();
    }
  }
`;
