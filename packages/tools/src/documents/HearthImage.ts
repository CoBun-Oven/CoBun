import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import {
  buildSanitizedChildEnvironment,
  HIDDEN_CHILD_PROCESS_OPTIONS,
  compileProtectedPaths,
  readBoundedRegularFileBufferAsync,
} from "@cobun-oven/shared";
import { matchesFormat, type ImageReference } from "./ImageReference.js";
import { imagePath } from "./MediaReceipts.js";
import type { ToolContext } from "../types.js";

const convert = promisify(execFile);
async function inline(bytes: Buffer, mime: string, budget: number, signal?: AbortSignal) {
  if (bytes.length <= budget) return "data:" + mime + ";base64," + bytes.toString("base64");
  // The gateway caps the entire JSON body at 1 MiB. Only resize a private copy.
  if (process.platform === "darwin") {
    const dir = await mkdtemp(join(tmpdir(), "cobun-reference-"));
    try {
      const file = join(dir, "source"), out = join(dir, "reference.jpg");
      await writeFile(file, bytes, { flag: "wx", mode: 0o600, signal });
      for (const edge of [1280, 768, 512]) {
        await convert("/usr/bin/sips", [
          "-s",
          "format",
          "jpeg",
          "-s",
          "formatOptions",
          "80",
          "-Z",
          String(edge),
          file,
          "--out",
          out,
        ], {
          ...HIDDEN_CHILD_PROCESS_OPTIONS,
          env: buildSanitizedChildEnvironment({ mode: "minimal" }),
          timeout: 8000,
          signal,
        });
        const result = await readBoundedRegularFileBufferAsync(out, 8 * 1024 ** 2);
        if (result?.length && result.length <= budget && matchesFormat(result, "jpeg"))
          return "data:image/jpeg;base64," + result.toString("base64");
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  throw Error("Image exceeds reference budget");
}

const response = z.object({
  status: z.literal("completed"),
  output: z.array(
    z.object({ type: z.string(), status: z.string().optional(), result: z.unknown().optional() }),
  ).max(128),
});

/** Force one native image call with only the selected pixels and prompt. */
export async function hearthImageEdit(
  reference: ImageReference,
  model: string,
  prompt: string,
  ctx: ToolContext,
) {
  ctx.abortSignal?.throwIfAborted();
  if (reference.kind === "unavailable") throw Error("Reference unavailable");
  const sources: { bytes: Buffer; mime: string }[] = [];
  if (reference.kind === "saved") {
    imagePath.parse(reference.path);
    if (compileProtectedPaths(ctx.config?.permissions.protectedPaths ?? [])(reference.path))
      throw Error("Protected reference");
    const bytes = await readBoundedRegularFileBufferAsync(
      join(ctx.cwd, reference.path),
      16 * 1024 ** 2,
    );
    if (!bytes || createHash("sha256").update(bytes).digest("hex") !== reference.digest)
      throw Error("Reference changed");
    sources.push({
      bytes,
      mime: reference.path.endsWith(".jpg")
        ? "image/jpeg"
        : reference.path.endsWith(".png")
        ? "image/png"
        : "image/webp",
    });
  } else {
    for (const { mediaType, data } of reference.images) {
      const bytes = Buffer.from(data, "base64");
      if (!bytes.length || bytes.toString("base64") !== data) throw Error("Invalid reference");
      sources.push({ bytes, mime: mediaType });
    }
  }
  const content: object[] = [{ type: "input_text", text: prompt }];
  for (const { bytes, mime } of sources) {
    if (!matchesFormat(bytes, mime.slice(6))) throw Error("Invalid reference format");
    ctx.abortSignal?.throwIfAborted();
    const url = await inline(bytes, mime, Math.floor(730000 / sources.length), ctx.abortSignal);
    content.push({ type: "input_image", image_url: url });
  }
  const tool = { type: "image_generation" };
  const body = {
    model,
    store: false,
    stream: false,
    input: [{ role: "user", content }],
    tools: [tool],
    tool_choice: tool,
  };
  if (Buffer.byteLength(JSON.stringify(body)) > 1024 ** 2) throw Error("Reference too large");
  return {
    endpoint: "/responses",
    body,
    output(json: unknown) {
      const items = response.parse(json).output.filter(item =>
        item.type === "image_generation_call"
      );
      if (
        items.length !== 1 || items[0].status !== "completed" || typeof items[0].result !== "string"
      )
        throw Error("Missing completed image");
      return { data: items[0].result };
    },
  };
}
