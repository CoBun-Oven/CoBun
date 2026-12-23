import { describe, expect, it } from "../../../../../scripts/testing/support.mjs";
import { createUserMessageEditor } from "./UserMessageEditor.js";

type Listener = (event: {
  key?: string;
  isComposing?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  preventDefault: () => void;
}) => void | Promise<void>;

interface FakeElement {
  tagName: string;
  className: string;
  type: string;
  textContent: string;
  title: string;
  innerHTML: string;
  value: string;
  rows: number;
  disabled: boolean;
  isConnected: boolean;
  focused: boolean;
  scrollHeight: number;
  style: { height: string };
  children: FakeElement[];
  classList: {
    add: (name: string) => void;
    remove: (name: string) => void;
    contains: (name: string) => boolean;
  };
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | undefined;
  append: (...nodes: FakeElement[]) => void;
  remove: () => void;
  focus: () => void;
  setSelectionRange: () => void;
  addEventListener: (name: string, fn: Listener) => void;
  click: () => void;
  requestSubmit: () => void;
  trigger: (name: string, ev?: Partial<Parameters<Listener>[0]>) => void | Promise<void>;
  querySelectorAll: () => FakeElement[];
}

function makeElement(tag: string): FakeElement {
  const listeners = new Map<string, Listener>();
  const children: FakeElement[] = [];
  const classes = new Set<string>();
  const attrs = new Map<string, string>();
  const el: FakeElement = {
    tagName: tag.toUpperCase(),
    className: "",
    type: "",
    textContent: "",
    title: "",
    innerHTML: "",
    value: "",
    rows: 0,
    disabled: false,
    isConnected: true,
    focused: false,
    scrollHeight: 40,
    style: { height: "" },
    children,
    classList: {
      add: (name: string) => {
        classes.add(name);
      },
      remove: (name: string) => {
        classes.delete(name);
      },
      contains: (name: string) => classes.has(name),
    },
    setAttribute: (k: string, v: string) => {
      attrs.set(k, v);
    },
    getAttribute: (k: string) => attrs.get(k),
    append: (...nodes: FakeElement[]) => {
      children.push(...nodes);
    },
    remove: () => {
      el.isConnected = false;
    },
    focus: () => {
      el.focused = true;
    },
    setSelectionRange: () => {},
    addEventListener: (name: string, fn: Listener) => {
      listeners.set(name, fn);
    },
    click: () => {
      void listeners.get("click")?.({ preventDefault() {} });
    },
    requestSubmit: () => {
      void listeners.get("submit")?.({ preventDefault() {} });
    },
    trigger: (name: string, ev: Partial<Parameters<Listener>[0]> = {}) =>
      listeners.get(name)?.({ preventDefault() {}, ...ev }),
    querySelectorAll: () => [],
  };
  return el;
}

describe("user message inline editor", () => {
  it("forks before historyIndex > 0 and submits revised prompt", async () => {
    const prevDoc = globalThis.document;
    globalThis.document = {
      createElement: (tag: string) => makeElement(tag),
    } as unknown as Document;
    try {
      const updates: Array<{ action: string; upToMessageIndex?: number }> = [];
      const turns: Array<{ text: string; restoreDraft: string }> = [];
      const toasts: string[] = [];
      const messagesEl = makeElement("div");
      const promptEl = makeElement("textarea");
      promptEl.value = "keep draft";

      const appendEditAction = createUserMessageEditor({
        messagesEl: messagesEl as unknown as HTMLElement,
        promptEl: promptEl as unknown as HTMLTextAreaElement,
        editIconHtml: "<svg/>",
        isBusy: () => false,
        copy: { editResend: "Edit", editCancel: "Cancel", regenerate: "Regenerate" },
        updateSession: async action => {
          updates.push(action);
          return true;
        },
        submitTurn: (text, opts) => {
          turns.push({ text, restoreDraft: opts.restoreDraft });
        },
        showToast: msg => toasts.push(msg),
        formatError: msg => msg,
      });

      const content = makeElement("div");
      const root = makeElement("article");
      appendEditAction(
        content as unknown as HTMLElement,
        root as unknown as HTMLElement,
        { historyIndex: 2 },
        "original prompt",
      );

      const editBtn = content.children[0]!;
      editBtn.click();
      expect(root.classList.contains("is-editing")).toBe(true);

      const form = content.children[1]!;
      const textarea = form.children[0]!;
      expect(textarea.value).toBe("original prompt");
      textarea.value = "updated prompt";
      await form.trigger("submit");

      expect(updates).toEqual([{ action: "fork", upToMessageIndex: 1 }]);
      expect(turns).toEqual([{ text: "updated prompt", restoreDraft: "keep draft" }]);
      expect(root.classList.contains("is-editing")).toBe(false);
      expect(toasts).toEqual([]);
    } finally {
      globalThis.document = prevDoc;
    }
  });

  it("starts a new session when editing historyIndex 0 and cancels cleanly on Escape", async () => {
    const prevDoc = globalThis.document;
    globalThis.document = {
      createElement: (tag: string) => makeElement(tag),
    } as unknown as Document;
    try {
      const updates: Array<{ action: string }> = [];
      const turns: string[] = [];
      const appendEditAction = createUserMessageEditor({
        messagesEl: makeElement("div") as unknown as HTMLElement,
        promptEl: makeElement("textarea") as unknown as HTMLTextAreaElement,
        editIconHtml: "<svg/>",
        isBusy: () => false,
        copy: { editResend: "Edit", editCancel: "Cancel", regenerate: "Regenerate" },
        updateSession: async action => {
          updates.push(action);
          return true;
        },
        submitTurn: text => {
          turns.push(text);
        },
        showToast: () => {},
        formatError: msg => msg,
      });

      const content = makeElement("div");
      const root = makeElement("article");
      appendEditAction(
        content as unknown as HTMLElement,
        root as unknown as HTMLElement,
        { historyIndex: 0 },
        "first turn",
      );

      const editBtn = content.children[0]!;
      editBtn.click();
      const firstForm = content.children[1]!;
      firstForm.children[0]!.trigger("keydown", { key: "Escape" });
      expect(root.classList.contains("is-editing")).toBe(false);
      expect(editBtn.focused).toBe(true);

      editBtn.click();
      const secondForm = content.children[2]!;
      secondForm.children[0]!.value = "revised first turn";
      await secondForm.trigger("submit");
      expect(updates).toEqual([{ action: "new" }]);
      expect(turns).toEqual(["revised first turn"]);
    } finally {
      globalThis.document = prevDoc;
    }
  });
});
