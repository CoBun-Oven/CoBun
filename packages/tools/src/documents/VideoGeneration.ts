import { createHmac, randomUUID } from "node:crypto";
import { link, lstat, open, realpath, unlink } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import { CredentialsManager } from "@cobun-oven/config";
import {
  compileProtectedPaths,
  readResponseJsonWithinLimit,
  redactSecrets,
} from "@cobun-oven/shared";
import type { CoBunTool, ToolContext, ToolResult } from "../types.js";
import { request, type Transport } from "./MediaTransport.js";
const videoProvider = z.enum(["wan", "runway"]);
const taskId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const inputSchema = z.strictObject({
  path: z.string().regex(/^[\p{L}\p{N}_-][\p{L}\p{N} _-]{0,60}\.mp4$/u),
  prompt: z.string().trim().min(1).max(5000).optional(),
  duration: z.number().int().min(2).max(15).optional(),
  ratio: z.enum(["16:9", "9:16", "1:1", "4:3", "3:4"]).optional(),
  resolution: z.enum(["720P", "1080P"]).optional(),
  job: z.string().regex(/^[a-zA-Z0-9_-]{1,128}\.[a-f0-9]{24}$/).optional(),
});
type VideoInput = z.infer<typeof inputSchema>;
const runwayInput = inputSchema.extend({
  prompt: z.string().trim().min(1).max(1000).optional(),
  duration: z.number().int().min(2).max(10).optional(),
  ratio: z.enum(["16:9", "9:16"]).optional(),
  resolution: z.literal("720P").optional(),
});
const runwaySubmission = z.object({ id: taskId });
const runwayTask = runwaySubmission.extend({
  status: z.enum(["PENDING", "THROTTLED", "RUNNING", "SUCCEEDED", "FAILED", "CANCELLED"]),
  output: z.array(z.string().max(8192)).optional(),
});
const wanTask = z.object({
  output: z.object({
    task_id: taskId,
    task_status: z.enum(["PENDING", "RUNNING", "SUCCEEDED", "FAILED", "UNKNOWN", "CANCELED"]),
    video_url: z.string().max(8192).optional(),
  }),
});
async function saveVideo(response: Response, root: string, path: string, signal: AbortSignal) {
  const max = 1024 ** 3;
  const expected = Number(response.headers.get("content-length"));
  if (!response.body || expected > max) throw Error("Invalid media");
  const part = join(root, ".cobun-" + randomUUID() + ".part");
  const file = await open(part, "wx+", 0o600);
  try {
    let bytes = 0;
    try {
      for await (const chunk of response.body) {
        signal.throwIfAborted();
        bytes += chunk.length;
        if (bytes > max) throw Error("Video exceeds limit");
        await file.writeFile(chunk);
      }
      const header = Buffer.alloc(12);
      await file.read(header, 0, 12, 0);
      if (
        bytes < 24 || (expected && expected !== bytes) || header.toString("ascii", 4, 8) !== "ftyp"
        || header.readUInt32BE(0) < 12 || header.readUInt32BE(0) > bytes
        || !/^(isom|iso[2-9]|mp4[12]|M4V |avc1|dash)$/.test(header.toString("latin1", 8, 12))
      )
        throw Error("Invalid MP4");
      const stat = await file.stat();
      const local = await lstat(part);
      if (
        stat.ino !== local.ino || stat.dev !== local.dev || stat.nlink !== 1
        || await realpath(root) !== root
      )
        throw Error("Workspace changed");
      signal.throwIfAborted();
      await link(part, join(root, path));
      return bytes;
    } finally {
      await file.close();
    }
  } finally {
    await unlink(part).catch(() => {});
  }
}

/** An explicitly configured text-to-video provider. A poll can never create a paid job. */
export class VideoGenerationTool implements CoBunTool<VideoInput> {
  name = "generate_video";
  risk = "network" as const;
  readonly description: string;
  readonly inputSchema: typeof inputSchema | typeof runwayInput;
  execution = {
    version: 2,
    readOnly: false,
    idempotent: false,
    concurrency: "exclusive",
    cancellation: "cooperative",
  } as const;
  constructor(
    private readonly base: string,
    private readonly key: () => string | undefined,
    private readonly send: Transport = request,
    private readonly provider: z.infer<typeof videoProvider> = "wan",
  ) {
    this.inputSchema = provider === "runway" ? runwayInput : inputSchema;
    const model = provider === "runway" ? "Runway Gen-4.5 (2–10s, 720P, 16:9 or 9:16)" : "Wan 2.7";
    this.description =
      `Generate a real MP4 with ${model} only on explicit request. Paid service. First send prompt and a new root-level path (e.g. lake.mp4). Then call with only the same path and returned job until saved. Never resubmit a prompt on failure. Mention the saved filename in inline code.`;
  }

