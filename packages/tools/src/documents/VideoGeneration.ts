import { videoPath, jobToken } from "./MediaReceipts.js";
import type { FileHandle } from "node:fs/promises";
import {
  HEARTH_BASE_URL,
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
  type Generation,
  type MediaService,
} from "./MediaGeneration.js";

const inputSchema = z.strictObject({
  path: videoPath,
  prompt: z.string().trim().min(1).max(5000).optional(),
  duration: z.number().int().min(2).max(15).optional(),
  ratio: z.enum(["16:9", "9:16", "1:1", "4:3", "3:4"]).optional(),
  resolution: z.enum(["720P", "1080P"]).optional(),
  job: jobToken.optional(),
});
type VideoInput = z.infer<typeof inputSchema>;
const wideOrTall = z.enum(["16:9", "9:16"]).optional();
const schemas = {
  wan: inputSchema,
  openrouter: inputSchema,
  vertex: inputSchema.extend({
    duration: z.union([z.literal(4), z.literal(6), z.literal(8)]).optional(),
    ratio: wideOrTall,
  }),
  runway: inputSchema.extend({
    prompt: z.string().trim().min(1).max(1000).optional(),
    duration: z.number().int().min(2).max(10).optional(),
    ratio: wideOrTall,
    resolution: z.literal("720P").optional(),
  }),
  gemini: inputSchema.omit({ job: true }).extend({
    prompt: z.string().trim().min(1).max(5000),
    duration: z.number().int().min(3).max(15).optional(),
    ratio: wideOrTall,
  }),
  xai: inputSchema.extend({ duration: z.number().int().min(1).max(15).optional() }),
  "openai-compatible": inputSchema.extend({
    ratio: wideOrTall,
    duration: z.union([z.literal(4), z.literal(8), z.literal(12), z.literal(16), z.literal(20)])
      .optional(),
  }),
};
type Provider = keyof typeof schemas;
const labels = {
  wan: "Wan 2.7",
  openrouter: "OpenRouter",
  vertex: "Google Cloud Veo",
  runway: "Runway Gen-4.5",
  xai: "Grok Imagine",
  gemini: "Gemini Omni",
  "openai-compatible": "your compatible Videos gateway",
};

function videoRequest(
  provider: Provider,
  model: string | undefined,
  input: VideoInput,
): Pick<Generation, "endpoint" | "body" | "output"> {
  const { prompt, ratio = "16:9", duration = 5, resolution = "720P" } = input;
  switch (provider) {
    case "vertex":
      return {
        endpoint: "/publishers/google/models/" + model + ":predictLongRunning",
        body: {
          instances: [{ prompt }],
          parameters: {
            sampleCount: 1,
            durationSeconds: input.duration ?? 4,
            aspectRatio: ratio,
            resolution: resolution.toLowerCase(),
            generateAudio: true,
          },
        },
      };
    case "gemini":
      return {
        endpoint: "/interactions",
        body: {
          model: model ?? "gemini-omni-1.2-flash",
          input: prompt,
          store: false,
          response_format: {
            type: "video",
            aspect_ratio: ratio,
            resolution: resolution.toLowerCase(),
            duration: duration + "s",
          },
        },
        output: json => geminiOutput(json, "video", "video/mp4"),
      };
    case "xai":
      return {
        endpoint: "/videos/generations",
        body: {
          model: model ?? "grok-imagine-video-1.5",
          prompt,
          duration,
          aspect_ratio: ratio,
          resolution: resolution.toLowerCase(),
        },
      };
    case "runway":
      return {
        endpoint: "/text_to_video",
        body: {
          model: model ?? "gen4.5",
          promptText: prompt,
          ratio: ratio === "9:16" ? "720:1280" : "1280:720",
          duration,
        },
      };
    case "openrouter":
      return {
        endpoint: "/videos",
        body: {
          model,
          prompt,
          duration: input.duration,
          aspect_ratio: input.ratio,
          resolution: input.resolution?.toLowerCase(),
        },
      };
    case "openai-compatible": {
      const body = new FormData();
      const [width, height] = resolution === "1080P" ? [1920, 1080] : [1280, 720];
      body.set("model", model!);
      body.set("prompt", prompt ?? "");
      body.set("seconds", String(input.duration ?? 4));
      body.set("size", (ratio === "9:16" ? [height, width] : [width, height]).join("x"));
      return { endpoint: "/videos", body };
    }
    case "wan":
      return {
        endpoint: "/services/aigc/video-generation/video-synthesis",
        body: {
          model: model ?? "wan2.7-t2v",
          input: { prompt },
          parameters: { duration, ratio, resolution },
        },
      };
  }
}

