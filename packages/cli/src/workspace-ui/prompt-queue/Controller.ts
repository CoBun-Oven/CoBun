import type { WebUiQueuedInputSnapshot as Item } from "../../workspace-protocol/Snapshots.js";
import type { onShortcutKeydown } from "../WebUiClientFoundation.js";
import type { WorkspaceApi } from "../WebUiClientTransport.js";

type Action = "edit" | "move-up" | "move-down" | "steer" | "remove";
interface Draft {
  value: string;
  original: string;
  revision?: string;
}

interface QueueRuntime {
  state: {
    status?: {
      session?: {
        activeId: string;
        recovery?: { sessionId: string; recoveryCount: number; recoveredAt: string };
      };
      workspace?: string;
      queueEditor?: boolean;
      queueRevision?: string;
    };
    activeTurnId?: string | null;
    busy: boolean;
    ready: boolean;
    sessionChanging: boolean;
    promptQueue: Item[];
  };
  copy: Record<
    | "removeQueued"
    | "queueActions"
    | "editQueued"
    | "saveQueued"
    | "cancelQueueEdit"
    | "moveQueuedEarlier"
    | "moveQueuedLater"
    | "steerQueued"
    | "attachmentAdded",
    string
  >;
  elements: {
    promptQueue: HTMLDetailsElement;
    promptQueueList: HTMLElement;
    clearQueueButton: HTMLButtonElement;
    prompt: HTMLTextAreaElement;
  };
  icons: Record<Action | "attachment", string>;
  api: WorkspaceApi;
  onShortcutKeydown: typeof onShortcutKeydown;
  loadStatus(): Promise<void>;
  failure(message: string): void;
}

