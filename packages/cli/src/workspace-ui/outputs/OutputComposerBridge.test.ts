import { runInNewContext } from "node:vm";
import { describe, expect, it, mockTools as vi } from "../../../../../scripts/testing/support.mjs";
import { createOutputComposerDrop, insertOutputReference } from "./OutputComposerBridge.js";

describe("insertOutputReference", () => {
  it("inserts backticked path with trailing space into an empty prompt", () => {
    expect(insertOutputReference("", "healing-cat.png")).toEqual({
      value: "`healing-cat.png` ",
      cursor: 18,
      inserted: true,
    });
  });

  it("inserts at selection range with clean spacing and deduplicates repeated cites", () => {
    const mid = insertOutputReference("把色调调暖", "out/cat.png", 1, 1);
    expect(mid).toEqual({
      value: "把 `out/cat.png` 色调调暖",
      cursor: 16,
      inserted: true,
    });

    const dup = insertOutputReference(mid.value, "out/cat.png");
    expect(dup).toEqual({
      value: "把 `out/cat.png` 色调调暖",
      selectStart: 2,
      cursor: 15,
      inserted: false,
    });
  });

  it("appends cleanly after existing text when no selection range is supplied", () => {
    expect(insertOutputReference("继续微调这张图", "poster.webp")).toEqual({
      value: "继续微调这张图 `poster.webp` ",
      cursor: 22,
      inserted: true,
    });
  });
});

describe("createOutputComposerDrop", () => {
  it("highlights #composer only when dragged outside #workbench onto the composer", () => {
    const onCite = vi.fn();
    const classes = new Set<string>();
    const composer = {
      hidden: false,
      classList: {
        toggle: (name: string, force?: boolean) => {
          if (force) classes.add(name);
          else classes.delete(name);
        },
        remove: (name: string) => classes.delete(name),
      },
      getBoundingClientRect: () => ({
        left: 260,
        top: 620,
        right: 720,
        bottom: 720,
        width: 460,
        height: 100,
      }),
    };
    const conversation = {
      hidden: false,
      hasAttribute: () => false,
    };
    const workbench = {
      hidden: false,
      getBoundingClientRect: () => ({
        left: 760,
        top: 0,
        right: 1240,
        bottom: 760,
        width: 480,
        height: 760,
      }),
    };
    const bodyChildren: unknown[] = [];
    const drop = runInNewContext(
      `(${createOutputComposerDrop.toString()})({ t: (_en, zh) => zh, workbench, onCite })`,
      {
        workbench,
        onCite,
        window: { innerWidth: 1240, innerHeight: 760 },
        document: {
          body: {
            append: (el: unknown) => bodyChildren.push(el),
          },
          getElementById: (id: string) =>
            id === "composer" ? composer : id === "conversation" ? conversation : null,
          createElement: () => ({
            className: "",
            hidden: true,
            textContent: "",
            isConnected: false,
            offsetWidth: 160,
            offsetHeight: 28,
            style: { left: "", top: "" },
            classList: {
              toggle: vi.fn(),
              remove: vi.fn(),
            },
            remove: vi.fn(),
          }),
        },
      },
    ) as ReturnType<typeof createOutputComposerDrop>;

    // Inside workbench: should stay inactive.
    expect(drop.update("healing-cat.png", 900, 320)).toEqual({ outside: false, ready: false });
    expect(classes.has("is-dragging")).toBe(false);

    // Outside workbench, over message history (not yet over composer): shows floating cue, not ready.
    expect(drop.update("healing-cat.png", 480, 300)).toEqual({ outside: true, ready: false });
    expect(classes.has("is-dragging")).toBe(false);
    expect(bodyChildren.length).toBe(1);

    // Over composer: lights up #composer and cites on release.
    expect(drop.update("healing-cat.png", 480, 660)).toEqual({ outside: true, ready: true });
    expect(classes.has("is-dragging")).toBe(true);
    expect(drop.finish("healing-cat.png", 480, 660)).toBe(true);
    expect(classes.has("is-dragging")).toBe(false);
    expect(onCite).toHaveBeenCalledWith("healing-cat.png");
  });
});
