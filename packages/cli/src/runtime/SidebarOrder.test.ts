import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sidebarPinKey, sidebarPinOwner } from "../workspace-protocol/SidebarOrder.js";
import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import {
  saveSidebarOrder,
  readSidebarOrder,
  orderedRows,
  SidebarOrderPatch,
} from "./SidebarOrder.js";

describe("local sidebar preferences", () => {
  it("merges filtered moves without losing hidden rows, new chats or independent scopes", async () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-order-"));
    try {
      writeFileSync(join(root, "sidebar-order.json"), "{");
      expect(readSidebarOrder(root).size).toBe(0);
      await saveSidebarOrder({ scope: "projects", ids: ["a", "pinned", "b", "archived"] }, root);
      await Promise.all([
        saveSidebarOrder({ scope: "projects", ids: ["b", "a"] }, root),
        saveSidebarOrder({ scope: "project:a", ids: ["first", "last"] }, root),
        saveSidebarOrder({ scope: "chat", ids: ["last", "first"] }, root),
        saveSidebarOrder({ scope: "pins", ids: ["c9_project_a_first", "p_a"] }, root),
        saveSidebarOrder({ scope: "chat-pins", ids: ["c4_chat_first"] }, root),
      ]);
      await saveSidebarOrder({ scope: "projects", seed: true, ids: ["a", "b", "new"] }, root);
      const restored = readSidebarOrder(root);
      expect(restored.get("projects")).toEqual(["b", "pinned", "a", "archived", "new"]);
      expect(restored.get("project:a")).toEqual(["first", "last"]);
      expect(restored.get("chat")).toEqual(["last", "first"]);
      expect(restored.get("pins")).toEqual(["c9_project_a_first", "p_a"]);
      expect(restored.get("chat-pins")).toEqual(["c4_chat_first"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it("keeps identical chat IDs separate when a pin changes between preview and active rows", () => {
    const a = sidebarPinKey("project:a_b", "same");
    const b = sidebarPinKey("project:a", "b_same");
    expect(a).not.toBe(b);
    expect(sidebarPinOwner(a)).toBe("project:a_b");
    expect(sidebarPinOwner(b)).toBe("project:a");
    expect(sidebarPinOwner(sidebarPinKey("projects", "same"))).toBeUndefined();
    expect(sidebarPinOwner(sidebarPinKey("standalone", "same"))).toBe("standalone");
  });
  it("rejects duplicate IDs, paths and unsupported preference fields", () => {
    for (const data of [
      { scope: "projects", ids: ["a", "a"] },
      { scope: "project:../x", ids: ["a"] },
      { scope: "chat", ids: ["/private"] },
      { scope: "chat", ids: ["a"], path: "/tmp" },
    ]) {
      expect(SidebarOrderPatch.safeParse(data).success).toBe(false);
    }
  });
  it("applies explicit ranks before truncating project previews", () => {
    const rows = Array.from({ length: 65 }, (_, index) => ({ id: String(index) }));
    const first = orderedRows(rows, ["61", "60"]).slice(0, 12);
    expect(first.slice(0, 3)).toEqual([rows[61], rows[60], rows[0]]);
  });
});
