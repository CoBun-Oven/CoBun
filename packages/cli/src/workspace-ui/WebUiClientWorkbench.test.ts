import { bindWorkspaceDivider } from "./WebUiDivider.js";
import { runInNewContext } from "node:vm";
import { describe, expect, it, mockTools as vi } from "../../../../scripts/testing/support.mjs";
import { createWorkbenchController } from "./WebUiClientWorkbench.js";
import { createPreviewGeometry } from "./browser-preview/PreviewLayout.js";

function harness(
  width = 1440,
  bodyInit?: { desktop?: string; mode?: string; classes?: string[]; endGap?: number },
) {
  const nodes = new Map<string, ElementStub>();
  let activeElement: ElementStub | null = null;
  const windowListeners = new Map<string, Array<() => void>>();
  const bodyClasses = new Set<string>(bodyInit?.classes ?? []);
  const body = {
    dataset: { desktop: bodyInit?.desktop ?? "", mode: bodyInit?.mode ?? "chat" },
    classList: {
      contains: (key: string) => bodyClasses.has(key),
      add: (key: string) => bodyClasses.add(key),
      remove: (key: string) => bodyClasses.delete(key),
    },
  };
  const focusElement = (element: ElementStub) => {
    activeElement = element;
  };
  class ElementStub {
    hidden = false;
    inert = false;
    isConnected = true;
    clientWidth = width - 260;
    tabIndex = 0;
    textContent = "";
    dataset: Record<string, string> = {};
    parentElement?: ElementStub;
    classes = new Set<string>();
    attributes = new Map<string, string>();
    events = new Map<string, (event: object) => void>();
    style = { setProperty: vi.fn() };
    classList = {
      toggle: (key: string, enabled: boolean) =>
        enabled ? this.classes.add(key) : this.classes.delete(key),
      add: (key: string) => this.classes.add(key),
      remove: (key: string) => this.classes.delete(key),
    };
    getAttribute(key: string) {
      return this.attributes.get(key) ?? null;
    }
    setAttribute(key: string, value: string) {
      this.attributes.set(key, value);
    }
    contains(element: unknown) {
      return element === this;
    }
    focus() {
      focusElement(this);
    }
    closest() {
      return this.inert || this.hidden ? this : null;
    }
    addEventListener(type: string, listener: (event: object) => void) {
      this.events.set(type, listener);
    }
    dispatchEvent = vi.fn();
  }
  const get = (id: string): ElementStub => {
    if (!nodes.has(id)) nodes.set(id, new ElementStub());
    return nodes.get(id)!;
  };
  get("workbench").parentElement = get("workspace");
  get("workbench").hidden = true;
  get("sidebarResizer").setAttribute("aria-valuemax", "320");
  get("browserPreviewFocus").dataset = {
    focusLabel: "Expand",
    splitLabel: "Split view",
  };
  get("browserPreviewButton").focus();
  const runtime = {
    bindWorkspaceDivider,
    geometry: createPreviewGeometry(),
    readWidth: () => 54,
    saveWidth: vi.fn(),
    syncSidebarInteractivity: vi.fn(),
    closeSidebar: vi.fn(),
  };
  const controller = runInNewContext(
    `(${createWorkbenchController.toString()})(runtime)`,
    {
      runtime,
      HTMLElement: ElementStub,
      document: {
        body,
        getElementById: get,
        dispatchEvent: vi.fn(),
        get activeElement() {
          return activeElement;
        },
      },
      window: {
        innerWidth: width,
        addEventListener: (type: string, listener: () => void) => {
          const list = windowListeners.get(type) ?? [];
          list.push(listener);
          windowListeners.set(type, list);
        },
      },
      getComputedStyle: () => ({
        getPropertyValue: (property: string) => {
          if (property === "--sidebar-width") return "244px";
          if (property === "--workbench-end-gap" && bodyInit?.endGap) return bodyInit.endGap + "px";
          return "";
        },
      }),
      Event: class {
        constructor(public type: string) {}
      },
      ResizeObserver: class {
        observe() {}
        disconnect() {}
      },
      CustomEvent: class {
        constructor(
          public type: string,
          public options: unknown,
        ) {}
      },
    },
  ) as ReturnType<typeof createWorkbenchController>;
  return {
    get,
    body,
    controller,
    runtime,
    active: () => activeElement,
    dispatchWindow: (type: string) => {
      for (const listener of windowListeners.get(type) ?? []) listener();
    },
  };
}