  async execute(value: VideoInput, ctx: ToolContext): Promise<ToolResult> {
    const valid = this.inputSchema.safeParse(value);
    if (!valid.success) return { ok: false, error: "Invalid video parameters." };
    const { path, prompt, job, duration, ratio, resolution } = valid.data;
    if (
      Boolean(prompt) === Boolean(job) || (job && (duration || ratio || resolution))
      || (prompt && redactSecrets(prompt) !== prompt)
      || compileProtectedPaths(ctx.config?.permissions.protectedPaths ?? [])(path)
    )
      return {
        ok: false,
        error: "Use a safe prompt or a previous job and a new unprotected MP4 path.",
      };
    const timeout = AbortSignal.timeout(105000);
    const signal = ctx.abortSignal ? AbortSignal.any([timeout, ctx.abortSignal]) : timeout;
    try {
      const root = await realpath(ctx.cwd);
      const exists = await lstat(join(root, path)).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== "ENOENT") throw e;
      });
      if (exists) return { ok: false, error: "Output exists. No file was overwritten." };
      const key = this.key();
      if (!key)
        return { ok: false, error: "Configure a video service credential before generating." };
      const runway = this.provider === "runway";
      // Keep existing Wan receipts valid while isolating providers behind the same gateway.
      const receipt = (id: string) => {
        const scope = [this.base, root, ctx.sessionId, id];
        if (runway) scope.push(this.provider);
        return id + "." + createHmac("sha256", key)
          .update(JSON.stringify(scope)).digest("hex").slice(0, 24);
      };
      const headers: Record<string, string> = { Authorization: "Bearer " + key };
      if (runway) headers["X-Runway-Version"] = "2024-11-06";
      const read = async (response: Response) => {
        const json = await readResponseJsonWithinLimit(
          response,
          65536,
          "Video task",
          15000,
          signal,
        );
        if (!runway) return wanTask.parse(json).output;
        if (prompt)
          return { task_id: runwaySubmission.parse(json).id, task_status: "PENDING" as const };
        const { id, status, output } = runwayTask.parse(json);
        return {
          task_id: id,
          task_status: status === "THROTTLED" ? "PENDING" as const : status,
          video_url: output?.[0],
        };
      };
      signal.throwIfAborted();
      if (prompt) {
        const endpoint = runway
          ? "/text_to_video"
          : "/services/aigc/video-generation/video-synthesis";
        if (!runway) headers["X-DashScope-Async"] = "enable";
        const body = runway
          ? {
            model: "gen4.5",
            promptText: prompt,
            ratio: ratio === "9:16" ? "720:1280" : "1280:720",
            duration: duration ?? 5,
          }
          : {
            model: "wan2.7-t2v",
            input: { prompt },
            parameters: {
              duration: duration ?? 5,
              ratio: ratio ?? "16:9",
              resolution: resolution ?? "720P",
            },
          };
        const output = await this.send(
          this.base + endpoint,
          {
            method: "POST",
            headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify(body),
            signal,
          },
          read,
        );
        if (["FAILED", "UNKNOWN", "CANCELED"].includes(output.task_status))
          return { ok: false, error: "Provider declined video generation." };
        return {
          ok: true,
          data: { job: receipt(output.task_id), path, status: output.task_status },
          display: "Video submitted. Check the job to save the MP4.",
        };
      }
      const id = job!.split(".")[0];
      if (receipt(id) !== job)
        return { ok: false, error: "Use the original video job in its own conversation." };
      for (let i = 0; i < 7; i++) {
        if (i) await wait(10000, undefined, { signal });
        const output = await this.send(this.base + "/tasks/" + id, { headers, signal }, read);
        if (output.task_id !== id) throw Error("Unexpected job");
        if (output.task_status === "RUNNING" || output.task_status === "PENDING") continue;
        if (output.task_status !== "SUCCEEDED" || !output.video_url)
          return {
            ok: false,
            error: "Video task ended without an MP4 (" + output.task_status + "). Do not resubmit.",
          };
        const source = new URL(output.video_url);
        if (source.protocol !== "https:" || source.username || source.password)
          throw Error("Invalid media URL");
        const bytes = await this.send(
          source.href,
          { signal },
          res => saveVideo(res, root, path, signal),
        );
        return { ok: true, data: { path, bytes, status: "saved" }, display: "Saved " + path };
      }
      return {
        ok: true,
        data: { job, path, status: "pending" },
        display: "Still generating. Continue polling the same job.",
      };
    } catch {
      return {
        ok: false,
        error: job
          ? "Could not retrieve the MP4. Resume the same job."
          : "Video submission unconfirmed. Check the provider before any paid retry.",
      };
    }
  }
}

/** A chat API key is never implicitly forwarded to the video endpoint. */
export function configuredVideoTool() {
  const provider = videoProvider.safeParse(process.env.COBUN_VIDEO_PROVIDER ?? "wan");
  if (!provider.success) return;
  const base = process.env.COBUN_VIDEO_BASE_URL?.replace(/\/+$/, "");
  if (!base || !z.url({ protocol: /^https$/ }).safeParse(base).success) return;
  const url = new URL(base);
  if (url.username || url.password || url.search || url.hash) return;
  return new VideoGenerationTool(
    base,
    () =>
      process.env.COBUN_VIDEO_API_KEY || new CredentialsManager().getSecret("COBUN_VIDEO_API_KEY")
      || undefined,
    request,
    provider.data,
  );
}
