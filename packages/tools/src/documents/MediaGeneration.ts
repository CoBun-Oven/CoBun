import { createHmac, randomUUID } from "node:crypto";
import { link, lstat, open, realpath, unlink, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import { selectedMediaService, type MediaRuntime } from "./MediaModels.js";
import {
  CredentialsManager,
  ProviderProfileStore,
  type ProviderProfilesSnapshot,
} from "@cobun-oven/config";
import {
  compileProtectedPaths,
  readResponseJsonWithinLimit,
  redactSecrets,
} from "@cobun-oven/shared";
import type { ToolContext, ToolResult } from "../types.js";
import { localMediaBase, MediaHttpError, type Transport } from "./MediaTransport.js";

const httpsUrl = z.url({ protocol: /^https$/ }).max(8192).refine(value => {
  const url = URL.parse(value);
  return !!url && !url.username && !url.password && !url.hash;
});
const service = z.object({
  base: z.union([httpsUrl.refine(value => !/[?#]/.test(value)), z.url().regex(localMediaBase)]),
  provider: z.enum([
    "openai",
    "openai-compatible",
    "openrouter",
    "gemini",
    "wan",
    "runway",
    "xai",
    "vertex",
  ]),
  model: z.string().regex(/^[\w-][\w./:-]{0,127}$/).optional(),
});
export type MediaService = z.infer<typeof service>;
type Kind = "image" | "video";

/** A dedicated endpoint always owns its credential. Never fall back across endpoints. */
export function mediaService(
  kind: Kind,
  runtime?: MediaRuntime,
  snapshot?: ProviderProfilesSnapshot,
) {
  if (runtime) {
    const profiles = snapshot ?? new ProviderProfileStore().read();
    const selected = selectedMediaService(kind, runtime, profiles);
    const key = kind === "image" ? "imageModel" : "videoModel";
    if (selected || runtime.sessionModels?.[key] || profiles[key]) return selected;
  }
  const prefix = "COBUN_" + kind.toUpperCase();
  const dedicated = process.env[prefix + "_BASE_URL"];
  const base = dedicated ?? process.env.COBUN_MEDIA_BASE_URL;
  const provider = process.env[prefix + "_PROVIDER"] ?? (dedicated === undefined
    ? process.env.COBUN_MEDIA_PROVIDER
    : (kind === "image" ? "openai" : "wan"));
  const result = service.safeParse({
    base: base?.trim().replace(/\/+$/, ""),
    provider,
    model: process.env[prefix + "_MODEL"],
  });
  if (!result.success || provider === "vertex") return;
  if (
    provider === "openrouter"
    && (result.data.base !== "https://openrouter.ai/api/v1" || !result.data.model)
  ) return;
  const config = result.data;
  if (localMediaBase.test(config.base) && provider !== "openai-compatible") return;
  // Only third-party gateways may explicitly opt in to the legacy Videos contract.
  if (
    kind === "video" && (provider === "openai"
      || (provider === "openai-compatible"
        && (!config.model || new URL(config.base).hostname === "api.openai.com")))
  ) return;
  const keyName = dedicated === undefined ? "COBUN_MEDIA_API_KEY" : prefix + "_API_KEY";
  return {
    config,
    key: () => process.env[keyName] || new CredentialsManager().getSecret(keyName) || undefined,
  };
}

/** Expose only the categories for which an environment fallback has a usable credential. */
export function environmentMediaKinds() {
  return (["image", "video"] as const).filter(kind => !!mediaService(kind)?.key()?.trim());
}

const taskId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const runwayTask = z.object({
  id: taskId,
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
const grokTask = z.object({
  request_id: taskId.optional(),
  status: z.enum(["pending", "done", "failed", "expired"]),
  video: z.object({ url: z.string().max(8192), respect_moderation: z.boolean().optional() })
    .nullish(),
});
const routerTask = z.object({
  id: taskId,
  status: z.enum(["pending", "in_progress", "completed", "failed", "cancelled", "expired"]),
});
const relayTask = z.object({
  id: taskId,
  status: z.enum(["queued", "in_progress", "completed", "failed", "cancelled"]),
});

type Output = { data: string } | { url: string };
type Task = {
  id: string;
  state: "pending" | "completed" | "failed";
  url?: string;
  reason?: string;
};
function task(provider: MediaService["provider"], json: unknown, pollId?: string): Task {
  switch (provider) {
    case "wan": {
      const { task_id: id, task_status: status, video_url: url } = wanTask.parse(json).output;
      return {
        id,
        state: status === "SUCCEEDED"
          ? "completed"
          : status === "PENDING" || status === "RUNNING"
          ? "pending"
          : "failed",
        url,
        reason: status,
      };
    }
    case "runway": {
      if (!pollId) return { id: z.object({ id: taskId }).parse(json).id, state: "pending" };
      const { id, status, output } = runwayTask.parse(json);
      return {
        id,
        state: status === "SUCCEEDED"
          ? "completed"
          : status === "FAILED" || status === "CANCELLED"
          ? "failed"
          : "pending",
        url: output?.[0],
        reason: status,
      };
    }
    case "xai": {
      if (!pollId)
        return { id: z.object({ request_id: taskId }).parse(json).request_id, state: "pending" };
      const { request_id, status, video } = grokTask.parse(json);
      return {
        id: request_id ?? pollId,
        state: status === "pending"
          ? "pending"
          : status === "done" && video?.respect_moderation !== false
          ? "completed"
          : "failed",
        url: video?.url,
        reason: video?.respect_moderation === false ? "moderated" : status,
      };
    }
    case "openrouter":
    case "openai-compatible": {
      const { id, status } = (provider === "openrouter" ? routerTask : relayTask).parse(json);
      return {
        id,
        state: status === "completed"
          ? "completed"
          : status === "queued" || status === "in_progress" || status === "pending"
          ? "pending"
          : "failed",
        reason: status,
      };
    }
    default:
      throw Error("No task API");
  }
}

function vertexTask(json: unknown, prefix: string): Task {
  const { name } = z.object({ name: z.string().startsWith(prefix) }).parse(json);
  return { id: taskId.parse(name.slice(prefix.length)), state: "pending" };
}
const vertexOperation = z.object({
  name: z.string(),
  done: z.boolean().optional(),
  error: z.unknown().optional(),
  response: z.object({
    videos: z.array(z.object({ mimeType: z.literal("video/mp4"), bytesBase64Encoded: z.string() }))
      .max(1).optional(),
  }).optional(),
});

const interactions = z.object({
  steps: z.array(z.object({ type: z.string(), content: z.unknown().optional() })).max(64),
});
const blocks = z.array(
  z.object({ type: z.string(), data: z.string().optional(), mime_type: z.string().optional() }),
).max(64);

/** Read only a matching Gemini model output, never an input or a thought. */
export function geminiOutput(json: unknown, kind: Kind, mime: string): Output {
  const step = interactions.parse(json).steps.filter(step => step.type === "model_output").at(-1);
  const block = blocks.parse(step?.content).find(block => block.type === kind);
  if (!block?.data || (block.mime_type && block.mime_type !== mime)) throw Error("Missing media");
  return { data: block.data };
}

export interface Generation {
  kind: Kind;
  service: MediaService;
  key: () => string | undefined;
  send: Transport;
  path: string;
  prompt?: string;
  job?: string;
  endpoint: string;
  body: object;
  // Synchronous services return an inline payload or a short-lived URL.
  output?: (json: unknown) => Output;
  write: (file: FileHandle, response: Response, signal: AbortSignal) => Promise<number>;
}

async function publish(root: string, call: Generation, response: Response, signal: AbortSignal) {
  signal.throwIfAborted();
  if (await realpath(root) !== root) throw Error("Workspace changed");
  const part = join(root, ".cobun-" + randomUUID() + ".part");
  const file = await open(part, "wx+", 0o600);
  try {
    const bytes = await call.write(file, response, signal);
    const stat = await file.stat();
    const local = await lstat(part);
    if (
      stat.ino !== local.ino || stat.dev !== local.dev || stat.nlink !== 1
      || await realpath(root) !== root
    ) throw Error("Workspace changed");
    signal.throwIfAborted();
    await link(part, join(root, call.path));
    return bytes;
  } finally {
    await file.close().finally(() => unlink(part).catch(() => {}));
  }
}

/** Submit once or poll an existing job. Only complete validated media gets a public path. */
export async function generateMedia(call: Generation, ctx: ToolContext): Promise<ToolResult> {
  const { kind, service: { base, provider, model }, send, path, job, prompt } = call;
  if (
    Boolean(prompt) === Boolean(job) || (job && call.output)
    || (prompt && redactSecrets(prompt) !== prompt)
    || redactSecrets(path) !== path
    || compileProtectedPaths(ctx.config?.permissions.protectedPaths ?? [])(path)
    || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *\./i.test(path)
  )
    return {
      ok: false,
      error: "Use a safe prompt or an existing job and a new unprotected media path.",
    };
  let intent: string | undefined;
  let submitting = false;
  const settle = (next?: string) => {
    const expected = intent ?? job;
    if (expected) ctx.mediaJobs?.settle(path, expected, next);
    intent = undefined;
  };
  // Bookkeeping cannot reverse publication or a definitive rejection. Keep
  // failed cleanup visible without leaking database errors or prompting a retry.
  const clearReservation = () => {
    try {
      settle();
      return {};
    } catch {
      return { reservationCleanupFailed: true };
    }
  };
  const timeout = AbortSignal.timeout(115000);
  const signal = ctx.abortSignal ? AbortSignal.any([timeout, ctx.abortSignal]) : timeout;
  try {
    signal.throwIfAborted();
    const root = await realpath(ctx.cwd);
    const exists = await lstat(join(root, path)).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "ENOENT") throw e;
    });
    if (exists) return { ok: false, error: "Output exists. No file was overwritten." };
    const key = call.key()?.trim();
    if (!key)
      return { ok: false, error: "Configure a media service credential before generating." };
    const headers: Record<string, string> = provider === "gemini"
      ? { "x-goog-api-key": key, "Api-Revision": "2026-05-20" }
      : provider === "vertex" && /^(?:AQ\.|AIza)/.test(key)
      ? { "x-goog-api-key": key }
      : { Authorization: "Bearer " + key };
    if (provider === "runway") headers["X-Runway-Version"] = "2024-11-06";
    const receipt = (id: string, legacy = false) => {
      const scope = [base, root, ctx.sessionId, id];
      if (!legacy) scope.push(provider, kind, model ?? "", path);
      else if (provider === "runway") scope.push(provider);
      return id + "."
        + createHmac("sha256", key).update(JSON.stringify(scope)).digest("hex").slice(
          0,
          legacy ? 24 : 32,
        );
    };
    const save = (res: Response) => publish(root, call, res, signal);
    const saved = (bytes: number) => {
      const metadata = clearReservation();
      return ({
        ok: true,
        ...(metadata.reservationCleanupFailed ? { metadata } : {}),
        data: { status: "saved", path, bytes },
        display: "Saved " + path,
      });
    };
    const download = async (url: string) => {
      signal.throwIfAborted();
      return saved(await send(httpsUrl.parse(url), { signal }, save));
    };
    const read = (response: Response) =>
      readResponseJsonWithinLimit(response, 65536, "Media task", 15000, signal);
    signal.throwIfAborted();
    const max = kind === "image" ? 16 * 1024 ** 2 : 48 * 1024 ** 2;
    const encoded = Math.ceil(max / 3) * 4;
    const readMedia = (res: Response) =>
      readResponseJsonWithinLimit(res, encoded + 65536, "Generated media", 30000, signal);
    const saveInline = async (data: string) => {
      if (!data || data.length > encoded) throw Error("Invalid media size");
      const bytes = Buffer.from(data, "base64");
      if (bytes.length > max || bytes.toString("base64") !== data)
        throw Error("Invalid media data");
      return saved(await save(new Response(bytes)));
    };
    const vertexPath = "/publishers/google/models/" + model;
    const operationPrefix = provider === "vertex"
      ? new URL(base).pathname.replace(/^\/v1(?:beta1)?\//, "") + vertexPath + "/operations/"
      : "";
    if (!job) {
      const postHeaders = { ...headers };
      const form = call.body instanceof FormData ? call.body : undefined;
      if (!form) postHeaders["Content-Type"] = "application/json";
      if (provider === "wan" && kind === "video") postHeaders["X-DashScope-Async"] = "enable";
      if (ctx.mediaJobs) {
        try {
          intent = ctx.mediaJobs.reserve(path);
        } catch {
          return {
            ok: false,
            error:
              "Could not reserve this destination. Check prior requests before retrying. No new request sent.",
          };
        }
      }
      submitting = true;
      const json = await send(
        base + call.endpoint,
        { method: "POST", headers: postHeaders, body: form ?? JSON.stringify(call.body), signal },
        call.output ? readMedia : read,
      );
      submitting = false;
      if (call.output) {
        signal.throwIfAborted();
        const output = call.output(json);
        if ("url" in output) return await download(output.url);
        return await saveInline(output.data);
      }
      const created = provider === "vertex"
        ? vertexTask(json, operationPrefix)
        : task(provider, json);
      if (created.state === "failed") {
        settle();
        return { ok: false, error: "Provider declined generation. Do not resubmit." };
      }
      settle(receipt(created.id));
      signal.throwIfAborted();
      return {
        ok: true,
        data: { job: receipt(created.id), path, status: "pending" },
        display: "Submitted. Check the same job to save the file.",
      };
    }
    const id = job.split(".")[0];
    const legacy = kind === "video" && (provider === "wan" || provider === "runway")
      && receipt(id, true) === job;
    if (!legacy && receipt(id) !== job)
      return { ok: false, error: "Use the original job, destination and conversation." };
    const url = base
      + (provider === "xai" || provider === "openai-compatible" || provider === "openrouter"
        ? "/videos/"
        : "/tasks/")
      + id;
    const interval = provider === "openrouter" ? 30000 : 10000;
    for (let i = 0; i * interval <= 60000; i++) {
      if (i) await wait(interval, undefined, { signal });
      if (provider === "vertex") {
        const operationName = operationPrefix + id;
        const result = vertexOperation.parse(
          await send(base + vertexPath + ":fetchPredictOperation", {
            method: "POST",
            headers: { ...headers, "Content-Type": "application/json" },
            signal,
            body: JSON.stringify({ operationName }),
          }, readMedia),
        );
        if (result.name !== operationName) throw Error("Unexpected job");
        if (!result.done && !result.error) continue;
        const video = result.response?.videos?.[0];
        if (result.error || !video) {
          settle();
          return {
            ok: false,
            metadata: { terminal: true },
            error: "No video returned. Do not resubmit.",
          };
        }
        return await saveInline(video.bytesBase64Encoded);
      }
      const result = task(provider, await send(url, { headers, signal }, read), id);
      signal.throwIfAborted();
      if (result.id !== id) throw Error("Unexpected job");
      if (result.state === "pending") continue;
      if (result.state === "failed") {
        settle();
        return {
          ok: false,
          metadata: { terminal: true },
          error: "Media task ended (" + result.reason + "). Do not resubmit.",
        };
      }
      if (provider === "openai-compatible" || provider === "openrouter") {
        // Construct the authenticated URL locally, ignoring links in the poll response.
        const content = provider === "openrouter" ? "/content?index=0" : "/content";
        return saved(await send(url + content, { headers, signal }, save));
      }
      if (!result.url) throw Error("Missing media");
      return await download(result.url);
    }
    return {
      ok: true,
      data: { job, path, status: "pending" },
      display: "Still generating. Continue polling the same job.",
    };
  } catch (error) {
    // A 402 from polling or the CDN cannot prove that the paid submission failed.
    if (submitting && error instanceof MediaHttpError && error.status === 402) {
      const metadata = clearReservation();
      return {
        ok: false,
        ...(metadata.reservationCleanupFailed ? { metadata } : {}),
        error: "HTTP 402. Insufficient media credits. Do not resubmit automatically.",
      };
    }
    const http = error instanceof MediaHttpError ? "HTTP " + error.status + ". " : "";
    return {
      ok: false,
      ...(job && !signal.aborted ? { metadata: { resume: true } } : {}),
      error: http + (job
        ? "Could not retrieve media. Resume the same job."
        : "Generation or saving unconfirmed. Check the provider before any paid retry."),
    };
  }
}
