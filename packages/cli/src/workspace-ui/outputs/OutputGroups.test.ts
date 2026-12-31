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
  it("groups explicit image revisions without relying on filename similarity", () => {
    const paths = ["new.png", "old.jpg"];
    const groups = (prompt: string) =>
      outputGroups({
        key: "edits",
        paths,
        turns: [{ prompt: "画一张", outputs: [paths[1]] }, { prompt, outputs: [paths[0]] }],
      }, []).groups();
    expect(groups("微调上一版的灯光")).toHaveLength(1);
    expect(groups("Please refine the previous image")).toHaveLength(1);
    expect(groups("画一张草图")).toHaveLength(2);
  });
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
  it("preserves explicit branches after setting a cover but not after detaching", () => {
    const refs = {
      key: "edits",
      paths: ["c.png", "b.png", "a.png"],
      turns: [
        { outputs: ["a.png"], prompt: "draw" },
        { outputs: ["b.png"], prompt: "adjust this image" },
        { outputs: ["c.png"], prompt: "edit a.png" },
      ],
    };
    let versions = outputGroups(refs, []);
    expect(versions.source("c.png")).toBe("a.png");
    expect(versions.source("b.png")).toBe("a.png");
    versions.edit(versions.get("a.png")!, "edits", "b.png");
    versions = outputGroups(refs, versions.saved());
    expect(versions.source("c.png")).toBe("a.png");
    versions.detach("a.png");
    expect(versions.source("c.png")).toBe(undefined);
    expect(outputGroups(source, []).source("cat-2.mp4")).toBe(undefined);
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

it("uses recorded parents even outside the loaded transcript and respects manual groups", () => {
  const input = {
    key: "test",
    paths: ["c.png", "b.png", "a.png"],
    turns: [{ prompt: "draw", outputs: ["b.png"] }, { prompt: "edit b.png", outputs: ["c.png"] }],
    sources: [{ path: "c.png", parent: "a.png" }],
  };
  const album = outputGroups(input, []);
  expect(album.source("c.png")).toBe("a.png");
  expect(album.get("c.png")?.paths).toEqual(["c.png", "a.png"]);
  expect(outputGroups(input, [{ paths: ["a.png"] }]).source("c.png")).toBe(undefined);
  expect(outputGroups({ ...input, sources: [{ path: "c.png", parent: null }] }, []).groups())
    .toHaveLength(3);
});
