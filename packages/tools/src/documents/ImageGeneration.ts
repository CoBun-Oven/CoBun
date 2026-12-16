import { randomUUID } from "node:crypto";
import { link, lstat, open, realpath, unlink } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { CredentialsManager } from "@cobun-oven/config";
import {
  compileProtectedPaths,
  readResponseJsonWithinLimit,
  redactSecrets,
} from "@cobun-oven/shared";
import type { CoBunTool, ToolContext, ToolResult } from "../types.js";
import { request, type Transport } from "./MediaTransport.js";

const maxBytes = 16 * 1024 ** 2;
const maxEncoded = Math.ceil(maxBytes / 3) * 4;
const inputSchema = z.strictObject({
  path: z.string().regex(/^[\p{L}\p{N}_-][\p{L}\p{N} _-]{0,60}\.(?:png|jpg|webp)$/u),
  prompt: z.string().trim().min(1).max(5000),
});
type ImageInput = z.infer<typeof inputSchema>;
const httpsUrl = z.url({ protocol: /^https$/ }).max(8192).refine(value => {
  const url = URL.parse(value);
  return !!url && !url.username && !url.password && !url.hash;
});
const service = z.object({
  base: httpsUrl.refine(value => !/[?#]/.test(value)),
  provider: z.enum(["openai", "gemini"]).default("openai"),
  model: z.string().regex(/^[\w-][\w./:-]{0,127}$/).optional(),
});
const encoded = z.string().min(1).max(maxEncoded);
const openaiResponse = z.object({
  data: z.array(z.object({ b64_json: encoded.optional(), url: httpsUrl.optional() })).length(1),
});
const geminiResponse = z.object({
  steps: z.array(z.object({
    type: z.string(),
    content: z.unknown().optional(),
  })).max(64),
});
const blocks = z.array(z.object({
  type: z.string(),
  data: encoded.optional(),
  mime_type: z.string().optional(),
})).max(64);

function decodeImage(data: string) {
  const bytes = Buffer.from(data, "base64");
  if (bytes.length > maxBytes || bytes.toString("base64") !== data)
    throw Error("Invalid image data");
  return bytes;
}

async function downloadImage(response: Response, signal: AbortSignal) {
  if (!response.body || Number(response.headers.get("content-length")) > maxBytes)
    throw Error("Invalid image size");
  let size = 0;
  const chunks: Uint8Array[] = [];
  for await (const chunk of response.body) {
    signal.throwIfAborted();
    size += chunk.byteLength;
    if (size > maxBytes) throw Error("Image exceeds limit");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

function matchesFormat(bytes: Buffer, format: string) {
  if (bytes.length < 24) return false;
  if (format === "png")
    return bytes.toString("hex", 0, 16) === "89504e470d0a1a0a0000000d49484452"
      && bytes.subarray(-12).toString("hex") === "0000000049454e44ae426082";
  if (format === "jpeg")
    return bytes.toString("hex", 0, 3) === "ffd8ff"
      && bytes.readUInt16BE(bytes.length - 2) === 0xffd9;
  return bytes.toString("latin1", 0, 4) === "RIFF" && bytes.readUInt32LE(4) === bytes.length - 8
    && /^WEBPVP8[ XL]$/.test(bytes.toString("latin1", 8, 16));
}

// Publish only a complete file and never replace a path created while the provider was running.
async function saveImage(root: string, path: string, bytes: Buffer, signal: AbortSignal) {
  if (await realpath(root) !== root) throw Error("Workspace changed");
  signal.throwIfAborted();
  const temp = join(root, ".cobun-" + randomUUID() + ".part");
  const file = await open(temp, "wx", 0o600);
  try {
    await file.writeFile(bytes, { signal });
    const stat = await file.stat();
    const local = await lstat(temp);
    if (
      stat.ino !== local.ino || stat.dev !== local.dev || stat.nlink !== 1
      || await realpath(root) !== root
    )
      throw Error("Workspace changed");
    signal.throwIfAborted();
    await link(temp, join(root, path));
  } finally {
    await file.close().finally(() => unlink(temp).catch(() => {}));
  }
}

/** Generate one workspace image on a separately configured, potentially paid service. */
export class ImageGenerationTool implements CoBunTool<ImageInput> {
  name = "generate_image";
  risk = "network" as const;
  description =
    "Generate one image only on explicit request. Paid service. Send a prompt and a new root-level path (e.g. lake.png). Use .png or .jpg, or .webp with OpenAI. Never retry automatically. Mention the saved filename in inline code.";
  inputSchema = inputSchema;
  execution = {
    version: 2,
    readOnly: false,
    idempotent: false,
    concurrency: "exclusive",
    cancellation: "cooperative",
    timeoutMs: 120000,
  } as const;
  constructor(
    private readonly config: z.infer<typeof service>,
    private readonly key: () => string | undefined,
    private readonly send: Transport = request,
  ) {}

  async execute(input: ImageInput, ctx: ToolContext): Promise<ToolResult> {
    const valid = inputSchema.safeParse(input);
    if (!valid.success) return { ok: false, error: "Invalid image parameters." };
    const { path, prompt } = valid.data;
    const { base, provider, model } = this.config;
    const gemini = provider === "gemini";
    const format = path.endsWith(".jpg") ? "jpeg" : path.endsWith(".webp") ? "webp" : "png";
    if (gemini && format === "webp")
      return { ok: false, error: "Use .png or .jpg for Gemini images." };
    if (
      redactSecrets(prompt) !== prompt || redactSecrets(path) !== path
      || compileProtectedPaths(ctx.config?.permissions.protectedPaths ?? [])(path)
      || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *\./i.test(path)
    )
      return { ok: false, error: "Use a safe prompt and a new unprotected image path." };

    const timeout = AbortSignal.timeout(this.execution.timeoutMs);
    const signal = ctx.abortSignal ? AbortSignal.any([timeout, ctx.abortSignal]) : timeout;
    try {
      signal.throwIfAborted();
      const root = await realpath(ctx.cwd);
      const exists = await lstat(join(root, path)).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
      if (exists) return { ok: false, error: "Output exists. No file was overwritten." };
      const key = this.key()?.trim();
      if (!key)
        return {
          ok: false,
          error: "Configure a separate image service credential before generating.",
        };
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (gemini) {
        headers["x-goog-api-key"] = key;
        headers["Api-Revision"] = "2026-05-20";
      } else headers.Authorization = "Bearer " + key;
      const mime = "image/" + format;
      const body = gemini
        ? {
          model: model ?? "gemini-nano-banana-3",
          input: [{ type: "text", text: prompt }],
          response_format: { type: "image", mime_type: mime },
          store: false,
        }
        : {
          model: model ?? "gpt-image-2",
          prompt,
          n: 1,
          ...(format === "png" ? {} : { output_format: format }),
        };
      signal.throwIfAborted();
      const json = await this.send(
        base + (gemini ? "/interactions" : "/images/generations"),
        { method: "POST", headers, body: JSON.stringify(body), signal },
        response =>
          readResponseJsonWithinLimit(
            response,
            maxEncoded + 65536,
            "Generated image",
            30000,
            signal,
          ),
      );
      signal.throwIfAborted();
      let bytes: Buffer;
      if (gemini) {
        const step = geminiResponse.parse(json).steps.filter(step => step.type === "model_output")
          .at(-1);
        const image = blocks.parse(step?.content).find(block => block.type === "image");
        if (!image?.data || (image.mime_type && image.mime_type !== mime))
          throw Error("Missing image");
        bytes = decodeImage(image.data);
      } else {
        const [image] = openaiResponse.parse(json).data;
        if (image.b64_json) bytes = decodeImage(image.b64_json);
        else if (image.url)
          bytes = await this.send(image.url, { signal }, res => downloadImage(res, signal));
        else throw Error("Missing image");
      }
      if (!matchesFormat(bytes, format))
        return {
          ok: false,
          error: "Provider returned an invalid or mismatched image. Do not resubmit.",
        };
      await saveImage(root, path, bytes, signal);
      return {
        ok: true,
        data: { status: "saved", path, bytes: bytes.length },
        display: "Saved " + path,
      };
    } catch {
      return {
        ok: false,
        error: "Image generation or saving failed. Check the provider before any paid retry.",
      };
    }
  }
}

/** Enable image generation only for an explicit host endpoint, never borrowing chat credentials. */
export function configuredImageTool() {
  const config = service.safeParse({
    base: process.env.COBUN_IMAGE_BASE_URL?.trim().replace(/\/+$/, ""),
    provider: process.env.COBUN_IMAGE_PROVIDER,
    model: process.env.COBUN_IMAGE_MODEL,
  });
  if (!config.success) return;
  return new ImageGenerationTool(
    config.data,
    () =>
      process.env.COBUN_IMAGE_API_KEY || new CredentialsManager().getSecret("COBUN_IMAGE_API_KEY")
      || undefined,
  );
}
