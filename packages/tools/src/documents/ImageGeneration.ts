import { imagePath, jobToken } from "./MediaReceipts.js";
import { createHash } from "node:crypto";
import {
  imageReference,
  matchesFormat,
  type ImageReference,
  type ImageTurn,
} from "./ImageReference.js";
import { hearthImageEdit } from "./HearthImage.js";
import {
  HEARTH_BASE_URL,
  localizeCoBun,
  type CoBunConfig,
  type ProviderProfilesSnapshot,
} from "@cobun-oven/config";
import { z } from "zod";
import type { CoBunTool, ToolContext, ToolResult } from "../types.js";
import { mediaTransport, request, type Transport } from "./MediaTransport.js";
import {
  geminiOutput,
  generateMedia,
  mediaService,
  type MediaService,
  type Generation,
} from "./MediaGeneration.js";

const maxBytes = 16 * 1024 ** 2;
const inputSchema = z.strictObject({
  path: imagePath,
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

/** Generate one image through the explicitly configured media endpoint. */
export class ImageGenerationTool implements CoBunTool<ImageInput> {
  name = "generate_image";
  risk = "network" as const;
  readonly description: string;
  readonly approvalLabel: string;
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
    private readonly reference?: ImageReference,
    language: CoBunConfig["language"] = "en",
  ) {
    const { provider } = config;
    const label = config.base === HEARTH_BASE_URL
      ? "Hearth · " + (config.model ?? "hearth-image")
      : config.model ?? provider;
    const source = reference?.kind === "attachment"
      ? localizeCoBun(language, "Attachments", "附件", "附件") + " × " + reference.images.length
      : reference?.kind === "saved"
      ? localizeCoBun(language, "Reference", "参考图", "參考圖") + " " + reference.path
      : "";
    this.approvalLabel = source ? label + " · " + source : label;
    this.inputSchema = provider === "runway" ? runwayInput : inputSchema;
    this.description = "Generate one image with " + (config.model ?? provider)
      + " only on explicit request. Paid service. Send a prompt and a new root-level path ("
      + (provider === "xai" ? "lake.jpg" : "lake.png") + "). "
      + (provider === "runway"
        ? "For pending results, pass only the same path and include job only when returned. "
        : "")
      + (reference?.kind === "unavailable"
        ? "Original unavailable. Ask the user to reattach it instead of generating. "
        : reference
        ? "The host includes the original image as a reference for this edit. Describe the requested changes. "
        : "")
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
    if (this.config.base === HEARTH_BASE_URL && format !== "png")
      return { ok: false, error: "Use .png for Hearth images." };
    let spec = imageRequest(this.config, prompt, format);
    if (this.reference) {
      try {
        if (this.config.base !== HEARTH_BASE_URL || !this.config.model || !prompt)
          throw Error("Invalid service");
        spec = await hearthImageEdit(this.reference, this.config.model, prompt, ctx);
      } catch {
        ctx.abortSignal?.throwIfAborted();
        return {
          ok: false,
          error:
            "Reference unavailable, changed or too large. Reattach a smaller original. No request sent.",
        };
      }
    }
    let imageSha256: string | undefined;
    const result = await generateMedia({
      kind: "image",
      service: this.config,
      key: this.key,
      send: this.send,
      path,
      prompt,
      job,
      ...spec,
      async write(file, response, signal) {
        const bytes = await downloadImage(response, signal);
        if (!matchesFormat(bytes, format)) throw Error("Invalid image");
        await file.writeFile(bytes, { signal });
        imageSha256 = createHash("sha256").update(bytes).digest("hex");
        return bytes.length;
      },
    }, ctx);
    return result.ok && imageSha256
      ? {
        ...result,
        metadata: {
          ...result.metadata,
          imageSha256,
          ...(this.reference?.kind === "saved"
            ? { sourceImage: { path: this.reference.path, digest: this.reference.digest } }
            : {}),
        },
      }
      : result;
  }
}

/** Enable generation only with explicit media configuration. */
export function configuredImageTool(
  config?: CoBunConfig,
  snapshot?: ProviderProfilesSnapshot,
  turn?: ImageTurn,
) {
  const service = mediaService("image", config, snapshot);
  if (service)
    return new ImageGenerationTool(
      service.config,
      service.key,
      mediaTransport(service.config.base),
      service.config.base === HEARTH_BASE_URL && service.config.provider === "openai-compatible"
        && service.config.model
        ? imageReference(turn)
        : undefined,
      config?.language,
    );
}
