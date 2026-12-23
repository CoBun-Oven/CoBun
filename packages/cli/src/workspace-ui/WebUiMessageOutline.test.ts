import { runInNewContext } from "node:vm";
import { describe, expect, it, mockTools as vi } from "../../../../scripts/testing/support.mjs";
import { bindMessageOutline } from "./WebUiMessageOutline.js";

class MockNode {
  tagName: string;
  id = "";
  className = "";
  hidden = false;
  textContent = "";
  dir = "";
  type = "";
  isConnected = true;
  clientHeight = 600;
  scrollHeight = 1400;
  scrollTop = 0;
  offsetHeight = 40;
  dataset: Record<string, string> = {};
  children: MockNode[] = [];
  parentElement: MockNode | null = null;
  attributes = new Map<string, string>();
  classes = new Set<string>();
  events = new Map<string, Array<(event: unknown) => void>>();
  style: Record<string, string> = {};
  rect = { top: 0, bottom: 120, left: 0, right: 400, width: 400, height: 120 };

  constructor(tagName: string) {
    this.tagName = tagName.toLowerCase();
  }

  classList = {
    add: (...keys: string[]) => keys.forEach(key => this.classes.add(key)),
    remove: (...keys: string[]) => keys.forEach(key => this.classes.delete(key)),
    toggle: (key: string, force?: boolean) => {
      if (force === undefined) {
        if (this.classes.has(key)) this.classes.delete(key);
        else this.classes.add(key);
        return this.classes.has(key);
      }
      if (force) this.classes.add(key);
      else this.classes.delete(key);
      return force;
    },
    contains: (key: string) => this.classes.has(key),
  };

  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }

  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }

  append(...nodes: MockNode[]) {
    for (const node of nodes) {
      node.parentElement = this;
      this.children.push(node);
    }
  }

  replaceChildren(...nodes: MockNode[]) {
    this.children = [];
    this.append(...nodes);
  }

  addEventListener(type: string, listener: (event: unknown) => void) {
    const list = this.events.get(type) ?? [];
    list.push(listener);
    this.events.set(type, list);
  }

  dispatch(type: string, event: unknown = {}) {
    for (const listener of this.events.get(type) ?? []) listener(event);
  }

  querySelector() {
    return null;
  }

  querySelectorAll(selector: string) {
    if (selector === "article.message.user") {
      return this.children.filter(node => node.className === "message user");
    }
    return [];
  }

  getBoundingClientRect() {
    return this.rect;
  }

  scrollIntoView() {}
}

function createOutlineHarness(options: {
  turnCount: number;
  clientHeight?: number;
  scrollHeight?: number;
  scrollTop?: number;
}) {
  const conversation = new MockNode("div");
  const scrollEl = new MockNode("div");
  scrollEl.id = "messageScroll";
  scrollEl.clientHeight = options.clientHeight ?? 600;
  scrollEl.scrollHeight = options.scrollHeight ?? 1400;
  scrollEl.scrollTop = options.scrollTop ?? 0;
  scrollEl.rect = { top: 0, bottom: 600, left: 0, right: 800, width: 800, height: 600 };

  const messagesEl = new MockNode("div");
  messagesEl.id = "messages";
  scrollEl.append(messagesEl);
  conversation.append(scrollEl);

  const setTurns = (count: number) => {
    const nodes: MockNode[] = [];
    for (let i = 0; i < count; i += 1) {
      const msg = new MockNode("article");
      msg.className = "message user";
      msg.dataset.rawText = `Turn ${i + 1}`;
      msg.rect = {
        top: i * 320,
        bottom: i * 320 + 80,
        left: 0,
        right: 600,
        width: 600,
        height: 80,
      };
      nodes.push(msg);
    }
    messagesEl.replaceChildren(...nodes);
  };
  setTurns(options.turnCount);

  let mutationCallback: (() => void) | null = null;
  let resizeCallback: (() => void) | null = null;

  class MockMutationObserver {
    constructor(cb: () => void) {
      mutationCallback = cb;
    }
    observe() {}
  }

  class MockResizeObserver {
    constructor(cb: () => void) {
      resizeCallback = cb;
    }
    observe() {}
  }

  const createHover = () => ({
    enter: vi.fn(),
    leave: vi.fn(),
    clear: vi.fn(),
  });

  const windowListeners = new Map<string, Array<(event: unknown) => void>>();

  runInNewContext(`(${bindMessageOutline.toString()})(createHover)`, {
    createHover,
    MutationObserver: MockMutationObserver,
    ResizeObserver: MockResizeObserver,
    document: {
      documentElement: { lang: "en" },
      getElementById: (id: string) =>
        id === "messages" ? messagesEl : id === "messageScroll" ? scrollEl : null,
      createElement: (tag: string) => new MockNode(tag),
      addEventListener: vi.fn(),
    },
    window: {
      innerHeight: 720,
      requestAnimationFrame: (cb: () => void) => {
        cb();
        return 1;
      },
      setTimeout: vi.fn(),
      clearTimeout: vi.fn(),
      addEventListener: (type: string, listener: (event: unknown) => void) => {
        const list = windowListeners.get(type) ?? [];
        list.push(listener);
        windowListeners.set(type, list);
      },
    },
  });

  const nav = conversation.children.find(node => node.id === "messageOutline")!;
  const rail = nav.children.find(node => node.className === "message-outline-rail")!;

  return {
    nav,
    rail,
    scrollEl,
    messagesEl,
    setTurns: (count: number) => {
      setTurns(count);
      mutationCallback?.();
    },
    triggerResize: () => resizeCallback?.(),
  };
}

describe("WebUiMessageOutline", () => {
  it("hides the outline rail on short 1-3 turn threads even when scrollable", () => {
    const twoTurns = createOutlineHarness({ turnCount: 2, clientHeight: 600, scrollHeight: 1600 });
    expect(twoTurns.nav.hidden).toBe(true);
    expect(twoTurns.rail.children).toHaveLength(0);

    twoTurns.setTurns(3);
    expect(twoTurns.nav.hidden).toBe(true);
    expect(twoTurns.rail.children).toHaveLength(0);
  });

  it("hides the outline rail when a 4+ turn thread does not scroll and reveals it once overflowing", () => {
    const ui = createOutlineHarness({ turnCount: 4, clientHeight: 700, scrollHeight: 720 });
    expect(ui.nav.hidden).toBe(true);
    expect(ui.rail.children).toHaveLength(4);

    ui.scrollEl.scrollHeight = 1400;
    ui.triggerResize();
    expect(ui.nav.hidden).toBe(false);
    expect(ui.rail.children[0]?.classList.contains("is-active")).toBe(true);
  });

  it("highlights the final turn when scrolled to the bottom of a long conversation", () => {
    const ui = createOutlineHarness({
      turnCount: 5,
      clientHeight: 600,
      scrollHeight: 1800,
      scrollTop: 1200,
    });
    expect(ui.nav.hidden).toBe(false);
    expect(ui.rail.children[4]?.classList.contains("is-active")).toBe(true);
    expect(ui.rail.children[4]?.getAttribute("aria-current")).toBe("true");
  });
});
