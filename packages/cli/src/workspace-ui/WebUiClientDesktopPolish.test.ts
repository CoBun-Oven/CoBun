import { bindWorkspaceDivider } from "./WebUiDivider.js";
import { runInNewContext } from "node:vm";
import { describe, expect, it, mockTools as vi } from "../../../../scripts/testing/support.mjs";
import {
  createDesktopPolishController,
  type DesktopNotificationContext,
} from "./WebUiClientDesktopPolish.js";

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
    dropProjectFolder: vi.fn(),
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

    ui.get("sidebarResizer").dispatch("keydown", {
      key: "Home",
      preventDefault: vi.fn(),
    });
    expect(ui.get("appShell").props.get("--sidebar-width")).toBe("228px");

    ui.get("sidebarResizer").dispatch("dblclick");
    expect(ui.deps.toggleNavigation).toHaveBeenCalledOnce();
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
          dropProjectFolder: vi.fn(),
          promoteChat: vi.fn(),
          toggleNavigation: vi.fn(),
          toggleTaskDetails: vi.fn(),
        },
        document: {
          body: { dataset: { mode: "task", chatOnly: "false" } },
          getElementById: () => null,
          querySelector: (selector: string) =>
            selector.startsWith("#workbench")
              ? { getBoundingClientRect: () => ({ left: 712, right: 1210 }) }
              : (modalOpen ? {} : null),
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
        panelLeft: 712,
        panelRight: 1210,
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

  it("keeps messageScroll pinned to the bottom when composerDock grows (e.g. prompt queue opens)", () => {
    let dockHeight = 112;
    const resizeCallbacks: Array<() => void> = [];
    const composerDock = {
      getBoundingClientRect: () => ({ left: 0, top: 600, width: 640, height: dockHeight }),
    };
    const messageScroll = {
      scrollHeight: 1000,
      clientHeight: 500,
      scrollTop: 500,
    };
    class MockResizeObserver {
      constructor(cb: () => void) {
        resizeCallbacks.push(cb);
      }
      observe() {}
      disconnect() {}
    }
    runInNewContext(`(${createDesktopPolishController.toString()})(deps)`, {
      deps: {
        bindWorkspaceDivider,
        readWidth: () => "",
        saveWidth: vi.fn(),
        dropProjectFolder: vi.fn(),
        promoteChat: vi.fn(),
        toggleNavigation: vi.fn(),
        toggleTaskDetails: vi.fn(),
      },
      ResizeObserver: MockResizeObserver,
      document: {
        body: { dataset: { mode: "task", chatOnly: "false" } },
        getElementById: (id: string) =>
          id === "composerDock" ? composerDock : id === "messageScroll" ? messageScroll : null,
      },
      window: {
        addEventListener: vi.fn(),
      },
    });

    // Queue opens: dock grows by 56px, shrinking messageScroll clientHeight by 56px.
    dockHeight = 168;
    messageScroll.clientHeight = 444;
    for (const cb of resizeCallbacks) cb();
    expect(messageScroll.scrollTop).toBe(1000);

    // User scrolled up manually: further dock growth must not yank scrollTop to bottom.
    messageScroll.scrollTop = 200;
    dockHeight = 260;
    messageScroll.clientHeight = 352;
    for (const cb of resizeCallbacks) cb();
    expect(messageScroll.scrollTop).toBe(200);
  });

  it("publishes structured background run status and routes notification clicks to target sessions", () => {
    const notifyCalls: Array<Record<string, unknown>> = [];
    const windowListeners = new Map<string, Array<(event: unknown) => void>>();
    let contextState: DesktopNotificationContext = {
      sessionId: "sess-a",
      projectPath: "/repo/CoBun",
      title: "CoBun · 升级通知",
      runningCount: 0,
      approvalCount: 0,
      targets: [] as Array<{
        sessionId: string;
        projectPath: string;
        label: string;
        approval?: boolean;
      }>,
    };
    const activateTarget = vi.fn();
    runInNewContext(`(${createDesktopPolishController.toString()})(deps)`, {
      deps: {
        bindWorkspaceDivider,
        readWidth: () => "",
        saveWidth: vi.fn(),
        dropProjectFolder: vi.fn(),
        promoteChat: vi.fn(),
        toggleNavigation: vi.fn(),
        toggleTaskDetails: vi.fn(),
        readNotificationContext: () => contextState,
        activateNotificationTarget: activateTarget,
      },
      MutationObserver: class {
        observe() {}
        disconnect() {}
      },
      document: {
        hidden: true,
        body: { dataset: { mode: "task", chatOnly: "false" } },
        getElementById: () => null,
      },
      window: {
        webkit: {
          messageHandlers: {
            cobunDesktopNotify: {
              postMessage: vi.fn(async (msg: Record<string, unknown>) => {
                notifyCalls.push(msg);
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

    expect(notifyCalls).toEqual([
      {
        kind: "status",
        runningCount: 0,
        approvalCount: 0,
        targets: [],
        sessionId: "sess-a",
        projectPath: "/repo/CoBun",
      },
    ]);

    contextState = {
      ...contextState,
      runningCount: 2,
      approvalCount: 1,
      targets: [{ sessionId: "sess-a", projectPath: "/repo/CoBun", label: "CoBun · 升级通知" }],
    };
    for (const fn of windowListeners.get("cobun:desktop-status-sync") ?? []) fn({});
    expect(notifyCalls.at(-1)).toEqual({
      kind: "status",
      runningCount: 2,
      approvalCount: 1,
      targets: [{ sessionId: "sess-a", projectPath: "/repo/CoBun", label: "CoBun · 升级通知" }],
      sessionId: "sess-a",
      projectPath: "/repo/CoBun",
    });

    for (const fn of windowListeners.get("cobun:notification-activate") ?? []) {
      fn({ detail: { sessionId: "sess-b", projectPath: "/repo/Other" } });
    }
    expect(activateTarget).toHaveBeenCalledWith({
      sessionId: "sess-b",
      projectPath: "/repo/Other",
    });

    // Background target transitions to approval while unfocused -> posts approval banner for that target.
    contextState = {
      ...contextState,
      runningCount: 2,
      approvalCount: 1,
      targets: [
        { sessionId: "sess-a", projectPath: "/repo/CoBun", label: "CoBun · 升级通知" },
        {
          turnId: "t-bg",
          sessionId: "sess-bg",
          projectPath: "/repo/Backend",
          label: "待审批 · Backend · 数据库迁移",
          approval: true,
        },
      ],
    };
    for (const fn of windowListeners.get("cobun:desktop-status-sync") ?? []) fn({});
    expect(notifyCalls).toContainEqual(
      expect.objectContaining({
        kind: "approval",
        sessionId: "sess-bg",
        projectPath: "/repo/Backend",
        body: "待审批 · Backend · 数据库迁移",
      }),
    );

    // Copied workspaces may contain the same saved conversation ID. Their approvals are independent.
    contextState.targets.push({
      sessionId: "sess-a",
      projectPath: "/repo/Copy",
      label: "Other review",
      approval: true,
    });
    for (let i = 0; i < 2; i++)
      for (const fn of windowListeners.get("cobun:desktop-status-sync") ?? []) fn({});
    expect(
      notifyCalls.filter(call => call.kind === "approval" && call.projectPath === "/repo/Copy"),
    ).toHaveLength(1);

    contextState = {
      ...contextState,
      targets: [],
      outcomes: [
        { path: "/repo/Backend", sessionId: "sess-bg", turnId: "t-bg", outcome: "failed" },
        { path: "/repo/Copy", sessionId: "sess-a", turnId: "old", outcome: "failed" },
      ],
    };
    for (let i = 0; i < 2; i++)
      for (const fn of windowListeners.get("cobun:desktop-status-sync") ?? []) fn({});
    expect(notifyCalls.filter(call => call.kind === "error")).toHaveLength(1);
    expect(notifyCalls.find(call => call.kind === "error")).toMatchObject({
      projectPath: "/repo/Backend",
      sessionId: "sess-bg",
    });
    expect(notifyCalls.filter(call => call.kind === "completed")).toHaveLength(0);

    // Foreground turn failing while unfocused -> posts error banner; aborted turn -> posts no banner.
    const countBeforeError = notifyCalls.length;
    for (const fn of windowListeners.get("cobun:turn-done") ?? []) {
      fn({ detail: { status: "aborted" } });
    }
    expect(notifyCalls.length).toBe(countBeforeError);

    for (const fn of windowListeners.get("cobun:turn-done") ?? []) {
      fn({ detail: { status: "failed" } });
    }
    expect(notifyCalls.at(-1)).toMatchObject({
      kind: "error",
      body: "CoBun · 升级通知",
    });
  });

  it("handles global two-finger swipe-back across workbench subviews, previews, and provider dialogs", () => {
    const windowListeners = new Map<string, Array<(event: unknown) => void>>();
    const docEl = { dataset: { outputBackSwipe: "system" } as Record<string, string> };
    type SwipeNode = {
      id?: string;
      tagName?: string;
      type?: string;
      hidden?: boolean;
      open?: boolean;
      disabled?: boolean;
      scrollWidth?: number;
      clientWidth?: number;
      scrollLeft?: number;
      parentElement?: SwipeNode | null;
      rect?: {
        left: number;
        right: number;
        top: number;
        bottom: number;
        width: number;
        height: number;
      };
      attrs?: Map<string, string>;
      queries?: Record<string, SwipeNode | null>;
      click: ReturnType<typeof vi.fn>;
      focus: ReturnType<typeof vi.fn>;
      getAttribute: (name: string) => string | null;
      getBoundingClientRect: () => {
        left: number;
        right: number;
        top: number;
        bottom: number;
        width: number;
        height: number;
      };
      contains: (node: unknown) => boolean;
      querySelector: (selector: string) => SwipeNode | null;
    };
    const makeNode = (init: Partial<SwipeNode> = {}): SwipeNode => {
      const attrs = init.attrs ?? new Map<string, string>();
      const rect = init.rect
        ?? { left: 600, right: 1100, top: 0, bottom: 760, width: 500, height: 760 };
      const queries = init.queries ?? {};
      const node: SwipeNode = {
        tagName: "DIV",
        hidden: false,
        open: false,
        disabled: false,
        scrollWidth: 300,
        clientWidth: 300,
        scrollLeft: 0,
        parentElement: null,
        rect,
        attrs,
        queries,
        click: vi.fn(),
        focus: vi.fn(),
        getAttribute: name => attrs.get(name) ?? null,
        getBoundingClientRect: () => node.rect!,
        contains: target => target === node,
        querySelector: selector => queries[selector] ?? null,
        ...init,
      };
      return node;
    };

    const nodes = new Map<string, SwipeNode>();
    const node = (id: string, init: Partial<SwipeNode> = {}) => {
      const el = makeNode({ id, ...init });
      nodes.set(id, el);
      return el;
    };

    const sidebar = node("sidebar", {
      rect: { left: 0, right: 228, top: 0, bottom: 760, width: 228, height: 760 },
    });
    const workbench = node("workbench");
    const artifactsPanel = node("artifactsPanel", { hidden: true });
    const runPanel = node("runPanel", { hidden: false });
    const tasksPanel = node("tasksPanel", { hidden: false });
    const compareNested = makeNode({ open: true });
    const comparePanel = node("comparePanel", {
      open: true,
      queries: { "details[open]": compareNested },
    });
    const inspectionPanel = node("inspectionPanel", { open: false });
    const inspectionForm = node("inspectionForm", { hidden: true });
    const inspectionCancel = node("inspectionCancel");
    const fileBack = makeNode();
    const filesPanel = node("filesPanel", {
      hidden: true,
      queries: { 'button[data-desk-back="true"]': fileBack },
    });
    const changesPanel = node("changesPanel", { hidden: true });
    const approvalDiffDetail = node("approvalDiffDetail", { hidden: true });
    const returnToApproval = node("returnToApproval");
    const docBack = makeNode();
    const browserPreviewPanel = node("browserPreviewPanel", {
      hidden: true,
      queries: { '.desk-browser-document button[data-desk-back="true"]': docBack },
    });
    const browserBack = node("browserBack", { disabled: false });
    const inspector = node("inspector", { attrs: new Map([["aria-hidden", "true"]]) });
    const providerEditor = node("providerEditor", { open: false });
    const providerModelsBack = node("providerModelsBack", { hidden: true });
    const providerAuthBack = node("providerAuthBack", { hidden: true });

    let hitEl: SwipeNode | null = null;
    let blockingOverlay = false;
    const dispatched: Array<{ type: string; defaultPrevented: boolean }> = [];

    runInNewContext(`(${createDesktopPolishController.toString()})(deps)`, {
      deps: {
        readWidth: () => "",
        saveWidth: vi.fn(),
        dropProjectFolder: vi.fn(),
        promoteChat: vi.fn(),
        toggleNavigation: vi.fn(),
        toggleTaskDetails: vi.fn(),
      },
      Element: Object,
      CustomEvent: class MockCustomEvent {
        type: string;
        detail: unknown;
        defaultPrevented = false;
        constructor(type: string, init?: { detail?: unknown }) {
          this.type = type;
          this.detail = init?.detail;
        }
        preventDefault() {
          this.defaultPrevented = true;
        }
      },
      getComputedStyle: () => ({ overflowX: "auto" }),
      document: {
        documentElement: docEl,
        body: { dataset: { mode: "task", chatOnly: "false" } },
        fullscreenElement: null,
        activeElement: null,
        getElementById: (id: string) => nodes.get(id) ?? null,
        querySelector: () => (blockingOverlay ? {} : null),
        elementFromPoint: () => hitEl,
      },
      window: {
        addEventListener: (type: string, listener: (event: unknown) => void) => {
          const list = windowListeners.get(type) ?? [];
          list.push(listener);
          windowListeners.set(type, list);
        },
        dispatchEvent: (
          event: { type: string; defaultPrevented: boolean; preventDefault: () => void },
        ) => {
          for (const fn of windowListeners.get(event.type) ?? []) fn(event);
          dispatched.push({ type: event.type, defaultPrevented: event.defaultPrevented });
          return !event.defaultPrevented;
        },
      },
    });

    const swipe = (detail: { physical: string; systemBack: boolean; x?: number; y?: number }) => {
      for (const fn of windowListeners.get("cobun:trackpad-swipe") ?? []) {
        fn({ detail: { x: 800, y: 300, ...detail } });
      }
    };

    // 1. Respects horizontal scroll room before triggering swipe-back.
    hitEl = makeNode({ scrollWidth: 900, clientWidth: 300, scrollLeft: 120 });
    swipe({ physical: "left", systemBack: true });
    expect(compareNested.open).toBe(true);
    expect(comparePanel.open).toBe(true);
    hitEl = null;

    // 2. Ignores swipes over the sidebar.
    swipe({ physical: "left", systemBack: true, x: 100, y: 200 });
    expect(compareNested.open).toBe(true);
    expect(sidebar.getBoundingClientRect().right).toBe(228);

    // 3. Respects direction preference ("right" ignores physical "left").
    docEl.dataset.outputBackSwipe = "right";
    swipe({ physical: "left", systemBack: true });
    expect(compareNested.open).toBe(true);
    docEl.dataset.outputBackSwipe = "system";

    // 4. Ignores #comparePanel while Activity tab is active (tasksPanel hidden),
    // then closes nested details first and #comparePanel next when Tasks tab is visible.
    tasksPanel.hidden = true;
    swipe({ physical: "left", systemBack: true });
    expect(compareNested.open).toBe(true);
    tasksPanel.hidden = false;
    swipe({ physical: "left", systemBack: true });
    expect(compareNested.open).toBe(false);
    expect(comparePanel.open).toBe(true);
    comparePanel.queries!["details[open]"] = null;
    swipe({ physical: "left", systemBack: true });
    expect(comparePanel.open).toBe(false);

    // 5. Cancels #inspectionForm before closing #inspectionPanel.
    inspectionPanel.open = true;
    inspectionForm.hidden = false;
    swipe({ physical: "left", systemBack: true });
    expect(inspectionCancel.click).toHaveBeenCalledOnce();
    expect(inspectionPanel.open).toBe(true);
    inspectionForm.hidden = true;
    swipe({ physical: "left", systemBack: true });
    expect(inspectionPanel.open).toBe(false);

    // 6. Navigates back from #filesPanel preview.
    runPanel.hidden = true;
    filesPanel.hidden = false;
    swipe({ physical: "left", systemBack: true });
    expect(fileBack.click).toHaveBeenCalledOnce();

    // 7. Returns from #approvalDiffDetail inside #changesPanel.
    filesPanel.hidden = true;
    changesPanel.hidden = false;
    approvalDiffDetail.hidden = false;
    swipe({ physical: "left", systemBack: true });
    expect(returnToApproval.click).toHaveBeenCalledOnce();

    // 8. Browser document sheet takes priority over #browserBack; #browserBack requires pointer inside #workbench.
    changesPanel.hidden = true;
    browserPreviewPanel.hidden = false;
    swipe({ physical: "left", systemBack: true });
    expect(docBack.click).toHaveBeenCalledOnce();
    expect(browserBack.click).not.toHaveBeenCalled();
    browserPreviewPanel.queries!['.desk-browser-document button[data-desk-back="true"]'] = null;
    swipe({ physical: "left", systemBack: true, x: 400, y: 300 });
    expect(browserBack.click).not.toHaveBeenCalled();
    swipe({ physical: "left", systemBack: true, x: 800, y: 300 });
    expect(browserBack.click).toHaveBeenCalledOnce();
    expect(workbench.hidden).toBe(false);

    // 9. Dispatches cancelable cobun:swipe-back when #artifactsPanel is visible.
    browserPreviewPanel.hidden = true;
    artifactsPanel.hidden = false;
    const outputHandler = vi.fn((event: unknown) => {
      (event as { preventDefault: () => void }).preventDefault();
    });
    windowListeners.set("cobun:swipe-back", [outputHandler]);
    swipe({ physical: "left", systemBack: true });
    expect(outputHandler).toHaveBeenCalledOnce();
    expect(dispatched.at(-1)).toEqual({ type: "cobun:swipe-back", defaultPrevented: true });

    // 10. Blocking modal prevents bleed-through to workbench; #providerEditor routes its own back buttons.
    blockingOverlay = true;
    inspector.attrs!.set("aria-hidden", "false");
    swipe({ physical: "left", systemBack: true });
    expect(outputHandler).toHaveBeenCalledOnce();

    providerEditor.open = true;
    providerModelsBack.hidden = false;
    providerAuthBack.hidden = false;
    swipe({ physical: "left", systemBack: true });
    expect(providerModelsBack.click).toHaveBeenCalledOnce();
    expect(providerAuthBack.click).not.toHaveBeenCalled();
    providerModelsBack.hidden = true;
    swipe({ physical: "left", systemBack: true });
    expect(providerAuthBack.click).toHaveBeenCalledOnce();

    // 11. Non-native browser wheel fallback triggers back navigation even with default (0,0) coords when target is not inside sidebar.
    providerEditor.open = false;
    blockingOverlay = false;
    inspector.attrs!.set("aria-hidden", "true");
    artifactsPanel.hidden = true;
    runPanel.hidden = false;
    comparePanel.open = true;
    const wheelTarget = makeNode();
    for (const fn of windowListeners.get("wheel") ?? []) {
      fn({
        deltaX: -60,
        deltaY: 2,
        ctrlKey: false,
        clientX: 0,
        clientY: 0,
        target: wheelTarget,
      });
    }
    expect(comparePanel.open).toBe(false);
  });

  it("streams live swipe-back progress, haptic arming, cancel rebound, and return transition", () => {
    const windowListeners = new Map<string, Array<(event: unknown) => void>>();
    const haptics: unknown[] = [];
    const docEl = { dataset: { outputBackSwipe: "system" } as Record<string, string> };

    class FakeEl {
      id = "";
      tagName = "DIV";
      hidden = false;
      open = false;
      disabled = false;
      offsetWidth = 360;
      innerHTML = "";
      className = "";
      classes = new Set<string>();
      props = new Map<string, string>();
      attrs = new Map<string, string>();
      opacity = "";
      rect = { left: 600, right: 1100, top: 0, bottom: 760, width: 500, height: 760 };
      classList = {
        add: (...keys: string[]) => keys.forEach(k => this.classes.add(k)),
        remove: (...keys: string[]) => keys.forEach(k => this.classes.delete(k)),
        toggle: (k: string, force?: boolean) => {
          if (force === undefined) {
            if (this.classes.has(k)) this.classes.delete(k);
            else this.classes.add(k);
          } else if (force) this.classes.add(k);
          else this.classes.delete(k);
        },
        contains: (k: string) => this.classes.has(k),
      };
      style = {
        opacity: "",
        setProperty: (k: string, v: string) => this.props.set(k, v),
        removeProperty: (k: string) => this.props.delete(k),
      };
      click = vi.fn();
      setAttribute = (k: string, v: string) => this.attrs.set(k, v);
      getAttribute = (k: string) => this.attrs.get(k) ?? null;
      getBoundingClientRect = () => this.rect;
      contains = (t: unknown) => t === this;
      querySelector = () => null;
      constructor(id = "") {
        this.id = id;
      }
    }

    const created: FakeEl[] = [];
    const nodes = new Map<string, FakeEl>();
    const make = (id: string, init: Partial<FakeEl> = {}) => {
      const el = Object.assign(new FakeEl(id), init);
      nodes.set(id, el);
      return el;
    };
    make("workbench");
    make("runPanel", { hidden: false });
    const tasksPanel = make("tasksPanel", { hidden: false });
    const comparePanel = make("comparePanel", { open: false });

    runInNewContext(`(${createDesktopPolishController.toString()})(deps)`, {
      deps: {
        readWidth: () => "",
        saveWidth: vi.fn(),
        dropProjectFolder: vi.fn(),
        promoteChat: vi.fn(),
        toggleNavigation: vi.fn(),
        toggleTaskDetails: vi.fn(),
      },
      document: {
        documentElement: docEl,
        body: {
          dataset: { mode: "task", chatOnly: "false" },
          appendChild: (el: FakeEl) => created.push(el),
        },
        fullscreenElement: null,
        activeElement: null,
        createElement: () => new FakeEl(),
        getElementById: (id: string) => nodes.get(id) ?? null,
        querySelector: () => null,
        elementFromPoint: () => null,
      },
      window: {
        webkit: {
          messageHandlers: {
            cobunDeskRail: { postMessage: vi.fn() },
            cobunDesktopHaptic: {
              postMessage: vi.fn(async (msg: unknown) => {
                haptics.push(msg);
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

    const emit = (type: string, detail: Record<string, unknown>) => {
      for (const fn of windowListeners.get(type) ?? []) fn({ detail });
    };

    // No back target on root Task Center -> no orb created, no haptic fired.
    emit("cobun:trackpad-swipe-progress", {
      phase: "move",
      physical: "left",
      systemBack: true,
      progress: 1,
      armed: true,
      x: 840,
      y: 300,
    });
    expect(created).toHaveLength(0);
    expect(haptics).toHaveLength(0);
    emit("cobun:trackpad-swipe-progress", { phase: "cancel", physical: "left", systemBack: true });

    // Open Compare Proposals -> live peel translates sheet, arming fires one haptic, cancel rebounds without closing.
    comparePanel.open = true;
    emit("cobun:trackpad-swipe-progress", {
      phase: "move",
      physical: "left",
      systemBack: true,
      progress: 0.5,
      armed: false,
      x: 840,
      y: 300,
    });
    expect(created).toHaveLength(0);
    expect(comparePanel.classes.has("is-swipe-dragging")).toBe(true);
    expect(comparePanel.classes.has("is-swipe-armed")).toBe(false);
    expect(comparePanel.props.get("--swipe-pull")).toBeTruthy();
    expect(haptics).toHaveLength(0);

    emit("cobun:trackpad-swipe-progress", {
      phase: "move",
      physical: "left",
      systemBack: true,
      progress: 1.05,
      armed: true,
      x: 840,
      y: 300,
    });
    expect(comparePanel.classes.has("is-swipe-armed")).toBe(true);
    expect(haptics).toEqual([{ style: "alignment" }]);

    // Holding while still armed does not spam extra haptics.
    emit("cobun:trackpad-swipe-progress", {
      phase: "move",
      physical: "left",
      systemBack: true,
      progress: 1.2,
      armed: true,
      x: 840,
      y: 300,
    });
    expect(haptics).toHaveLength(1);

    // Cancel rebounds cleanly and leaves comparePanel open.
    emit("cobun:trackpad-swipe-progress", { phase: "cancel", physical: "left", systemBack: true });
    expect(comparePanel.open).toBe(true);
    expect(comparePanel.classes.has("is-swipe-dragging")).toBe(false);
    expect(comparePanel.classes.has("is-swipe-rebound")).toBe(true);

    // Window blur also cleanly rebounds any in-progress drag so a panel can never stay stuck.
    emit("cobun:trackpad-swipe-progress", {
      phase: "move",
      physical: "left",
      systemBack: true,
      progress: 0.8,
      armed: false,
      x: 840,
      y: 300,
    });
    expect(comparePanel.classes.has("is-swipe-dragging")).toBe(true);
    for (const fn of windowListeners.get("blur") ?? []) fn({});
    expect(comparePanel.classes.has("is-swipe-dragging")).toBe(false);
    expect(comparePanel.classes.has("is-swipe-rebound")).toBe(true);

    // Full armed swipe + commit closes comparePanel and triggers directional return motion on #tasksPanel.
    emit("cobun:trackpad-swipe-progress", {
      phase: "move",
      physical: "left",
      systemBack: true,
      progress: 1,
      armed: true,
      x: 840,
      y: 300,
    });
    emit("cobun:trackpad-swipe-progress", { phase: "commit", physical: "left", systemBack: true });
    emit("cobun:trackpad-swipe", { physical: "left", systemBack: true, x: 840, y: 300 });
    expect(comparePanel.open).toBe(false);
    expect(tasksPanel.classes.has("is-swipe-returning")).toBe(true);
    expect(haptics).toHaveLength(2);
  });
});
