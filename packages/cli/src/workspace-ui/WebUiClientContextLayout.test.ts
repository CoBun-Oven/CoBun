import { runInNewContext } from "node:vm";
import { describe, expect, it, mockTools as vi } from "../../../../scripts/testing/support.mjs";
import { createContextPickerLayout } from "./WebUiClientContextLayout.js";
import { contextFileBadge, contextFileParts } from "./WebUiClientContext.js";

function layoutHarness() {
  const events = new Map<string, (event: { target: unknown }) => void>();
  const panel = {
    hidden: false,
    style: {} as Record<string, string>,
    offsetWidth: 296,
    offsetHeight: 260,
    contains: (target: unknown) => target === panel,
  };
  const trigger = { top: 270, bottom: 306, left: 280 };
  const viewport = {
    width: 320,
    height: 360,
    offsetTop: 0,
    offsetLeft: 0,
    addEventListener: (name: string, callback: () => void) =>
      events.set("viewport-" + name, callback),
  };
  const append = vi.fn();
  let resized = () => {};
  const position = runInNewContext(
    `(${createContextPickerLayout.toString()})(elements)`,
    {
      elements: {
        contextPicker: panel,
        contextPickerButton: { getBoundingClientRect: () => trigger },
      },
      window: {
        visualViewport: viewport,
        addEventListener: (name: string, callback: () => void) => events.set(name, callback),
      },
      document: {
        body: { append },
        addEventListener: (
          name: string,
          callback: (event: { target: unknown }) => void,
        ) => events.set("document-" + name, callback),
      },
      ResizeObserver: class {
        constructor(callback: () => void) {
          resized = callback;
        }
        observe() {}
      },
      Node: Object,
    },
  ) as () => void;
  return {
    panel,
    trigger,
    viewport,
    events,
    append,
    position,
    resize: () => resized(),
  };
}

describe("context picker layout", () => {
  it("labels root files and normalizes Windows paths without losing their directories", () => {
    expect(contextFileParts("README.md", "Workspace")).toEqual({
      name: "README.md",
      directory: "Workspace",
    });
    expect(contextFileParts("src\\runtime\\index.ts", "Workspace")).toEqual({
      name: "index.ts",
      directory: "src/runtime",
    });
    expect(contextFileBadge("tokens.ts")).toBe("TS");
    expect(contextFileBadge("README.md")).toBe("MD");
    expect(contextFileBadge("report.pdf")).toBe("PDF");
    expect(contextFileBadge("Makefile")).toBe("FILE");
    expect(contextFileBadge(".env")).toBe("FILE");
  });
  it("anchors cleanly above the composer card without overlapping the textarea", () => {
    const panel = {
      hidden: false,
      style: {} as Record<string, string>,
      offsetWidth: 520,
      offsetHeight: 360,
      contains: () => false,
    };
    const composer = {
      getBoundingClientRect: () => ({ top: 700, bottom: 820, left: 320 }),
      closest: () => null,
    };
    const position = runInNewContext(
      `(${createContextPickerLayout.toString()})(elements)`,
      {
        elements: {
          contextPicker: panel,
          contextPickerButton: {
            getBoundingClientRect: () => ({ top: 775, bottom: 805, left: 410 }),
            closest: (selector: string) => (selector === ".composer" ? composer : null),
          },
        },
        window: {
          visualViewport: {
            width: 1280,
            height: 860,
            offsetTop: 0,
            offsetLeft: 0,
            addEventListener: () => {},
          },
          addEventListener: () => {},
        },
        document: {
          body: { append: () => {} },
          addEventListener: () => {},
        },
        ResizeObserver: class {
          observe() {}
        },
        Node: Object,
      },
    ) as () => void;
    position();
    expect(panel.style.left).toBe("320px");
    expect(panel.style.top).toBe("330px");
    expect(Number.parseFloat(panel.style.top) + panel.offsetHeight).toBeLessThanOrEqual(690);
  });
  it("escapes the clipped composer and fits a short viewport", () => {
    const ui = layoutHarness();
    expect(ui.append).toHaveBeenCalledWith(ui.panel);
    ui.position();
    expect(ui.panel.style).toEqual({
      width: "296px",
      maxHeight: "336px",
      left: "12px",
      top: "88px",
    });
  });

  it("repositions after content changes and a keyboard shrinks the visual viewport", () => {
    const ui = layoutHarness();
    ui.panel.offsetHeight = 180;
    ui.resize();
    expect(ui.panel.style.top).toBe("81px");
    Object.assign(ui.viewport, { height: 220, offsetTop: 80 });
    ui.events.get("viewport-resize")?.({ target: ui.viewport });
    expect(ui.panel.style.maxHeight).toBe("196px");
    expect(ui.panel.style.top).toBe("108px");
  });

  it("does not reposition a closed picker or react to its own result scrolling", () => {
    const ui = layoutHarness();
    ui.panel.hidden = true;
    ui.position();
    expect(ui.panel.style).toEqual({});
    ui.panel.hidden = false;
    ui.events.get("document-scroll")?.({ target: ui.panel });
    expect(ui.panel.style).toEqual({});
    ui.events.get("document-scroll")?.({ target: {} });
    expect(ui.panel.style.left).toBe("12px");
  });
});
