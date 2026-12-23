import { bindWorkspaceDivider } from "./WebUiDivider.js";
import { runInNewContext } from "node:vm";
import { describe, expect, it, mockTools as vi } from "../../../../scripts/testing/support.mjs";
import { createDesktopPolishController } from "./WebUiClientDesktopPolish.js";

function createPolishHarness(options?: {
  savedWidth?: string;
  mode?: string;
  chatOnly?: string;
  emptyHidden?: boolean;
  changesText?: string;
  permissionValue?: string;
}) {
  const nodes = new Map<string, MockElement>();
  const windowListeners = new Map<string, Array<(event: unknown) => void>>();
  let savedWidth = options?.savedWidth ?? "";

  class MockElement {
    hidden = false;
    textContent = "";
    value = "";
    offsetWidth = 100;
    dataset: Record<string, string> = {};
    classes = new Set<string>();
    attributes = new Map<string, string>();
    props = new Map<string, string>();
    events = new Map<string, Array<(event: unknown) => void>>();
    click = vi.fn();
    classList = {
      add: (...keys: string[]) => keys.forEach((k) => this.classes.add(k)),
      remove: (...keys: string[]) => keys.forEach((k) => this.classes.delete(k)),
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
    style = {
      setProperty: (name: string, val: string) => this.props.set(name, val),
    };
    setAttribute(name: string, val: string) {
      this.attributes.set(name, val);
    }
    getAttribute(name: string) {
      return this.attributes.get(name) ?? null;
    }
    addEventListener(type: string, listener: (event: unknown) => void) {
      const list = this.events.get(type) ?? [];
      list.push(listener);
      this.events.set(type, list);
    }
    dispatch(type: string, event: unknown = {}) {
      for (const listener of this.events.get(type) ?? []) listener(event);
    }
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 1120, height: 760 };
    }
    contains() {
      return false;
    }
    querySelector() {
      return null;
    }
  }

  const get = (id: string) => {
    if (!nodes.has(id)) nodes.set(id, new MockElement());
    return nodes.get(id)!;
  };

  get("emptyState").hidden = options?.emptyHidden ?? false;
  get("changesTabCount").textContent = options?.changesText ?? "0";
  get("permissionSelect").value = options?.permissionValue ?? "normal";

  const body: { dataset: Record<string, string | undefined> } = {
    dataset: {
      mode: options?.mode ?? "chat",
      chatOnly: options?.chatOnly ?? "false",
    },
  };

  const deps = {
    bindWorkspaceDivider,
    readWidth: () => savedWidth,
    saveWidth: vi.fn((val: string) => {
      savedWidth = val;
    }),
    openProjectDialog: vi.fn(),
    promoteChat: vi.fn(),
    toggleNavigation: vi.fn(),
    toggleTaskDetails: vi.fn(),
  };

  const controller = runInNewContext(
    `(${createDesktopPolishController.toString()})(deps)`,
    {
      deps,
      Node: MockElement,
      document: {
        body,
        getElementById: get,
      },
      window: {
        addEventListener: (type: string, listener: (event: unknown) => void) => {
          const list = windowListeners.get(type) ?? [];
          list.push(listener);
          windowListeners.set(type, list);
        },
      },
    },
  ) as ReturnType<typeof createDesktopPolishController>;

  return {
    get,
    body,
    deps,
    controller,
    dispatchWindow: (type: string, event: unknown = {}) => {
      for (const listener of windowListeners.get(type) ?? []) listener(event);
    },
  };
}

