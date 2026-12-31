import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HEARTH_BASE_URL } from "@cobun-oven/config";
import { afterEach, it, expect } from "../../../../scripts/testing/support.mjs";
import { imageReference, type ImageReference } from "./ImageReference.js";
import { ImageGenerationTool } from "./ImageGeneration.js";

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
const service = {
  base: HEARTH_BASE_URL,
  provider: "openai-compatible" as const,
  model: "gpt-fixture",
};
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true });
});
function setup() {
  const cwd = mkdtempSync(join(tmpdir(), "cb-hearth-"));
  roots.push(cwd);
  const requests: { url: string; body: string }[] = [];
  const tool = (reference?: ImageReference, fail = false) =>
    new ImageGenerationTool(service, () => "fixture", async (url, init, consume) => {
      requests.push({ url, body: String(init.body) });
      return consume(
        Response.json(
          reference
            ? {
              status: "completed",
              output: [{
                type: "image_generation_call",
                status: fail ? "failed" : "completed",
                result: png,
              }],
            }
            : { data: [{ b64_json: png }] },
        ),
      );
    }, reference);
  const ctx = { cwd, sessionId: "one" };
  const calls: { toolName: string; status: string; outputJson: string }[] = [];
  const resolve = (text: string) =>
    imageReference({ content: [{ type: "text", text }], calls: () => calls });
  async function generate(path: string, reference?: ImageReference) {
    const output = await tool(reference).execute({ path, prompt: "A cat" }, ctx);
    expect(output.ok).toBe(true);
    calls.push({
      toolName: "generate_image",
      status: "success",
      outputJson: JSON.stringify(output),
    });
  }
  return { ctx, tool, resolve, generate, requests, calls };
}
it("keeps fresh generations text-only and sends verified pixels for the chosen version", async () => {
  const { resolve, generate, requests, tool, calls } = setup();
  await generate("first cat.png");
  expect(requests[0].url).toBe(HEARTH_BASE_URL + "/images/generations");
  expect(JSON.parse(requests[0].body).model).toBe(service.model);
  const first = resolve("把围巾换成红色，其他不变");
  expect(tool(first).approvalLabel).toContain("first cat.png");
  await generate("red.png", first);
  const original = JSON.parse(calls[0].outputJson).metadata;
  expect(original.sourceImage).toBeUndefined();
  expect(JSON.parse(calls[1].outputJson).metadata.sourceImage).toEqual({
    path: "first cat.png",
    digest: original.imageSha256,
  });
  expect(resolve("还是第一张好看，给它加一杯咖啡")).toEqual(first);
  expect(resolve("编辑 first cat.png")).toEqual(first);
  expect(resolve("编辑 first cat.png 保存为 new.png")).toEqual(first);
  expect(resolve("修改 other-first cat.png")).toEqual({ kind: "unavailable" });
  expect(resolve("画一张图，保存为 new.png")).toBeUndefined();
  expect(resolve("沿用上一张")).toMatchObject({ path: "red.png" });
  expect(resolve("画一张新的风景图，加上白云")).toBeUndefined();
  expect(resolve("不用参考上一张，改成新主题")).toBeUndefined();
  expect(resolve("修改第3张")).toEqual({ kind: "unavailable" });
  expect(requests).toHaveLength(2);
  expect(requests[1].url).toBe(HEARTH_BASE_URL + "/responses");
  expect(JSON.parse(requests[1].body)).toMatchObject({
    model: service.model,
    store: false,
    stream: false,
    tool_choice: { type: "image_generation" },
    tools: [{ type: "image_generation" }],
    input: [{
      role: "user",
      content: [
        { type: "input_text", text: "A cat" },
        { type: "input_image", image_url: "data:image/png;base64," + png },
      ],
    }],
  });
});
it("blocks missing, replaced, linked or unverified sources before sending", async () => {
  const { ctx, resolve, generate, requests, tool, calls } = setup();
  await generate("first.png");
  const ref = resolve("改成绿色");
  const file = join(ctx.cwd, "first.png");
  writeFileSync(file, "changed");
  const attempt = async () => tool(ref).execute({ path: "edit.png", prompt: "Green" }, ctx);
  expect((await attempt()).ok).toBe(false);
  rmSync(file);
  expect((await attempt()).ok).toBe(false);
  writeFileSync(join(ctx.cwd, "other.png"), Buffer.from(png, "base64"));
  symlinkSync(join(ctx.cwd, "other.png"), file, "file");
  expect((await attempt()).ok).toBe(false);
  calls[0].outputJson = JSON.stringify({ ok: true, data: { status: "saved", path: "first.png" } });
  expect(resolve("改成绿色")).toEqual({ kind: "unavailable" });
  expect(requests).toHaveLength(1);
});
it("prefers current attachments, validates bytes and never retries failed native calls", async () => {
  const { ctx, requests, tool } = setup();
  const select = (data: string) =>
    imageReference({
      content: [
        { type: "text", text: "参考这张画一张图" },
        { type: "image", mediaType: "image/png", data },
      ],
      calls: () => {
        throw Error("Unexpected history read");
      },
    });
  const input = { path: "edit.png", prompt: "Edit" };
  expect((await tool(select("AQ==")).execute(input, ctx)).ok).toBe(false);
  expect(requests).toHaveLength(0);
  const edit = tool(select(png), true);
  expect(edit.approvalLabel).toContain("Attachments");
  expect((await edit.execute(input, ctx)).ok).toBe(false);
  expect(requests).toHaveLength(1);
});
