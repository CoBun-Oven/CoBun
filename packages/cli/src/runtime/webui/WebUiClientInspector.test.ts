import { runInNewContext } from "node:vm";
import { describe, expect, it, mockTools as vi } from "../../../../../scripts/testing/support.mjs";
import { WEB_UI_CLIENT_INSPECTOR_SCRIPT } from "./WebUiClientInspector.js";

function settingsHarness() {
  const ids = ["settingsGeneral", "settingsModels", "settingsCapabilities"];
  const buttons = ids.map((id, index) => {
    const attributes = new Map([["aria-selected", String(index === 0)]]);
    return {
      dataset: { settingsTarget: id },
      textContent: id,
      tabIndex: index === 0 ? 0 : -1,
      attributes,
      setAttribute: (key: string, value: string) => attributes.set(key, value),
      focus: vi.fn(),
      scrollIntoView: vi.fn(),
      getClientRects: () => [true],
    };
  });
  const sections = ids.map((id, index) => ({ id, hidden: index !== 0, focus: vi.fn() }));
  const content = { scrollTop: 0 };
  const title = { textContent: ids[0] };
  const panel = {
    querySelectorAll: () => buttons,
    querySelector: () => title,
    contains: (element: unknown) => sections.includes(element as (typeof sections)[number]),
  };
  const controller = runInNewContext(
    WEB_UI_CLIENT_INSPECTOR_SCRIPT + "\n({ navigateSettingsSection, handleSettingsTabKeydown });",
    {
      elements: { settingsPanel: panel, inspectorContent: content },
      state: {},
      syncSidebarInteractivity: vi.fn(),
      syncScrollAffordance: vi.fn(),
      setWorkbench: vi.fn(),
      Event: class {},
      document: {
        dispatchEvent: vi.fn(),
        getElementById: (id: string) => sections.find(section => section.id === id),
      },
    },
  ) as {
    navigateSettingsSection: (id: string) => void;
    handleSettingsTabKeydown: (event: object) => void;
  };
  return { controller, buttons, sections, title, content };
}

describe("settings sheet pane navigation", () => {
  it("shows only the chosen pane, updates the heading, and moves focus into its controls", () => {
    const ui = settingsHarness();
    ui.controller.navigateSettingsSection("settingsModels");
    expect(ui.sections.map(section => section.hidden)).toEqual([true, false, true]);
    expect(ui.buttons[1].attributes.get("aria-selected")).toBe("true");
    expect(ui.buttons.map(button => button.tabIndex)).toEqual([-1, 0, -1]);
    expect(ui.title.textContent).toBe("settingsModels");
    expect(ui.sections[1].focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it("preserves each pane's scroll position", () => {
    const ui = settingsHarness();
    ui.content.scrollTop = 85;
    ui.controller.navigateSettingsSection("settingsCapabilities");
    expect(ui.content.scrollTop).toBe(0);
    ui.content.scrollTop = 120;
    ui.controller.navigateSettingsSection("settingsGeneral");
    expect(ui.content.scrollTop).toBe(85);
    ui.controller.navigateSettingsSection("settingsCapabilities");
    expect(ui.content.scrollTop).toBe(120);
  });

  it("keeps keyboard navigation on the tab bar and wraps to visible tabs", () => {
    const ui = settingsHarness();
    ui.buttons[1].getClientRects = () => [];
    const preventDefault = vi.fn();
    ui.controller.handleSettingsTabKeydown({
      target: ui.buttons[0],
      key: "ArrowRight",
      preventDefault,
    });
    expect(preventDefault).toHaveBeenCalled();
    expect(ui.buttons[2].focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(ui.sections[2].hidden).toBe(false);
    expect(ui.sections[2].focus).not.toHaveBeenCalled();
  });

  it("ignores absent destinations", () => {
    const ui = settingsHarness();
    ui.controller.navigateSettingsSection("missing");
    expect(ui.sections.map(section => section.hidden)).toEqual([false, true, true]);
    for (const section of ui.sections) expect(section.focus).not.toHaveBeenCalled();
  });
});
