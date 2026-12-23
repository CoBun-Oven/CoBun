import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { isFreshUiLayoutHandoff, readUiLayoutState, writeUiLayoutState } from "./UiLayoutState.js";

describe("UiLayoutState", () => {
  it("persists and merges sidebar and workbench layout widths across projects", () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-ui-layout-"));
    try {
      expect(readUiLayoutState(root)).toEqual({});
      const first = writeUiLayoutState(
        { sidebarWidth: 268, previewWidth: 48.5, chatTextSize: 18 },
        root,
      );
      expect(first).toEqual({ sidebarWidth: 268, previewWidth: 48.5, chatTextSize: 18 });

      for (const chatTextSize of [11, 22.5, 23]) {
        expect(() => writeUiLayoutState({ chatTextSize }, root)).toThrow();
      }
      expect(readUiLayoutState(root)).toEqual(first);
      const handoffAt = new Date().toISOString();
      const merged = writeUiLayoutState(
        { sidebarCollapsed: false, projectExpanded: true, workbenchTab: "changes", handoffAt },
        root,
      );
      expect(merged).toEqual({
        chatTextSize: 18,
        sidebarWidth: 268,
        previewWidth: 48.5,
        sidebarCollapsed: false,
        projectExpanded: true,
        workbenchTab: "changes",
        handoffAt,
      });
      expect(readUiLayoutState(root)).toEqual(merged);
      expect(isFreshUiLayoutHandoff(merged, Date.parse(handoffAt) + 5_000)).toBe(true);
      expect(isFreshUiLayoutHandoff(merged, Date.parse(handoffAt) + 30_000)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
