import { describe, it, expect } from "../../../../../scripts/testing/support.mjs";
import { compareOutputs, arrangeOutputs, fitOutput, resizeOutput } from "./OutputLayout.js";

describe("output canvas", () => {
  it("packs mixed orientations without clipping or covering another result", () => {
    for (const width of [182, 330, 820, 1260]) {
      for (const n of [1, 2, 3, 4, 7, 26, 80]) {
        const ratios = Array.from({ length: n }, (_, i) => [16 / 9, 1, .5, 1.25][i % 4]);
        const { boxes, height } = arrangeOutputs(width, 545, ratios);
        expect(boxes).toHaveLength(n);
        expect(
          boxes.every(({ x, y, w, h }, i) =>
            x >= -.01 && y >= -.01 && w > 0 && h > 0 && x + w <= width + .01
            && y + h <= height + .01 && Math.abs(w / h - ratios[i]) < .001
            && boxes.slice(i + 1).every(b => b.x >= x + w + 13 || b.y >= y + h + 13)
          ),
        ).toBe(true);
      }
    }
  });
  it("anchors each opposite corner and maintains the aspect ratio at the bounds", () => {
    const start = { x: 100, y: 80, w: 200, h: 100 };
    for (const corner of ["nw", "ne", "sw", "se"]) {
      const west = corner.endsWith("w"), north = corner.startsWith("n");
      const result = resizeOutput(start, corner, west ? -300 : 300, north ? -200 : 200, 400, 260);
      expect(result).toEqual({ x: west ? -100 : 100, y: north ? -20 : 80, w: 400, h: 200 });
      expect(resizeOutput(start, corner, west ? 40 : -40, north ? 20 : -20, 400, 260)).toEqual({
        x: west ? 140 : 100,
        y: north ? 100 : 80,
        w: 160,
        h: 80,
      });
    }
  });
  it("keeps outlying coordinates when constraining the size of a preview", () => {
    expect(fitOutput({ x: 333, y: -50, w: 500, h: 250 }, 320, 120, 2)).toEqual({
      x: 333,
      y: -50,
      w: 240,
      h: 120,
    });
  });
});

it("fits both versions on one shared curtain and maximizes intact side-by-side previews", () => {
  const shared = compareOutputs(320, 480, 16 / 9, 1, true);
  expect(shared.boxes).toEqual([{ x: 0, y: 80, w: 320, h: 320 }, { x: 0, y: 80, w: 320, h: 320 }]);
  expect(compareOutputs(320, 480, 1, 16 / 9, true)).toEqual(shared);
  expect(compareOutputs(600, 500, 2, 2, false).boxes[1].y).toBeGreaterThan(0);
  expect(compareOutputs(440, 500, .5, .5, false).boxes[1].x).toBeGreaterThan(0);
  for (const w of [1, 280, 1120])
    for (const h of [1, 240, 740]) {
      const [a, b] = compareOutputs(w, h, .45, 2.1, false).boxes;
      expect(a.w > 0 && a.h > 0 && b.x + b.w <= w && b.y + b.h <= h).toBe(true);
      expect(a.w <= b.x || a.h <= b.y).toBe(true);
    }
});
