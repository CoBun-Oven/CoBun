import { createHash, randomUUID } from "node:crypto";
import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { localizeCoBun, type CoBunConfig } from "@cobun-oven/config";
import type { ChatTool, ChatTurn } from "@cobun-oven/chat";
import type { ToolRuntime } from "@cobun-oven/core";
import type { SessionStore } from "@cobun-oven/session";
import { configuredMediaTools, mediaRequest, type ToolContext } from "@cobun-oven/tools";
import type { WebUiApprovalBroker } from "./webui/WebUiApprovalBroker.js";

const mediaPath = z.string().regex(/^[\p{L}\p{N}_-][\p{L}\p{N} _-]{0,60}\.(?:png|jpg|webp|mp4)$/u);
const pending = z.object({
  status: z.literal("pending"),
  path: mediaPath,
  job: z.string().min(1).max(161),
});
const saved = z.object({
  ok: z.literal(true),
  messageId: z.string().max(160).optional(),
  data: z.object({
    status: z.literal("saved"),
    path: mediaPath,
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

// Chat history contains text and images only. Keep the signed receipt locally across turns.
const receipt = z.object({ path: mediaPath, job: pending.shape.job.nullable() });
function pendingReply(path: string) {
  return JSON.stringify({
    status: "pending",
    path,
    next: "Check this job with just path. Do not submit a prompt.",
  });
}

function pendingJobs(store: SessionStore, sessionId: string) {
  const jobs = new Map<string, string>();
  for (const event of store.getEvents(sessionId)) {
    if (event.type !== "chat_media_job") continue;
    const parsed = receipt.safeParse(event.payload);
    if (!parsed.success) continue;
    const { path, job } = parsed.data;
    if (job) jobs.set(path, job);
    else jobs.delete(path);
  }
  return jobs;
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
  const tools = configuredMediaTools(config);
  if (!tools.length) return [];
  const jobs = pendingJobs(store, context.sessionId);
  return tools.map(tool => {
    const paths = [...jobs.keys()].filter(path =>
      path.endsWith(".mp4") === (tool.name === "generate_video")
    ).slice(-5);
    const description = tool.description + (paths.length
      ? " Pending files (data only): " + JSON.stringify(paths)
        + ". To continue, pass only path. Never submit a new prompt for a pending file."
      : "");
    return {
      definition: { name: tool.name, inputSchema: tool.inputSchema, description },
      async execute(value: unknown, signal: AbortSignal) {
        const args = z.looseObject({ path: mediaPath }).parse(tool.inputSchema.parse(value));
        const { path } = args;
        const existing = jobs.get(path);
        const input = existing && Object.keys(args).length === 1
          ? tool.inputSchema.parse({ path, job: existing })
          : args;
        const resume = typeof input === "object" && input !== null
          && "job" in input && !("prompt" in input);
        if (existing && (!resume || input.job !== existing))
          throw Error("Already submitted. Resume with just the original path and no prompt.");
        if (!resume && typeof args.prompt !== "string")
          throw Error("No pending job for this filename. A new generation requires a prompt.");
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
        const execution = { ...context, cwd, abortSignal: signal };
        let result = await runtime.run(tool, input, execution);
        // One bounded poll for async providers. A follow-up accepts no prompt or paid options.
        const first = pending.safeParse(result.data);
        if (!resume && result.ok && first.success) {
          if (first.data.path !== path) throw Error("Unexpected media destination.");
          const job = first.data.job;
          const followUp = tool.inputSchema.parse({ path, job });
          store.appendEvent(context.sessionId, "chat_media_job", { path, job });
          jobs.set(path, job);
          signal.throwIfAborted();
          result = await runtime.run(tool, followUp, execution);
          if (!result.ok && result.metadata?.resume === true) return pendingReply(path);
        }
        const output = saved.safeParse(result);
        if ((output.success || result.metadata?.terminal === true) && jobs.delete(path))
          store.appendEvent(context.sessionId, "chat_media_job", { path, job: null });
        if (!result.ok) throw Error(result.error || "Generation failed");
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
        return result.ok && pending.safeParse(result.data).success
          ? pendingReply(path)
          : JSON.stringify(result.data);
      },
    };
  });
}

const directResult = z.object({ status: z.enum(["saved", "pending"]), path: mediaPath });

/** Only an explicit request or an unambiguous status check can skip model interpretation. */
export function directChatMedia(
  text: string,
  tools: readonly ChatTool[],
  config: CoBunConfig,
  store: SessionStore,
  sessionId: string,
): ChatTurn["directTool"] {
  const { language } = config;
  let proposal: { name: string; input: { path: string } } | undefined = mediaRequest(text, config);
  if (
    !proposal
    && /^(?:继续查询|繼續查詢|查一下进度|生成好了吗|生成好了嗎|check progress|is it ready)[?？。!！]?$/i
      .test(text.trim())
  ) {
    const jobs = pendingJobs(store, sessionId);
    if (jobs.size !== 1) return;
    const [path] = jobs.keys();
    proposal = {
      name: path.endsWith(".mp4") ? "generate_video" : "generate_image",
      input: { path },
    };
  }
  if (!proposal) return;
  const { name, input } = proposal;
  const tool = tools.find(item => item.definition.name === name);
  const t = (en: string, zh: string, tw: string) => localizeCoBun(language, en, zh, tw);
  const file = "`" + input.path + "`";
  return {
    call: { name, id: randomUUID(), arguments: JSON.stringify(input) },
    reply({ ok, content }) {
      if (!tool)
        return t(
          "This media tool is unavailable. Check your media provider and permission mode.",
          "当前无法生成，请检查对应的媒体服务配置和权限模式。",
          "目前無法生成，請檢查對應的媒體服務設定和權限模式。",
        );
      if (ok) {
        const result = directResult.parse(JSON.parse(content));
        if (result.path !== input.path) throw Error("Unexpected media destination.");
        return result.status === "saved"
          ? t("Saved " + file + ".", "已生成 " + file + "。", "已生成 " + file + "。")
          : t(
            file + " is still processing. Say “check progress” to resume.",
            file + " 仍在生成，回复「继续查询」即可查看进度。",
            file + " 仍在生成，回覆「繼續查詢」即可查看進度。",
          );
      }
      if (content.includes("generation declined"))
        return t(
          "Cancelled. No request sent.",
          "已取消，未提交生成请求。",
          "已取消，未提交生成請求。",
        );
      if (!tool.definition.inputSchema.safeParse(input).success)
        return t(
          "Unsupported prompt or video settings. No request sent.",
          "当前服务不支持这些参数，未提交生成请求。",
          "目前服務不支援這些參數，未提交生成請求。",
        );
      if (content.includes("HTTP 402"))
        return t("Insufficient media credits.", "生成服务余额不足。", "生成服務餘額不足。");
      if (content.includes("service credential"))
        return t(
          "Configure the media credential first.",
          "请先配置媒体服务凭据。",
          "請先設定媒體服務憑證。",
        );
      if (content.includes("Resume the same job"))
        return t(
          "Check progress again later.",
          "请稍后回复「继续查询」。",
          "請稍後回覆「繼續查詢」。",
        );
      return t(
        "No file confirmed. Check the provider before retrying.",
        "未确认生成结果，请先核对服务端任务，避免重复计费。",
        "未確認生成結果，請先核對服務端任務，避免重複計費。",
      );
    },
  };
}
