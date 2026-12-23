import { describe, it, expect } from "../../../../../scripts/testing/support.mjs";
import { outputGroups, albumLayout } from "./OutputGroups.js";

describe("output albums", () => {
  const source = {
    key: "session",
    paths: ["cat-3.png", "cat-2.mp4", "cat.mp4", "notes.md", "cat.png"],
    turns: [
      { prompt: "画猫并写说明", outputs: ["cat.png", "notes.md"] },
      { prompt: "基于 cat.png 生成视频", outputs: ["cat.mp4"] },
      { prompt: "再来一段", outputs: ["cat-2.mp4"] },
      { prompt: "画另一只猫", outputs: ["cat-3.png"] },
    ],
  };
  it("follows a batch, explicit source and continuation, leaving similar names apart", () => {
    const groups = outputGroups(source, []);
    expect(groups.groups().map(g => g.paths)).toEqual([
      source.paths.slice(0, 1),
      source.paths.slice(1),
    ]);
    expect(groups.get("cat.png")?.cover).toBe("cat-2.mp4");
    expect(groups.saved()).toEqual([]);
    const turns = [source.turns[1], { prompt: "再来一张海报", outputs: ["cat-3.png"] }];
    expect(outputGroups({ ...source, turns }, []).groups()).toHaveLength(5);
  });
  it("does not guess between multiple candidates or across an intervening request", () => {
    for (const prompt of ["再来一张", "cat.png 和 notes.md", "big-cat.png", "cat.png.bak"]) {
      const turns = [source.turns[0], { prompt, outputs: ["cat.mp4"] }];
      expect(outputGroups({ ...source, turns }, []).get("cat.mp4")?.paths).toEqual(["cat.mp4"]);
    }
    const turns = [source.turns[1], { prompt: "hi", outputs: [] }, source.turns[2]];
    expect(outputGroups({ ...source, turns }, []).groups()).toHaveLength(5);
  });
  it("keeps manual edits, detached items and dissolved groups across reconstruction", () => {
    let model = outputGroups(source, []);
    const merged = model.join("cat-3.png", "cat.mp4");
    model.edit(merged, " 猫 ", "cat.png");
    model.detach("cat.mp4");
    model = outputGroups(source, model.saved());
    expect(model.get("cat.mp4")?.paths).toEqual(["cat.mp4"]);
    const group = model.get("cat.png")!;
    expect(group.name).toBe("猫");
    expect(group.cover).toBe("cat.png");
    expect(group.paths).toHaveLength(4);
    model.dissolve(group);
    expect(outputGroups(source, model.saved()).groups()).toHaveLength(5);
  });
  it("ignores unknown and duplicate paths in stored preferences", () => {
    const model = outputGroups(source, [
      null,
      {},
      { paths: ["cat.png", 1, "secret.png", "cat.png"], cover: "secret.png" },
      { paths: ["cat.png", "cat.mp4"] },
    ]);
    expect(model.get("secret.png")).toBe(undefined);
    expect(model.get("cat.png")?.paths).toEqual(["cat.png"]);
    expect(model.get("cat.png")?.cover).toBe("cat.png");
  });
  it("keeps natural proportions, top-aligned small sets and non-overlapping long columns", () => {
    for (const width of [180, 330, 550])
      for (const n of [1, 2, 3, 4, 25, 80]) {
        const ratios = Array.from({ length: n }, (_, i) => [1.75, .5, 1, .3][i % 4]);
        const { boxes, height } = albumLayout(width, 530, ratios);
        expect(boxes).toHaveLength(n);
        expect(
          boxes.every(({ x, y, w, h }, i) =>
            x >= -.01 && y >= -.01 && x + w <= width + .01 && y + h <= height + .01
            && Math.abs(w / h - ratios[i]) < .001
            && boxes.slice(i + 1).every(b =>
              b.x >= x + w + 11 || b.x + b.w <= x - 11 || b.y >= y + h + 11
            )
          ),
        ).toBe(true);
        expect(boxes[0].y).toBe(0);
      }
  });
});
