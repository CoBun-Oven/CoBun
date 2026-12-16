import type { CoBunConfig, ProviderProfilesSnapshot } from "@cobun-oven/config";
import { z } from "zod";
import type { CoBunTool, ToolContext, ToolResult } from "../types.js";
import { mediaTransport, request, type Transport } from "./MediaTransport.js";
import {
  geminiOutput,
  generateMedia,
  jobToken,
  mediaService,
  type MediaService,
  type Generation,
} from "./MediaGeneration.js";

const maxBytes = 16 * 1024 ** 2;
const inputSchema = z.strictObject({
  path: z.string().regex(/^[\p{L}\p{N}_-][\p{L}\p{N} _-]{0,60}\.(?:png|jpg|webp)$/u),
  prompt: z.string().trim().min(1).max(5000),
});
const runwayInput = inputSchema.extend({
  prompt: z.string().trim().min(1).max(1000).optional(),
  job: jobToken.optional(),
});
type ImageInput = z.infer<typeof runwayInput>;
const imageResponse = z.object({
  data: z.array(z.object({ b64_json: z.string().optional(), url: z.string().optional() })).length(
    1,
  ),
});
const vertexResponse = z.object({
  candidates: z.array(z.object({
    content: z.object({
      parts: z.array(z.object({
        thought: z.boolean().optional(),
        inlineData: z.object({ mimeType: z.string(), data: z.string() }).optional(),
      })).max(64),
    }),
  })).length(1),
});
const wanResponse = z.object({
  output: z.object({
    choices: z.array(z.object({
      message: z.object({ content: z.array(z.object({ image: z.string() })).length(1) }),
    })).length(1),
  }),
});

function imageRequest(
  { provider, model }: MediaService,
  prompt: string | undefined,
  format: string,
): Pick<Generation, "endpoint" | "body" | "output"> {
  switch (provider) {
    case "runway":
      return {
        endpoint: "/text_to_image",
        body: { model: model ?? "gen4_image", promptText: prompt, ratio: "1920:1080" },
      };
    case "wan":
      return {
        endpoint: "/services/aigc/multimodal-generation/generation",
        body: {
          model: model ?? "wan2.6-t2i",
          input: { messages: [{ role: "user", content: [{ text: prompt }] }] },
          parameters: { n: 1 },
        },
        output: json => ({
          url: wanResponse.parse(json).output.choices[0].message.content[0].image,
        }),
      };
    case "vertex":
      return {
        endpoint: "/publishers/google/models/" + model + ":generateContent",
        body: {
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: {
            responseModalities: ["TEXT", "IMAGE"],
            imageConfig: { imageOutputOptions: { mimeType: "image/" + format } },
          },
        },
        output: json => {
          const inline = vertexResponse.parse(json).candidates[0]?.content.parts.find(part =>
            !part.thought && part.inlineData
          )?.inlineData;
          if (!inline || inline.mimeType !== "image/" + format) throw Error("Missing image");
          return { data: inline.data };
        },
      };
    case "gemini":
      return {
        endpoint: "/interactions",
        body: {
          model: model ?? "gemini-nano-banana-3",
          input: [{ type: "text", text: prompt }],
          response_format: { type: "image", mime_type: "image/" + format },
          store: false,
        },
        output: json => geminiOutput(json, "image", "image/" + format),
      };
    default:
      return {
        endpoint: provider === "openrouter" ? "/images" : "/images/generations",
        body: provider === "xai"
          ? { model: model ?? "grok-imagine-image-2.0", prompt, n: 1, response_format: "b64_json" }
          : {
            model: model ?? "gpt-image-2",
            prompt,
            n: 1,
            ...(format === "png" ? {} : { output_format: format }),
          },
        output: json => {
          const [image] = imageResponse.parse(json).data;
          if (image.b64_json) return { data: image.b64_json };
          if (image.url) return { url: image.url };
          throw Error("Missing image");
        },
      };
  }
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

/** Generate one image through the explicitly configured media endpoint. */
export class ImageGenerationTool implements CoBunTool<ImageInput> {
  name = "generate_image";
  risk = "network" as const;
  readonly description: string;
  readonly inputSchema: typeof inputSchema | typeof runwayInput;
  execution = {
    version: 2,
    readOnly: false,
    idempotent: false,
    concurrency: "exclusive",
    cancellation: "cooperative",
    timeoutMs: 120000,
  } as const;
  constructor(
    private readonly config: MediaService,
    private readonly key: () => string | undefined,
    private readonly send: Transport = request,
  ) {
    const { provider } = config;
    this.inputSchema = provider === "runway" ? runwayInput : inputSchema;
    this.description = "Generate one image with " + (config.model ?? provider)
      + " only on explicit request. Paid service. Send a prompt and a new root-level path ("
      + (provider === "xai" ? "lake.jpg" : "lake.png") + "). "
      + (provider === "runway" ? "Then use only the same path and job until saved. " : "")
      + "Never resubmit automatically. Mention the saved filename in inline code.";
  }

  async execute(input: ImageInput, ctx: ToolContext): Promise<ToolResult> {
    const valid = this.inputSchema.safeParse(input);
    if (!valid.success) return { ok: false, error: "Invalid image parameters." };
    const { path, prompt, job }: ImageInput = valid.data;
    const { provider } = this.config;
    const format = path.endsWith(".jpg") ? "jpeg" : path.endsWith(".webp") ? "webp" : "png";
    if (provider === "xai" && format !== "jpeg")
      return { ok: false, error: "Use .jpg for Grok images." };
    if (provider === "wan" && format !== "png")
      return { ok: false, error: "Use .png for Wan images." };
    if (format === "webp" && provider !== "openai" && provider !== "openai-compatible")
      return { ok: false, error: "Use .png or .jpg for this service." };
    return generateMedia({
      kind: "image",
      service: this.config,
      key: this.key,
      send: this.send,
      path,
      prompt,
      job,
      ...imageRequest(this.config, prompt, format),
      async write(file, response, signal) {
        const bytes = await downloadImage(response, signal);
        if (!matchesFormat(bytes, format)) throw Error("Invalid image");
        await file.writeFile(bytes, { signal });
        return bytes.length;
      },
    }, ctx);
  }
}

/** Enable generation only with explicit media configuration. */
export function configuredImageTool(config?: CoBunConfig, snapshot?: ProviderProfilesSnapshot) {
  const service = mediaService("image", config, snapshot);
  if (service)
    return new ImageGenerationTool(
      service.config,
      service.key,
      mediaTransport(service.config.base),
    );
}
