import { createHash, randomUUID } from "node:crypto";
import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { localizeCoBun, type CoBunConfig } from "@cobun-oven/config";
import type { ChatTool, ChatTurn } from "@cobun-oven/chat";
import type { ToolRuntime } from "@cobun-oven/core";
import type { SessionStore } from "@cobun-oven/session";
import {
  configuredMediaTools,
  mediaIntent,
  progressPath,
  mediaRequest,
  mediaPath,
  pendingMediaReceipt as pending,
  readMediaReceipt,
  savedMediaReceipt as saved,
  type ImageTurn,
  type ToolContext,
} from "@cobun-oven/tools";
import { mediaApprovalPreview } from "./webui/WebUiApprovalContent.js";
import type { WebUiApprovalBroker } from "./webui/WebUiApprovalBroker.js";

/** Grant previews only for completed generator receipts, never paths inferred from prose. */
export function generatedMedia(tool: Parameters<typeof readMediaReceipt>[0]) {
  const result = readMediaReceipt(tool);
  if (!result) return;
  return { media: result.data.path, ...(result.messageId ? { messageId: result.messageId } : {}) };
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
  for (const { path, job } of store.media.list(sessionId)) {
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
  content: ImageTurn["content"] = [],
): ChatTool[] {
  const config = context.config;
  if (!config || ["strict", "plan"].includes(config.permissions.mode)) return [];
  const tools = configuredMediaTools(config, {
    content,
    calls: () => store.getToolCalls(context.sessionId),
  });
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
    // Only the host can supply a provider job. The Chat model sees a path, even on a retry.
    const inputSchema = tool.inputSchema instanceof z.ZodObject && "job" in tool.inputSchema.shape
      ? tool.inputSchema.omit({ job: true })
      : tool.inputSchema;
    function forgetJob(path: string) {
      if (!jobs.has(path)) return;
      store.appendEvent(context.sessionId, "chat_media_job", { path, job: null });
      jobs.delete(path);
    }
    return {
      definition: { name: tool.name, inputSchema, description },
      async execute(value: unknown, signal: AbortSignal) {
        signal.throwIfAborted();
        const args = z.looseObject({ path: mediaPath }).parse(inputSchema.parse(value));
        const { path } = args;
        const existing = jobs.get(path);
        const resume = existing !== undefined;
        if (resume && Object.keys(args).length !== 1)
          throw Error("Already submitted. Resume with just the original path and no prompt.");
        if (!resume && typeof args.prompt !== "string")
          throw Error("No pending job for this filename. A new generation requires a prompt.");
        const input = resume ? tool.inputSchema.parse({ path, job: existing }) : args;
        if (
          !resume && !await approval.request({
            kind: "tool",
            title: tool.name === "generate_image"
              ? localizeCoBun(config.language, "Generate image", "生成图片", "生成圖片")
              : localizeCoBun(config.language, "Generate video", "生成视频", "生成影片"),
            reason: [
              tool.approvalLabel,
              localizeCoBun(config.language, "Charges may apply", "可能产生费用", "可能產生費用"),
            ].filter(Boolean).join(" · "),
            ...mediaApprovalPreview(tool.name, JSON.stringify(input, null, 2)),
          }, signal)
        ) throw Error("Media generation declined. Do not retry.");
        signal.throwIfAborted();
        const cwd = await chatMediaRoot(context.cwd, context.sessionId, true);
        const execution = {
          ...context,
          cwd,
          abortSignal: signal,
          mediaJobs: store.media.bind(context.sessionId),
        };
        let result = await runtime.run(tool, input, execution);
        // One bounded poll for async providers. A follow-up accepts no prompt or paid options.
        const first = pending.safeParse(result.data);
        if (!resume && result.ok && first.success) {
          if (first.data.path !== path) throw Error("Unexpected media destination.");
          const job = first.data.job;
          const followUp = tool.inputSchema.parse({ path, job });
          // Built-in generators commit before returning. Retain legacy adapters as a fallback.
          if (
            !store.media.list(context.sessionId).some(row => row.path === path && row.job === job)
          )
            store.appendEvent(context.sessionId, "chat_media_job", { path, job });
          jobs.set(path, job);
          signal.throwIfAborted();
          result = await runtime.run(tool, followUp, execution);
        }
        if (!result.ok) {
          if (result.metadata?.terminal === true) forgetJob(path);
          else if (result.metadata?.resume === true && jobs.has(path)) return pendingReply(path);
          throw Error(result.error || "Generation failed");
        }
        const waiting = pending.safeParse(result.data);
        if (waiting.success) {
          if (waiting.data.path !== path || waiting.data.job !== jobs.get(path))
            throw Error("Unexpected media job.");
          return pendingReply(path);
        }
        const output = saved.safeParse(result);
        if (!output.success || output.data.data.path !== path)
          throw Error("Unexpected media destination.");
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
        forgetJob(path);
        return JSON.stringify(output.data.data);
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
  turnId?: string,
): ChatTurn["directTool"] {
  const { language } = config;
  let proposal: { name: string; input: { path: string } } | undefined = mediaRequest(
    text,
    config,
    turnId,
  );
  if (!proposal && mediaIntent(text)?.kind === "progress") {
    const jobs = pendingJobs(store, sessionId);
    const path = progressPath(text, [...jobs.keys()]);
    if (!path) return;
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
      if (content.includes("Reference unavailable"))
        return t(
          "Reattach the original image. No request sent.",
          "请重新上传原图，未提交生成请求。",
          "請重新上傳原圖，未提交生成請求。",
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