describe("WebUiClientDesktopPolish", () => {
  it("clamps, persists, resets, and keyboard-resizes the sidebar", () => {
    const ui = createPolishHarness({ savedWidth: "280" });
    expect(ui.get("appShell").props.get("--sidebar-width")).toBe("280px");
    expect(ui.get("sidebarResizer").getAttribute("aria-valuenow")).toBe("280");

    ui.get("sidebarResizer").dispatch("keydown", {
      key: "ArrowRight",
      preventDefault: vi.fn(),
    });
    expect(ui.get("appShell").props.get("--sidebar-width")).toBe("288px");
    expect(ui.deps.saveWidth).toHaveBeenCalledWith("288");

    ui.controller.applySidebarWidth(480, true);
    expect(ui.get("appShell").props.get("--sidebar-width")).toBe("320px");
    ui.controller.applySidebarWidth(120, true);
    expect(ui.get("appShell").props.get("--sidebar-width")).toBe("196px");

    ui.get("sidebarResizer").dispatch("dblclick");
    expect(ui.get("appShell").props.get("--sidebar-width")).toBe("228px");
  });

  it("keeps the Task shortcut visible in empty and active chats when Task is available", () => {
    const ui = createPolishHarness({ mode: "chat", emptyHidden: false });
    expect(ui.get("promoteTaskButton").hidden).toBe(false);
    const standalone = createPolishHarness({ mode: "chat", chatOnly: "true" });
    expect(standalone.get("promoteTaskButton").hidden).toBe(true);

    ui.get("emptyState").hidden = true;
    ui.controller.syncPromotePill();
    expect(ui.get("promoteTaskButton").hidden).toBe(false);

    ui.get("promoteTaskButton").dispatch("click");
    expect(ui.deps.promoteChat).toHaveBeenCalledWith(ui.get("promoteTaskButton"));
    expect(ui.get("taskMode").click).not.toHaveBeenCalled();

    ui.body.dataset.mode = "task";
    ui.dispatchWindow("cobun:workspace-mode-changed");
    expect(ui.get("promoteTaskButton").hidden).toBe(true);
  });

  it("syncs the workbench badge and full-access danger state", () => {
    const ui = createPolishHarness({ changesText: "0", permissionValue: "normal" });
    expect(ui.get("workbenchToggleBadge").hidden).toBe(true);
    expect(ui.get("permissionSelectTrigger").classes.has("danger-mode")).toBe(false);

    ui.get("changesTabCount").textContent = "3";
    ui.controller.syncWorkbenchBadge();
    expect(ui.get("workbenchToggleBadge").hidden).toBe(false);
    expect(ui.get("workbenchToggleBadge").textContent).toBe("3");

    ui.get("permissionSelect").value = "auto";
    ui.get("permissionSelect").dispatch("change");
    expect(ui.get("permissionSelectTrigger").classes.has("danger-mode")).toBe(true);
  });

  it("routes the Chat desktop shortcut to conversation search", () => {
    const ui = createPolishHarness({ mode: "chat" });
    ui.dispatchWindow("cobun:desktop-command", { detail: "command-palette" });
    expect(ui.get("findConversation").click).toHaveBeenCalledOnce();
    expect(ui.get("commandsButton").click).not.toHaveBeenCalled();
  });

  it("routes native desktop menu commands to workspace actions", () => {
    const ui = createPolishHarness({ mode: "task" });
    ui.dispatchWindow("cobun:desktop-command", { detail: "settings" });
    expect(ui.get("inspectorButton").click).toHaveBeenCalledOnce();
    ui.dispatchWindow("cobun:desktop-command", { detail: "new-chat" });
    expect(ui.get("newTaskButton").click).toHaveBeenCalledOnce();
    ui.dispatchWindow("cobun:desktop-command", { detail: "command-palette" });
    expect(ui.get("commandsButton").click).toHaveBeenCalledOnce();
    ui.dispatchWindow("cobun:desktop-command", { detail: "toggle-sidebar" });
    expect(ui.deps.toggleNavigation).toHaveBeenCalledOnce();
    ui.dispatchWindow("cobun:desktop-command", { detail: "toggle-workbench" });
    expect(ui.deps.toggleTaskDetails).toHaveBeenCalledOnce();
  });

  it("reports interactive header control rects to the native window drag host", () => {
    const posted: Array<Record<string, unknown>> = [];
    const headerButton = {
      closest: () => null,
      getBoundingClientRect: () => ({ left: 192, top: 11, width: 30, height: 30, bottom: 41 }),
    };
    const scrolledTab = (left: number) => ({
      closest: (selector: string) =>
        selector.includes(".browser-tab-list")
          ? { getBoundingClientRect: () => ({ left: 500, right: 700 }) }
          : null,
      getBoundingClientRect: () => ({
        left,
        right: left + 80,
        top: 14,
        width: 80,
        height: 24,
        bottom: 38,
      }),
    });
    const bodyScrollControl = {
      closest: () => null,
      getBoundingClientRect: () => ({ left: 400, top: 180, width: 80, height: 30, bottom: 210 }),
    };
    let modalOpen = false;
    const controller = runInNewContext(
      `(${createDesktopPolishController.toString()})(deps)`,
      {
        deps: {
          readWidth: () => "",
          saveWidth: vi.fn(),
          openProjectDialog: vi.fn(),
          promoteChat: vi.fn(),
          toggleNavigation: vi.fn(),
          toggleTaskDetails: vi.fn(),
        },
        document: {
          body: { dataset: { mode: "task", chatOnly: "false" } },
          getElementById: () => null,
          querySelector: () => (modalOpen ? {} : null),
          querySelectorAll: () => [
            headerButton,
            { ...headerButton, checkVisibility: () => false },
            bodyScrollControl,
            scrolledTab(300),
            scrolledTab(460),
            scrolledTab(680),
          ],
        },
        window: {
          webkit: {
            messageHandlers: {
              cobunDesktopWindowDrag: {
                postMessage: vi.fn(async (msg: Record<string, unknown>) => {
                  posted.push(msg);
                }),
              },
            },
          },
          addEventListener: vi.fn(),
        },
      },
    ) as ReturnType<typeof createDesktopPolishController>;

    expect(posted).toEqual([
      {
        blocked: false,
        rects: [
          { x: 192, y: 11, width: 30, height: 30 },
          { x: 500, y: 14, width: 40, height: 24 },
          { x: 680, y: 14, width: 20, height: 24 },
        ],
      },
    ]);
    modalOpen = true;
    controller.syncWindowDragRegions();
    expect(posted.at(-1)).toEqual({ blocked: true, rects: [] });
  });

  it("toggles command palette closed when already open via desktop menu command", () => {
    const ui = createPolishHarness({ mode: "task" });
    const palette = ui.get("commandPalette");
    palette.hidden = false;
    palette.attributes.set("aria-hidden", "false");
    ui.dispatchWindow("cobun:desktop-command", { detail: "command-palette" });
    expect(ui.get("commandPaletteClose").click).toHaveBeenCalledOnce();
    expect(ui.get("commandsButton").click).not.toHaveBeenCalled();
  });

  it("syncs workspace mode and theme changes to cobunDesktopMode without duplicate posts", () => {
    const posted: Array<Record<string, unknown>> = [];
    let themeAttr: string | null = null;
    const observers: Array<() => void> = [];
    const windowListeners = new Map<string, Array<(event: unknown) => void>>();
    const body = { dataset: { mode: "task", chatOnly: "false" } };
    runInNewContext(`(${createDesktopPolishController.toString()})(deps)`, {
      deps: {
        bindWorkspaceDivider,
        readWidth: () => "",
        saveWidth: vi.fn(),
        openProjectDialog: vi.fn(),
        promoteChat: vi.fn(),
        toggleNavigation: vi.fn(),
        toggleTaskDetails: vi.fn(),
      },
      MutationObserver: class {
        private readonly cb: () => void;
        constructor(cb: () => void) {
          this.cb = cb;
        }
        observe() {
          observers.push(this.cb);
        }
        disconnect() {}
      },
      document: {
        body,
        documentElement: {
          getAttribute: (name: string) => (name === "data-theme" ? themeAttr : null),
        },
        getElementById: () => null,
      },
      window: {
        webkit: {
          messageHandlers: {
            cobunDesktopMode: {
              postMessage: vi.fn(async (msg: Record<string, unknown>) => {
                posted.push(msg);
              }),
            },
          },
        },
        addEventListener: (type: string, listener: (event: unknown) => void) => {
          const list = windowListeners.get(type) ?? [];
          list.push(listener);
          windowListeners.set(type, list);
        },
      },
    });

    expect(posted).toEqual([{ mode: "task", theme: "system" }]);
    themeAttr = "dark";
    observers.forEach((cb) => cb());
    observers.forEach((cb) => cb());
    expect(posted).toEqual([
      { mode: "task", theme: "system" },
      { mode: "task", theme: "dark" },
    ]);
    body.dataset.mode = "chat";
    themeAttr = "light";
    for (const listener of windowListeners.get("cobun:workspace-mode-changed") ?? []) listener({});
    expect(posted.at(-1)).toEqual({ mode: "chat", theme: "light" });
  });
});