async function saveVideo(file: FileHandle, response: Response, signal: AbortSignal) {
  const max = 1024 ** 3;
  const expected = Number(response.headers.get("content-length"));
  if (!response.body || expected > max) throw Error("Invalid media");
  let bytes = 0;
  for await (const chunk of response.body) {
    signal.throwIfAborted();
    bytes += chunk.length;
    if (bytes > max) throw Error("Video exceeds limit");
    await file.writeFile(chunk, { signal });
  }
  const header = Buffer.alloc(12);
  await file.read(header, 0, 12, 0);
  if (
    bytes < 24 || (expected && expected !== bytes) || header.toString("ascii", 4, 8) !== "ftyp"
    || header.readUInt32BE(0) < 12 || header.readUInt32BE(0) > bytes
    || !/^(isom|iso[2-9]|mp4[12]|M4V |avc1|dash)$/.test(header.toString("latin1", 8, 12))
  )
    throw Error("Invalid MP4");
  return bytes;
}

/** An explicitly configured text-to-video provider. A poll can never create a paid job. */
export class VideoGenerationTool implements CoBunTool<VideoInput> {
  name = "generate_video";
  risk = "network" as const;
  readonly approvalLabel: string;
  readonly description: string;
  readonly inputSchema: (typeof schemas)[Provider];
  execution = {
    version: 2,
    readOnly: false,
    idempotent: false,
    concurrency: "exclusive",
    cancellation: "cooperative",
    timeoutMs: 120000,
  } as const;
  constructor(
    private readonly base: string,
    private readonly key: () => string | undefined,
    private readonly send: Transport = request,
    private readonly provider: Provider = "wan",
    private readonly model?: string,
  ) {
    this.inputSchema = schemas[provider];
    this.approvalLabel = (base === HEARTH_BASE_URL ? "Hearth · " : "")
      + (model ?? labels[provider]);
    this.description = "Generate a real MP4 with " + (model ?? labels[provider])
      + " only on explicit request. Paid service. Send a prompt and a new root-level path (e.g. lake.mp4). "
      + (provider === "gemini"
        ? ""
        : "For pending results, pass only the same path and include job only when returned. ")
      + "Never resubmit a prompt on failure. Mention the saved filename in inline code.";
  }
  async execute(value: VideoInput, ctx: ToolContext): Promise<ToolResult> {
    const valid = this.inputSchema.safeParse(value);
    if (!valid.success) return { ok: false, error: "Invalid video parameters." };
    const { path, prompt, job, duration, ratio, resolution }: VideoInput = valid.data;
    if (job && (duration || ratio || resolution))
      return { ok: false, error: "Resume with only path and job." };
    if (this.provider === "vertex" && resolution === "1080P" && duration !== 8)
      return { ok: false, error: "Use 8 seconds for 1080p Veo videos." };
    if (this.provider === "openai-compatible" && !this.model)
      return { ok: false, error: "Configure a gateway video model." };
    const service: MediaService = { base: this.base, provider: this.provider, model: this.model };
    return generateMedia({
      kind: "video",
      service,
      key: this.key,
      send: this.send,
      path,
      prompt,
      job,
      ...videoRequest(this.provider, this.model, valid.data),
      write: saveVideo,
    }, ctx);
  }
}

/** Enable only explicitly configured video services. */
export function configuredVideoTool(config?: CoBunConfig, snapshot?: ProviderProfilesSnapshot) {
  const service = mediaService("video", config, snapshot);
  if (service && service.config.provider !== "openai")
    return new VideoGenerationTool(
      service.config.base,
      service.key,
      mediaTransport(service.config.base),
      service.config.provider,
      service.config.model,
    );
}
