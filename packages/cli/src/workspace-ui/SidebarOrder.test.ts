import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { mergeSidebarOrder } from "../workspace-protocol/SidebarOrder.js";
import { createSidebarOrder } from "./SidebarOrder.js";
import { sidebarMotion } from "./SidebarDrag.js";

describe("sidebar interactions", () => {
  it("retains a local move when a larger snapshot replaces a preview", async () => {
    const writes: string[][] = [];
    const state = createSidebarOrder(
      async patch => {
        writes.push(patch.ids);
      },
      () => {},
      mergeSidebarOrder,
    );
    const scope = "project:example";
    state.restore([[scope, ["a", "b"]]]);
    state.move(scope, ["b", "a"], 1, 0);
    state.restore([[scope, ["a", "hidden", "b", "c"]]]);
    const sorted = state.arrange(scope, ["d", "a", "b", "c", "hidden"].map(id => ({ id })));
    expect(sorted.map(row => row.id)).toEqual(["b", "hidden", "a", "c", "d"]);
    await state.flush();
    expect(writes).toEqual([["b", "a"], ["d"]]);
  });
  it("serializes quick drops and continues after a failed write", async () => {
    const sequence: string[] = [];
    const state = createSidebarOrder(
      async patch => {
        sequence.push("start " + patch.ids.join(""));
        await Promise.resolve();
        if (patch.seed) throw new Error("offline");
        sequence.push("finish " + patch.ids.join(""));
      },
      () => sequence.push("warning"),
      mergeSidebarOrder,
    );
    state.arrange("chat", [{ id: "a" }, { id: "b" }]);
    state.move("chat", ["b", "a"], 1, 0);
    state.move("chat", ["a", "b"], 0, 1);
    await state.flush();
    expect(sequence).toEqual([
      "start ab",
      "warning",
      "start ba",
      "finish ba",
      "start ab",
      "finish ab",
    ]);
  });
  it("carries a drag in both directions across the transport size limit", async () => {
    const original = Array.from({ length: 2200 }, (_, i) => String(i));
    let saved = original;
    const sizes: number[] = [];
    const state = createSidebarOrder(
      async patch => {
        sizes.push(patch.ids.length);
        saved = mergeSidebarOrder(saved, patch.ids);
      },
      () => {},
      mergeSidebarOrder,
    );
    state.restore([["chat", original]]);
    const down = [...original.slice(1), original[0]];
    state.move("chat", down, 0, 2199);
    await state.flush();
    expect(saved).toEqual(down);
    state.move("chat", original, 2199, 0);
    await state.flush();
    expect(saved).toEqual(original);
    expect(Math.max(...sizes)).toBe(1000);
  });
  it("adds resistance beyond the left edge and limits the visible overhang", () => {
    const { overhang } = sidebarMotion();
    expect(overhang(-44)).toBe(22);
    expect(overhang(-88)).toBeGreaterThan(overhang(-44));
    expect(overhang(-88)).toBeLessThan(2 * overhang(-44));
    expect(overhang(-10000)).toBe(44);
  });
  it("clears the pin gesture as soon as the card returns inside the window", () => {
    const { offset, overhang } = sidebarMotion();
    const drag = (travel: number) => overhang(18 + offset(-travel, 210));
    expect(drag(90)).toBeGreaterThan(0);
    expect(drag(42)).toBe(1);
    expect(drag(40)).toBe(0);
    expect(drag(39)).toBe(0);
    expect(drag(-20)).toBe(0);
  });
  it("softens horizontal travel and blends the lifted card faster near its slot", () => {
    const { offset, attraction, factor } = sidebarMotion();
    expect(offset(200, 210) > offset(100, 210)).toBe(true);
    expect(offset(200, 210) < 2 * offset(100, 210)).toBe(true);
    expect(attraction(5)).toBe(0);
    expect(attraction(20)).toBe(1);
    expect(factor(0)).toBe(0);
    expect(factor(10) > factor(20) - factor(10)).toBe(true);
    expect(factor(400)).toBe(1);
  });
});
