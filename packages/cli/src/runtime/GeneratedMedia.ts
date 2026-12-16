import { createHash, randomUUID } from "node:crypto";
import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { ChatTool } from "@cobun-oven/chat";
import type { ToolRuntime } from "@cobun-oven/core";
import type { SessionStore } from "@cobun-oven/session";
import { configuredMediaTools, type ToolContext } from "@cobun-oven/tools";
import type { WebUiApprovalBroker } from "./webui/WebUiApprovalBroker.js";

const saved = z.object({
  ok: z.literal(true),
  messageId: z.string().max(160).optional(),
  data: z.object({
    status: z.literal("saved"),
    path: z.string().regex(/^[\p{L}\p{N}_-][\p{L}\p{N} _-]{0,60}\.(?:png|jpg|webp|mp4)$/u),
  }),
});

/** Grant previews only for completed generator receipts, never paths inferred from prose. */
export function generatedMedia(
  tool: { toolName?: unknown; status?: unknown; outputJson?: unknown },
) {
  if (
    (tool.toolName !== "generate_video" && tool.toolName !== "generate_image")
    || tool.status !== "success"
    || typeof tool.outputJson !== "string" || tool.outputJson.length > 4096
  ) return;
  try {
    const result = saved.parse(JSON.parse(tool.outputJson));
    if (result.data.path.endsWith(".mp4") !== (tool.toolName === "generate_video")) return;
    return {
      media: result.data.path,
      ...(result.messageId ? { messageId: result.messageId } : {}),
    };
  } catch {
    return;
  }
}

/** A separate, private output directory per Chat. No project files are exposed to Chat. */
export async function chatMediaRoot(cwd: string, sessionId: string, create = false) {
  const root = await realpath(cwd);
  const path = join(root, "media-" + createHash("sha256").update(sessionId).digest("hex"));
  if (create)
    await mkdir(path, { mode: 0o700 }).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "EEXIST") throw e;
    });
  if (await realpath(path) !== path) throw Error("Invalid media directory");
  return path;
}

/** Media calls run serially, with a fresh paid-request approval before every submission. */
export function chatMediaTools(
  context: ToolContext,
  store: SessionStore,
  messageId: string,
  runtime: Pick<ToolRuntime, "run">,
  approval: WebUiApprovalBroker,
): ChatTool[] {
  const config = context.config;
  if (!config || ["strict", "plan"].includes(config.permissions.mode)) return [];
  return configuredMediaTools().map(tool => ({
    definition: tool,
    async execute(value: unknown, signal: AbortSignal) {
      const input = tool.inputSchema.parse(value);
      const resume = tool.name === "generate_video" && typeof input === "object" && input !== null
        && "job" in input && !("prompt" in input);
      const english = config.language === "en";
      if (
        !resume && !await approval.request({
          kind: "tool",
          title: tool.name === "generate_image"
            ? (english ? "Generate image" : "生成图片")
            : (english ? "Generate video" : "生成视频"),
          reason: english
            ? "Send this prompt to your configured media provider? Additional charges may apply."
            : "将以下提示词发送给已配置的生成服务，可能产生额外费用。",
          preview: JSON.stringify(input, null, 2),
        }, signal)
      ) throw Error("Media generation declined. Do not retry.");
      signal.throwIfAborted();
      const cwd = await chatMediaRoot(context.cwd, context.sessionId, true);
      const result = await runtime.run(tool, input, { ...context, cwd, abortSignal: signal });
      if (!result.ok) throw Error(result.error || "Generation failed");
      const output = saved.safeParse(result);
      if (output.success)
        store.recordToolCall({
          id: randomUUID(),
          sessionId: context.sessionId,
          toolName: tool.name,
          status: "success",
          risk: tool.risk,
          permissionDecision: resume ? "resume" : "approved",
          inputJson: "{}",
          outputJson: JSON.stringify({ ...output.data, messageId }),
        });
      return JSON.stringify(result.data);
    },
  }));
}
