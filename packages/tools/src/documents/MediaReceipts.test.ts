import { expect, it } from "../../../../scripts/testing/support.mjs";
import { pendingMediaReceipt, readMediaReceipt } from "./MediaReceipts.js";
const saved = (path: string, status = "saved") =>
  JSON.stringify({ ok: true, data: { status, path } });
const receipt = { toolName: "generate_image", status: "success", outputJson: saved("山 谷.png") };
it("grants previews only for bounded, successful, type-matching media receipts", () => {
  expect(readMediaReceipt(receipt)?.data.path).toBe("山 谷.png");
  expect(
    readMediaReceipt({ ...receipt, toolName: "generate_video", outputJson: saved("lake.mp4") })
      ?.data.path,
  ).toBe("lake.mp4");
  for (const change of [
    { toolName: "write" },
    { status: "failed" },
    { toolName: "generate_video" },
    { outputJson: "{" },
    { outputJson: saved("lake.mp4") },
    { outputJson: saved("cat.png", "pending") },
    { outputJson: saved("cat.png") + " ".repeat(4096) },
    ...[
      ".hidden.png",
      "a/1.png",
      "../1.png",
      "a\\b.png",
      "x.png.bak",
      "foo.jpg\n",
      "a".repeat(62) + ".jpg",
    ].map(path => ({ outputJson: saved(path) })),
  ]) expect(readMediaReceipt({ ...receipt, ...change })).toBeUndefined();
});
it("limits pending job receipts to supported filenames and token shapes", () => {
  const input = { status: "pending", path: "video.mp4", job: "id." + "a".repeat(32) };
  expect(pendingMediaReceipt.parse(input)).toEqual(input);
  expect(pendingMediaReceipt.safeParse({ ...input, path: "../video.mp4" }).success).toBe(false);
  for (const job of [null, "id", "id.bad", "a".repeat(129) + "." + "b".repeat(32)])
    expect(pendingMediaReceipt.safeParse({ ...input, job }).success).toBe(false);
});