/** Each queue owns its editing state. A status poll must not recreate a live input or its undo stack. */
export function bindPromptQueue(runtime: QueueRuntime) {
  const { state, copy, icons, elements, api, onShortcutKeydown, loadStatus, failure } = runtime;
  const { promptQueue: queue, promptQueueList: list, clearQueueButton: clear } = elements;
  const count = queue.querySelector<HTMLElement>("#queueCount")!;
  const drafts = new Map<string, Draft>();
  const rows = new Map<string, HTMLDivElement>();
  let owner = "", generation = 0, reading = 0, editing = "", writing = false;
  let lastRecovery = "";
  function session() {
    return state.status?.session?.activeId;
  }
  function boundary() {
    return JSON.stringify([state.status?.workspace, session()]);
  }
  function current(epoch: number) {
    return epoch === generation && owner === boundary() && !state.sessionChanging;
  }
  function notify(error: unknown) {
    failure(error instanceof Error ? error.message : String(error));
  }
  function changeInputQueue(action: object) {
    return api("inputQueue", { json: { ...action, sessionId: session() || undefined } });
  }

  function button(action: string, id: string, label: string, icon?: string) {
    const node = document.createElement("button");
    node.type = "button";
    node.dataset.queueAction = action;
    node.dataset.queueId = id;
    if (icon) {
      // The markup is exclusively from the static WebUiIcon set.
      node.innerHTML = icon;
      node.setAttribute("aria-label", label);
    } else node.textContent = label;
    return node;
  }
  function rowFor(id: string, draft?: Draft) {
    const row = document.createElement("div");
    row.className = "prompt-queue-row";
    row.dataset.queueId = id;
    const number = document.createElement("span");
    number.className = "prompt-queue-number";
    row.append(number);
    const actions = document.createElement("div");
    if (draft) {
      row.classList.add("is-editing");
      const editor = document.createElement("textarea");
      editor.className = "prompt-queue-editor";
      editor.dataset.queueEditor = id;
      editor.value = draft.value;
      editor.maxLength = 100000;
      editor.rows = 2;
      editor.setAttribute("aria-label", copy.editQueued);
      editor.addEventListener("input", () => {
        draft.value = editor.value;
      });
      row.append(editor);
      actions.className = "prompt-queue-edit-actions";
      actions.append(
        button("save", id, copy.saveQueued),
        button("cancel-edit", id, copy.cancelQueueEdit),
      );
    } else {
      const label = document.createElement("span");
      label.className = "prompt-queue-text";
      row.append(label);
      actions.className = "prompt-queue-actions";
      actions.setAttribute("role", "group");
      actions.setAttribute("aria-label", copy.queueActions);
      actions.append(
        button("edit", id, copy.editQueued, icons.edit),
        button("move-up", id, copy.moveQueuedEarlier, icons["move-up"]),
        button("move-down", id, copy.moveQueuedLater, icons["move-down"]),
        button("steer", id, copy.steerQueued, icons.steer),
        button("remove", id, copy.removeQueued, icons.remove),
      );
    }
    row.append(actions);
    return row;
  }
  function refreshRow(row: HTMLDivElement, item: Item, index: number) {
    const number = row.firstElementChild!;
    if (number.textContent !== String(index + 1)) number.textContent = String(index + 1);
    const label = row.querySelector(".prompt-queue-text");
    if (label) {
      const old = label.firstChild;
      if (old?.nodeValue !== item.text) {
        if (old) old.nodeValue = item.text;
        else label.append(document.createTextNode(item.text));
      }
      const metadata = item.mode + ":" + item.attachmentCount;
      if (row.dataset.meta !== metadata) {
        row.dataset.meta = metadata;
        label.querySelectorAll("span").forEach(node => node.remove());
        const badge = (name: "attachment" | "steer", description: string, n?: number) => {
          const node = document.createElement("span");
          node.className = "queue-indicator";
          node.setAttribute("aria-label", description);
          node.innerHTML = icons[name];
          if (n) node.append(String(n));
          label.append(node);
        };
        if (item.attachmentCount) badge("attachment", copy.attachmentAdded, item.attachmentCount);
        if (item.mode === "steer") badge("steer", copy.steerQueued);
      }
    }
    const area = row.querySelector("textarea");
    if (area) area.readOnly = writing;
    for (const control of row.querySelectorAll("button")) {
      const action = control.dataset.queueAction;
      const steering = action === "steer";
      control.hidden = steering && (item.mode === "steer" || !state.busy);
      control.disabled = writing || !state.ready || !!state.sessionChanging
        || (action === "move-up" && index === 0)
        || (action === "move-down" && index === state.promptQueue.length - 1);
    }
  }
  function renderPromptQueue() {
    const next = boundary();
    if (next !== owner) {
      generation++;
      reading++;
      owner = next;
      editing = "";
      writing = false;
      drafts.clear();
      rows.clear();
      list.replaceChildren();
      queue.open = false;
    }
    const items = state.promptQueue;
    const ids = new Set(items.map(item => item.id));
    queue.hidden = !items.length;
    queue.classList.toggle("is-single", items.length === 1);
    if (!items.length) queue.open = false;
    const recovery = state.status?.session?.recovery;
    if (recovery && recovery.sessionId === session()) {
      const key = JSON.stringify([owner, recovery.recoveredAt, recovery.recoveryCount]);
      // Only surface messages present at recovery. Polls and new follow-ups respect manual collapse.
      if (key !== lastRecovery && items.length && !state.busy) queue.open = true;
      lastRecovery = key;
    }
    count.textContent = String(items.length);
    clear.disabled = writing || !state.ready || !!state.sessionChanging;
    if (!ids.has(editing)) editing = "";
    for (const [id, row] of rows)
      if (!ids.has(id)) {
        row.remove();
        rows.delete(id);
        drafts.delete(id);
      }
    const focused = document.activeElement;
    for (const [index, item] of items.entries()) {
      let row = rows.get(item.id);
      const draft = item.id === editing ? drafts.get(item.id) : undefined;
      if (!row || row.classList.contains("is-editing") !== Boolean(draft)) {
        const replacement = rowFor(item.id, draft);
        row?.replaceWith(replacement);
        rows.set(item.id, replacement);
        row = replacement;
      }
      refreshRow(row, item, index);
      if (list.children[index] !== row) list.insertBefore(row, list.children[index] ?? null);
    }
    if (
      focused instanceof HTMLTextAreaElement && list.contains(focused)
      && document.activeElement !== focused
    )
      focused.focus({ preventScroll: true });
  }

  function focusEdit(id: string) {
    const target = rows.get(id)?.querySelector<HTMLButtonElement>('[data-queue-action="edit"]');
    if (target && queue.open) target.focus();
    else if (queue.hidden) elements.prompt.focus();
    else queue.querySelector("summary")?.focus();
  }
  function cancelEdit(id: string) {
    if (writing || editing !== id) return;
    reading++;
    drafts.delete(id);
    editing = "";
    renderPromptQueue();
    focusEdit(id);
  }
  async function openQueueEditor(id: string) {
    const epoch = generation, serial = ++reading, sessionId = session();
    const item = state.promptQueue.find(entry => entry.id === id);
    if (!item) return;
    try {
      const service = state.status?.queueEditor;
      let draft = drafts.get(id);
      if (!draft || draft.value === draft.original) {
        const detail = service
          ? await changeInputQueue({ action: "read", inputId: id })
          : { prompt: item.text, inputId: id, sessionId, revision: undefined };
        if (!current(epoch) || serial !== reading || !queue.open || !rows.has(id)) return;
        if (
          detail.inputId !== id || detail.sessionId !== sessionId
          || typeof detail.prompt !== "string"
          || (service
            && (typeof detail.revision !== "string" || !/^[a-f0-9]{64}$/.test(detail.revision)))
        )
          throw new Error("CoBun returned an invalid queued message.");
        draft = {
          value: detail.prompt,
          original: detail.prompt,
          revision: typeof detail.revision === "string" ? detail.revision : undefined,
        };
        drafts.set(id, draft);
      }
      editing = id;
      renderPromptQueue();
      const editor = rows.get(id)?.querySelector("textarea");
      if (editor) {
        editor.focus({ preventScroll: true });
        rows.get(id)?.scrollIntoView({ block: "nearest" });
        editor.setSelectionRange(editor.value.length, editor.value.length);
      }
    } catch (error) {
      if (current(epoch) && serial === reading) notify(error);
    }
  }
  async function write(action: object, savedId?: string) {
    if (writing || !state.ready || !current(generation)) return;
    const epoch = generation;
    writing = true;
    reading++;
    renderPromptQueue();
    try {
      await changeInputQueue({
        ...action,
        // A text save already has its own edit revision. Other rows can change independently.
        expectedQueueRevision: savedId ? undefined : state.status?.queueRevision,
      });
      if (!current(epoch)) return;
      if (savedId) {
        drafts.delete(savedId);
        if (editing === savedId) editing = "";
      }
      await loadStatus();
    } catch (error) {
      if (current(epoch)) {
        notify(error);
        if (error instanceof Error && "status" in error && error.status === 409) {
          await loadStatus().catch(() => {});
        }
      }
    } finally {
      if (epoch === generation) {
        writing = false;
        renderPromptQueue();
        if (
          savedId && !editing && current(epoch) && queue.open
          && (document.activeElement === document.body || list.contains(document.activeElement))
        ) focusEdit(savedId);
      }
    }
  }
  function updateQueuedPrompt(inputId: string, patch: object, saved = false) {
    return write({ action: "update", inputId, ...patch }, saved ? inputId : undefined);
  }
  function moveQueuedPrompt(inputId: string, direction: "up" | "down") {
    return write({ action: "move", inputId, direction });
  }
  function save(id: string) {
    const draft = drafts.get(id);
    if (!draft || id !== editing) return;
    const prompt = draft.value.trim();
    if (!prompt) {
      rows.get(id)?.querySelector("textarea")?.focus();
      return;
    }
    void updateQueuedPrompt(id, { prompt, expectedTextRevision: draft.revision }, true);
  }
  queue.addEventListener("toggle", () => {
    if (!queue.open) reading++;
  });
  clear.addEventListener("click", () => void write({ action: "clear" }));
  list.addEventListener("click", event => {
    const control = event.target instanceof Element
      ? event.target.closest<HTMLButtonElement>("button[data-queue-action]")
      : null;
    const id = control?.dataset.queueId;
    if (!control || !id || control.disabled || !list.contains(control) || !current(generation))
      return;
    switch (control.dataset.queueAction) {
      case "edit":
        void openQueueEditor(id);
        break;
      case "cancel-edit":
        cancelEdit(id);
        break;
      case "save":
        save(id);
        break;
      case "move-up":
        void moveQueuedPrompt(id, "up");
        break;
      case "move-down":
        void moveQueuedPrompt(id, "down");
        break;
      case "steer":
        if (!state.activeTurnId) {
          notify("The active turn changed. Your instruction was not inserted.");
          break;
        }
        void updateQueuedPrompt(id, { mode: "steer", expectedTurnId: state.activeTurnId });
        break;
      case "remove":
        void write({ action: "remove", inputId: id });
        break;
    }
  });
  onShortcutKeydown(list, event => {
    const id = event.target instanceof HTMLTextAreaElement
      ? event.target.dataset.queueEditor
      : undefined;
    if (!id) return;
    if (event.key === "Escape") {
      event.preventDefault();
      cancelEdit(id);
    } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      save(id);
    }
  });
  let lastReady = false;
  function syncQueueAvailability() {
    const ready = state.ready && !state.sessionChanging;
    if (lastReady === ready) return;
    lastReady = ready;
    if (state.promptQueue.length) renderPromptQueue();
  }
  return { renderPromptQueue, changeInputQueue, syncQueueAvailability };
}