describe("nonmodal workbench", () => {
  it("keeps stable panels while switching without making the conversation inert", () => {
    const ui = harness();
    const browser = ui.get("browserPreviewPanel");
    ui.controller.setWorkbench("browser");
    expect(browser.hidden).toBe(false);
    expect(ui.get("conversation").inert).toBe(false);
    expect(ui.get("browserPreviewFocusLabel").textContent).toBe("Expand");
    ui.controller.setWorkbench("changes");
    expect(browser.hidden).toBe(true);
    expect(ui.get("changesPanel").hidden).toBe(false);
    ui.controller.setWorkbench("verification");
    expect(ui.get("changesPanel").hidden).toBe(false);
    expect(ui.get("verificationGroup")).toHaveProperty("open", true);
    expect(ui.get("changesTab").attributes.get("aria-selected")).toBe("true");
    ui.controller.setWorkbench("browser", false);
    expect(ui.get("browserPreviewPanel")).toBe(browser);
    expect(ui.get("browserTab").attributes.get("aria-selected")).toBe("true");
    expect(ui.get("changesTab").tabIndex).toBe(-1);
  });

  it("toggles every module in place without changing the saved split", () => {
    const ui = harness(1320, { desktop: "true", mode: "task" });
    for (const tab of ["files", "run", "changes", "terminal", "context", "artifacts", "browser"]) {
      const button = ui.get(tab + "Tab");
      const clickTwice = () => {
        button.events.get("click")!({ detail: 1 });
        button.events.get("click")!({ detail: 2 });
        button.events.get("dblclick")!({});
      };
      clickTwice();
      expect(ui.get("conversation").inert).toBe(true);
      expect(ui.get("workbench").dataset.tab).toBe(tab);
      expect(ui.get("browserPreviewDivider").hidden).toBe(true);
      clickTwice();
      expect(ui.get("conversation").inert).toBe(false);
      expect(ui.get("workbench").hidden).toBe(false);
      expect(ui.get("browserPreviewDivider").attributes.get("aria-valuenow")).toBe("54");
    }
    expect(ui.runtime.saveWidth).not.toHaveBeenCalled();
  });

  it("never latches expansion when only one pane fits", () => {
    const ui = harness(720, { desktop: "true", mode: "task" });
    ui.controller.setWorkbench("browser");
    ui.get("browserTab").events.get("dblclick")!({});
    expect(ui.get("conversation").inert).toBe(true);
    ui.get("workspace").clientWidth = 1400;
    ui.dispatchWindow("resize");
    expect(ui.get("conversation").inert).toBe(false);
  });

  it("uses roving keyboard tabs and restores the original launcher on hide", () => {
    const ui = harness();
    ui.controller.setWorkbench("browser");
    const preventDefault = vi.fn();
    ui.get("browserTab").events.get("keydown")!({ key: "Home", preventDefault });
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(ui.active()).toBe(ui.get("filesTab"));
    expect(ui.get("filesPanel").hidden).toBe(false);
    ui.get("filesTab").events.get("keydown")!({ key: "ArrowLeft", preventDefault });
    expect(ui.active()).toBe(ui.get("browserTab"));
    ui.get("runTab").events.get("keydown")!({ key: "End", preventDefault });
    expect(ui.active()).toBe(ui.get("browserTab"));
    expect(ui.get("browserPreviewPanel").hidden).toBe(false);
    ui.controller.setWorkbench(null);
    expect(ui.get("workbench").hidden).toBe(true);
    expect(ui.get("conversation").inert).toBe(false);
    expect(ui.active()).toBe(ui.get("browserPreviewButton"));
  });

  it("keeps the sidebar visible in the macOS design width when the Task panes fit", () => {
    const ui = harness(1082);
    ui.controller.setWorkbench("changes");
    expect(ui.get("appShell").classes.has("sidebar-workbench-collapsed")).toBe(false);
    expect(ui.get("conversation").inert).toBe(false);
    ui.get("browserPreviewDivider").events.get("keydown")!({
      key: "ArrowRight",
      preventDefault: vi.fn(),
    });
    expect(ui.runtime.saveWidth).toHaveBeenCalledWith(46);
    ui.controller.setWorkbench("browser");
    expect(ui.get("appShell").classes.has("sidebar-workbench-collapsed")).toBe(true);
  });

  it("can return to the draft from a focused browser without discarding panels", () => {
    const ui = harness(1000);
    ui.controller.setWorkbench("browser");
    expect(ui.get("conversation").inert).toBe(true);
    expect(ui.get("browserPreviewFocus").hidden).toBe(true);
    expect(ui.get("appShell").classes.has("sidebar-workbench-collapsed")).toBe(
      true,
    );
    ui.controller.showConversation();
    expect(ui.get("conversation").inert).toBe(false);
    expect(ui.get("appShell").classes.has("sidebar-workbench-collapsed")).toBe(
      false,
    );
    expect(ui.runtime.saveWidth).not.toHaveBeenCalled();
  });

  it("labels the narrow return action and focuses the draft without discarding panels", () => {
    const ui = harness(1000);
    ui.get("browserPreviewHide").dataset.returnLabel = "返回对话";
    const browser = ui.get("browserPreviewPanel");
    ui.controller.setWorkbench("browser");
    expect(ui.get("browserPreviewHide").attributes.get("aria-label")).toBe(
      "返回对话",
    );
    ui.get("browserPreviewHide").events.get("click")!({});
    expect(ui.get("workbench").hidden).toBe(true);
    expect(ui.active()).toBe(ui.get("prompt"));
    expect(ui.get("conversation").inert).toBe(false);
    ui.controller.setWorkbench("browser", false);
    expect(ui.get("browserPreviewPanel")).toBe(browser);
    expect(ui.runtime.saveWidth).not.toHaveBeenCalled();
  });

  it("uses the same explicit return in expanded mode but preserves split-mode focus restoration", () => {
    const ui = harness();
    ui.controller.setWorkbench("browser");
    expect(ui.get("browserPreviewHide").attributes.get("aria-label")).toBe(
      "Hide workspace",
    );
    ui.get("browserPreviewFocus").events.get("click")!({});
    expect(ui.get("browserPreviewHide").attributes.get("aria-label")).toBe(
      "Back to chat",
    );
    ui.get("browserPreviewHide").events.get("click")!({});
    expect(ui.active()).toBe(ui.get("prompt"));
    ui.controller.setWorkbench("browser");
    ui.get("browserPreviewFocus").events.get("click")!({});
    ui.get("browserPreviewHide").events.get("click")!({});
    expect(ui.active()).toBe(ui.get("prompt"));
    expect(ui.get("browserPreviewHide").attributes.get("aria-label")).toBe(
      "Hide workspace",
    );
  });

  it("reserves the floating panel margin when setting the minimum split", () => {
    const ui = harness(1152, { desktop: "true", mode: "task", endGap: 10 });
    ui.controller.setWorkbench("run");
    const minimum = Number(ui.get("browserPreviewDivider").attributes.get("aria-valuemin"));
    const available = ui.get("workspace").clientWidth;
    expect(available * minimum / 100 - 16).toBeGreaterThanOrEqual(360);
    expect(available * (minimum - 1) / 100 - 16).toBeLessThan(360);
  });

  it("clamps a resized workspace to desktop pane minima and saves only explicit resizing", () => {
    const ui = harness();
    ui.controller.setWorkbench("browser");
    ui.get("browserPreviewDivider").events.get("keydown")!({
      key: "End",
      preventDefault: vi.fn(),
    });
    const percent = Number(
      ui.get("browserPreviewDivider").attributes.get("aria-valuenow"),
    );
    expect(1180 * (1 - percent / 100)).toBeGreaterThanOrEqual(420);
    expect(ui.runtime.saveWidth).toHaveBeenCalledWith(percent);
    ui.controller.setWorkbench("run");
    expect(ui.runtime.saveWidth).toHaveBeenCalledOnce();
  });

  it("keeps the desktop Task workbench collapsed until explicitly opened", () => {
    const ui = harness(1120, { desktop: "true", mode: "task" });
    ui.dispatchWindow("cobun:workspace-mode-changed");
    ui.dispatchWindow("cobun:projects-updated");
    expect(ui.get("workbench").hidden).toBe(true);

    ui.controller.toggleTaskDetails();
    expect(ui.get("workbench").hidden).toBe(false);
    expect(ui.get("runTab").attributes.get("aria-selected")).toBe("true");

    ui.get("browserPreviewHide").events.get("click")!({});
    expect(ui.get("workbench").hidden).toBe(true);
    ui.dispatchWindow("cobun:workspace-mode-changed");
    expect(ui.get("workbench").hidden).toBe(true);
  });

  it("keeps the sidebar and conversation open beside the embedded desktop browser at 1120px", () => {
    const ui = harness(1120, { desktop: "true", mode: "task" });
    ui.controller.setWorkbench("browser");
    expect(ui.get("appShell").classes.has("sidebar-workbench-collapsed")).toBe(false);
    expect(ui.get("conversation").inert).toBe(false);
    expect(ui.get("workbench").hidden).toBe(false);
  });

  it("hides the workbench on divider double-click", () => {
    const ui = harness(1280, { desktop: "true", mode: "task" });
    ui.controller.setWorkbench("run");
    expect(ui.get("workbench").hidden).toBe(false);
    ui.get("browserPreviewDivider").events.get("dblclick")!({});
    expect(ui.get("workbench").hidden).toBe(true);
  });
});
