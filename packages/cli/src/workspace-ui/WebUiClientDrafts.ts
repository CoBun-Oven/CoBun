import type { WebUiDraftSnapshot } from "../workspace-protocol/Snapshots.js";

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

type Snippets = WebUiDraftSnapshot["snippets"];
type DraftOwner = { scope: string; key: string; target: number };
interface ComposerDraftHost {
  state: {
    busy?: boolean;
    submitting?: boolean;
    pastedSnippets: Snippets;
    status?: {
      composerDraft?: WebUiDraftSnapshot;
      workspaceScope: string;
      workspace: string;
      session?: { draft?: boolean; activeId?: string };
    };
  };
  prompt: Pick<HTMLTextAreaElement, "value" | "dataset">;
  storage(): DraftStorage;
  save(
    content: Pick<WebUiDraftSnapshot, "text" | "snippets" | "revision">,
  ): Promise<{ revision: string }>;
  warn(): void;
  snippets(scope: string): Snippets;
  writeSnippets(scope: string, snippets: Snippets): void;
  attachments(
    previous: string | null,
    next: string,
    published: boolean,
    images?: WebUiDraftSnapshot["images"],
  ): void;
  closePastePreview(): void;
  onRestore(): void;
}

/** Serialize desktop saves, keeping text and pasted snippets bound to the same revision. */
export function createComposerDrafts(
  host: ComposerDraftHost,
  createDrafts: typeof createConversationDrafts,
) {
  const { state, prompt } = host;
  const drafts = createDrafts(host.storage, scheduleDraft);
  let switching = false;
  let pending: DraftOwner | undefined;
  let saving: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let revision = "";
  let target = 0;

  function isCurrent(owner: DraftOwner) {
    return owner.target === target && owner.scope === state.status?.workspaceScope
      && owner.key === drafts.active
      && Boolean(state.status.composerDraft);
  }

  function scheduleDraft() {
    const key = drafts.active;
    if (switching || !key || !state.status?.composerDraft || state.submitting || state.busy) return;
    if (!pending && revision) drafts.write(key + ".unsynced", revision);
    pending = { scope: state.status.workspaceScope, key, target };
    clearTimeout(timer);
    timer = setTimeout(flushComposerDraft, 160);
  }

  async function persist(owner: DraftOwner) {
    try {
      const text = drafts.read(owner.key);
      const receipt = await host.save({ text, snippets: host.snippets(owner.key), revision });
      if (!isCurrent(owner)) return;
      revision = receipt.revision;
      drafts.write(owner.key + ".unsynced", pending && isCurrent(pending) ? revision : "");
    } catch {
      if (isCurrent(owner) && !state.busy) host.warn();
    }
  }

  async function flushComposerDraft() {
    clearTimeout(timer);
    // A submit and a timer may both be waiting for the same write. Recheck the lock
    // after each wake-up so neither returns before a newer queued edit is saved.
    while (saving) await saving;
    const owner = pending;
    pending = undefined;
    if (!owner || !isCurrent(owner)) return;
    saving = persist(owner).finally(() => {
      saving = undefined;
    });
    await saving;
  }

  function activateComposerDraft(
    workspace: string,
    session: string,
    draft = false,
    saved?: WebUiDraftSnapshot,
  ) {
    switching = true;
    try {
      const previous = drafts.active;
      const blank = drafts.key(workspace, "");
      if (saved && previous !== blank) {
        revision = saved.revision;
        const restored = drafts.restore(
          blank,
          revision,
          saved.text,
          saved.snippets.length ? JSON.stringify(saved.snippets) : "",
        );
        if (!restored)
          queueMicrotask(() => {
            if (drafts.active === blank) scheduleDraft();
          });
      }
      const published = !draft && Boolean(
        previous && state.status?.session?.draft
          && state.status.workspace === workspace && state.status.session.activeId === session,
      );
      if (published && previous) {
        const next = drafts.key(workspace, session);
        drafts.write(next, prompt.value);
        drafts.write(previous, "");
        host.writeSnippets(next, state.pastedSnippets);
        drafts.write(previous + ".pasted", "");
        drafts.write(previous + ".unsynced", "");
      }
      const value = drafts.activate(workspace, session, prompt.value, draft);
      const active = drafts.active;
      if (value === undefined || !active) return;
      pending = undefined;
      clearTimeout(timer);
      prompt.dataset.cobunDraftTarget = String(++target);
      host.attachments(previous, active, published, saved?.images);
      host.closePastePreview();
      const snippets = host.snippets(active);
      host.writeSnippets(
        active,
        previous === null ? [...snippets, ...state.pastedSnippets] : snippets,
      );
      // Input received before the first status snapshot was merged while saves
      // were suspended. Mark the merged value dirty before a reload can lose it.
      if (previous === null && draft && saved && prompt.value && value !== saved.text) {
        drafts.write(active + ".unsynced", revision);
        const initial = target;
        queueMicrotask(() => {
          if (initial === target && drafts.read(active + ".unsynced")) scheduleDraft();
        });
      }
      prompt.value = value;
      host.onRestore();
    } finally {
      switching = false;
    }
  }
  return { drafts, activateComposerDraft, flushComposerDraft };
}

export const WEB_UI_CLIENT_DRAFTS_SCRIPT =
  `const { drafts, activateComposerDraft, flushComposerDraft } = (${createComposerDrafts.toString()})({
    state, prompt: elements.prompt, storage: () => localStorage,
    save: json => api("saveDraft", { json }),
    warn: () => showToast(stageCopy("Draft saved in this window only", "草稿仅保存在当前窗口", "草稿僅儲存在目前視窗"), "warning"),
    snippets: key => readPastedSnippets(key),
    writeSnippets: (key, values) => writePastedSnippets(key, values),
    attachments: (...args) => switchAttachmentDraft(...args),
    closePastePreview: () => closePastePreview(),
    onRestore() { autoSizePrompt(); updateSendButtonState(); closeSlashCommands(); },
  }, ${createConversationDrafts.toString()});
  window.addEventListener("pagehide", () => void flushComposerDraft());
`;
