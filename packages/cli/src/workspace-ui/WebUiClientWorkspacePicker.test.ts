import { runInNewContext } from "node:vm";
import { describe, expect, it, mockTools as vi } from "../../../../scripts/testing/support.mjs";
import {
  bindTaskWorkspacePicker,
  type TaskWorkspacePickerDeps,
  type TaskWorkspacePickerHandle,
  type TaskWorkspaceStatus,
} from "./WebUiClientWorkspacePicker.js";

class MockNode {
  hidden = false;
  textContent = "";
  innerHTML = "";
  title = "";
  value = "";
  dataset: Record<string, string> = {};
  children: MockNode[] = [];
  attributes = new Map<string, string>();
  classes = new Set<string>();
  listeners = new Map<string, Array<(event: MockEvent) => void>>();
  classList = {
    toggle: (key: string, enabled: boolean) =>
      enabled ? this.classes.add(key) : this.classes.delete(key),
    contains: (key: string) => this.classes.has(key),
  };

  setAttribute(key: string, value: string) {
    this.attributes.set(key, value);
  }
  getAttribute(key: string) {
    return this.attributes.get(key) ?? null;
  }
  append(...items: MockNode[]) {
    this.children.push(...items);
  }
  replaceChildren(...items: MockNode[]) {
    this.children = [...items];
  }
  contains(node: unknown): boolean {
    if (node === this) return true;
    return this.children.some((child) => child.contains(node));
  }
  closest(selector: string): MockNode | null {
    if (selector === "[data-workspace-project-path]" && this.dataset.workspaceProjectPath) {
      return this;
    }
    return null;
  }
  addEventListener(type: string, listener: (event: MockEvent) => void) {
    const group = this.listeners.get(type) ?? [];
    group.push(listener);
    this.listeners.set(type, group);
  }
  emit(type: string, event: MockEvent = {}) {
    if (!event.target) event.target = this;
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
  focus = vi.fn();
}

interface MockEvent {
  target?: unknown;
  key?: string;
  preventDefault?: () => void;
  stopPropagation?: () => void;
}

function createHarness(initialStatus: TaskWorkspaceStatus) {
  const nodes = new Map<string, MockNode>();
  const get = (id: string) => {
    if (!nodes.has(id)) nodes.set(id, new MockNode());
    return nodes.get(id)!;
  };
  const bar = get("taskWorkspaceBar");
  const trigger = get("taskWorkspaceTrigger");
  const label = get("taskWorkspaceLabel");
  const menu = get("taskWorkspaceMenu");
  const search = get("taskWorkspaceSearch");
  const list = get("taskWorkspaceList");
  const openFolder = get("taskWorkspaceOpenFolder");
  const noneButton = get("taskWorkspaceNone");
  menu.hidden = true;
  bar.append(trigger, menu);
  menu.append(search, list, openFolder, noneButton);

  let status = initialStatus;
  const launchProject = vi.fn();
  const pickProjectFolder = vi.fn();
  const showWorkspaceMode = vi.fn();
  const windowListeners = new Map<string, Array<() => void>>();

  const deps: TaskWorkspacePickerDeps = {
    createHover: () => ({ enter: vi.fn(), leave: vi.fn(), clear: vi.fn() }),
    isReady: () => true,
    getStatus: () => ({ ...status, defaultTaskPath: "/Users/test/.cobun/default-task" }),
    getChatPath: () => "/Users/test/.cobun/chats",
    projectPathKey: (value) => value.replace(/\\/g, "/").replace(/\/+$/, ""),
    launchProject,
    createTask: vi.fn(),
    pickProjectFolder,
    showWorkspaceMode,
    folderIconSvg: "<svg></svg>",
    noProjectLabel: "Work without a project",
    emptySearchLabel: "No matching projects",
  };

  const controller = runInNewContext(`(${bindTaskWorkspacePicker.toString()})(deps)`, {
    deps,
    Element: MockNode,
    Node: MockNode,
    document: {
      getElementById: get,
      createElement: () => new MockNode(),
      addEventListener: () => {},
    },
    window: {
      addEventListener: (type: string, fn: () => void) => {
        const group = windowListeners.get(type) ?? [];
        group.push(fn);
        windowListeners.set(type, group);
      },
    },
  }) as TaskWorkspacePickerHandle;

  return {
    controller,
    trigger,
    label,
    menu,
    search,
    list,
    openFolder,
    noneButton,
    launchProject,
    pickProjectFolder,
    showWorkspaceMode,
    setStatus(next: TaskWorkspaceStatus) {
      status = next;
      for (const fn of windowListeners.get("cobun:projects-updated") ?? []) fn();
    },
  };
}

describe("WebUiClientWorkspacePicker", () => {
  it("shows no-project label in chat workspace and updates when switching projects", () => {
    const ui = createHarness({
      workspace: "/Users/test/.cobun/chats",
      projects: [
        { id: "p1", name: "CoBun", path: "/repo/CoBun", available: true },
        {
          id: "p2",
          name: "Archived",
          path: "/repo/Old",
          available: true,
          archivedAt: "2026-01-01",
        },
      ],
    });

    expect(ui.label.textContent).toBe("Work without a project");
    expect(ui.noneButton.classes.has("is-active")).toBe(true);
    expect(ui.list.children).toHaveLength(1);
    expect(ui.list.children[0]?.dataset.workspaceProjectPath).toBe("/repo/CoBun");

    ui.setStatus({
      workspace: "/repo/CoBun",
      projects: [{ id: "p1", name: "CoBun", path: "/repo/CoBun", available: true }],
    });
    expect(ui.label.textContent).toBe("CoBun");
    expect(ui.noneButton.classes.has("is-active")).toBe(false);
    expect(ui.list.children[0]?.classes.has("is-active")).toBe(true);
  });

  it("filters projects by search query and launches the selected project", () => {
    const ui = createHarness({
      workspace: "/Users/test/.cobun/chats",
      projects: [
        { id: "p1", name: "CoBun", path: "/repo/CoBun", available: true },
        { id: "p2", name: "Thoth", path: "/repo/Thoth", available: true },
      ],
    });

    ui.trigger.emit("click");
    expect(ui.menu.hidden).toBe(false);
    expect(ui.search.focus).toHaveBeenCalledTimes(1);

    ui.search.value = "tho";
    ui.search.emit("input");
    expect(ui.list.children).toHaveLength(1);
    expect(ui.list.children[0]?.dataset.workspaceProjectPath).toBe("/repo/Thoth");

    ui.list.emit("click", { target: ui.list.children[0] });
    expect(ui.menu.hidden).toBe(true);
    expect(ui.launchProject).toHaveBeenCalledWith("/repo/Thoth", ui.trigger);
  });

  it("opens folder dialog and switches to no-project Task mode", () => {
    const ui = createHarness({
      workspace: "/repo/CoBun",
      projects: [{ id: "p1", name: "CoBun", path: "/repo/CoBun", available: true }],
    });

    ui.trigger.emit("click");
    ui.openFolder.emit("click");
    expect(ui.menu.hidden).toBe(true);
    expect(ui.pickProjectFolder).toHaveBeenCalledWith(ui.trigger, false);

    ui.trigger.emit("click");
    ui.noneButton.emit("click");
    expect(ui.launchProject).toHaveBeenCalledWith(
      "/Users/test/.cobun/default-task",
      ui.trigger,
      true,
    );
    ui.setStatus({ workspace: "/Users/test/.cobun/default-task" });
    expect(ui.label.textContent).toBe("Work without a project");
    ui.noneButton.emit("click");
    expect(ui.launchProject).toHaveBeenCalledTimes(1);
    expect(ui.showWorkspaceMode).toHaveBeenCalledWith("task", false);
  });
});
