import { expect, it } from "../../../../scripts/testing/support.mjs";
import { imageReference, type ImageTurn } from "./ImageReference.js";

function saved(path: string) {
  return {
    status: "success",
    toolName: "generate_image",
    outputJson: JSON.stringify({
      ok: true,
      metadata: { imageSha256: "e".repeat(64) },
      data: { path, status: "saved" },
    }),
  };
}
const history = ["cat.png", "黑 cat.png", "飞鸟.jpg", "blue.webp"].map(saved);
const resolve = (text: string, calls: ImageTurn["calls"] = () => history) =>
  imageReference({ content: [{ type: "text", text }], calls });
const missing = { kind: "unavailable" };

it("distinguishes output names and negated edits without querying any history", () => {
  const unexpected = () => {
    throw Error("No previous image should be considered");
  };
  for (const prompt of [
    "Generate a poster about climate change",
    "Draw a lake and save as cat.png",
    "另画一张，另存为 飞鸟.jpg",
    "不要使用原图，把场景改成海边",
    "不用参考上一张，改成新主题",
    "不要參考上一張，改成新主題",
    "Change the theme without using the previous image",
    "Edit from scratch, ignore the original",
  ]) expect(resolve(prompt, unexpected)).toBeUndefined();
});

it("selects only the exact named image or an unambiguous ordinal", () => {
  expect(resolve("把黑 cat.png改成红色，保存为 result.png")).toMatchObject({ path: "黑 cat.png" });
  expect(resolve("edit cat.png and export as scene.webp")).toMatchObject({ path: "cat.png" });
  for (const prompt of [
    "按第二张改",
    "第兩張",
    "edit the second picture",
    "use 2nd image",
    "第二张 黑 cat.png",
  ])
    expect(resolve(prompt)).toMatchObject({ path: "黑 cat.png" });
  expect(resolve("根据原图调整色调")).toMatchObject({ path: "blue.webp" });
  const many = Array.from({ length: 15 }, (_, i) => saved("img-" + (i + 1) + ".png"));
  expect(resolve("第十一张", () => many)).toMatchObject({ path: "img-11.png" });
  for (const prompt of [
    "第1十二张",
    "第三张 cat.png",
    "第五张",
    "第0张",
    "第一张和第二张",
    "cat.png, blue.webp",
    "Use ../cat.png",
    "调整文件夹/cat.png",
    "edit cat.png.bak",
    "edit bob-cat.png",
    "编辑黑猫.png",
  ]) expect(resolve(prompt)).toEqual(missing);
  expect(resolve("根据第一张", () => [])).toEqual(missing);
  expect(
    resolve(
      "use the last photo",
      () => [...history, { ...saved("landscape.png"), status: "failed" }],
    ),
  ).toMatchObject({ path: "blue.webp" });
});

it("gives this turn's attachments priority and respects opt-outs", () => {
  const image = { type: "image", mediaType: "image/jpeg", data: "opaque" };
  const turn = (text: string, count = 1) => imageReference({
    content: [{ type: "text", text }, ...Array.from({ length: count }, () => image)],
    calls: () => {
      throw Error("Attachments never fall back to a previous output");
    },
  });
  expect(turn("Change the background")).toMatchObject({ kind: "attachment" });
  expect(turn("")).toMatchObject({ kind: "attachment" });
  expect(turn("不用附件，画一个全新的")).toBeUndefined();
  expect(turn("edit", 5)).toEqual(missing);
});
