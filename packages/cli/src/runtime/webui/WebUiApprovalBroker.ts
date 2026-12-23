import { randomUUID } from "node:crypto";
import { eventBus } from "@cobun-oven/core";
import { collectWebUiApproval, mediaApprovalPreview } from "./WebUiApprovalContent.js";
import type { WebUiApprovalDecision, WebUiApprovalSnapshot } from "./WebUiContracts.js";

const WEB_APPROVAL_TIMEOUT_MS = 10 * 60 * 1_000;

interface PendingApproval {
  snapshot: WebUiApprovalSnapshot;
  resolve(approved: boolean): void;
  timeout: ReturnType<typeof setTimeout>;
}

type QueuedApproval = Omit<PendingApproval, "timeout">;

const MAX_QUEUED_APPROVALS = 16;

export type WebUiApprovalRequest = Omit<
  WebUiApprovalSnapshot,
  "id" | "requestedAt"
>;

/** Localize known media requests without dropping custom policy reasons or previews. */
export function toolApprovalCopy(
  language: string,
  toolName: string,
  reason: string,
  preview?: string,
): Pick<WebUiApprovalRequest, "title" | "reason" | "preview" | "media"> {
  const t = (en: string, zh: string, tw: string) =>
    language === "en" ? en : language === "zh-TW" ? tw : zh;
  const image = toolName === "generate_image";
  const media = image || toolName === "generate_video";
  const content = mediaApprovalPreview(toolName, preview);
  const title = image
    ? t("Allow image generation?", "允许生成图片吗？", "允許生成圖片嗎？")
    : media
    ? t("Allow video generation?", "允许生成视频吗？", "允許生成影片嗎？")
    : t(
      `Allow CoBun to use ${toolName}?`,
      `允许 CoBun 使用 ${toolName}？`,
      `允許 CoBun 使用 ${toolName}？`,
    );
  const fee = media ? t("This may incur charges.", "可能产生费用", "可能產生費用") : "";
  if (
    media
    && reason.endsWith(
      " · Send this prompt to the configured media service? Additional charges may apply.",
    )
  ) {
    return { title, reason: reason.slice(0, reason.lastIndexOf(" · ")) + " · " + fee, ...content };
  }
  // Only combine the two fields when the entire policy message matches and the
  // destination fits the shorter reason limit without normalization or truncation.
  if (
    preview && preview.length <= 512 && !/[\u0000-\u001f\u007f]|\s{2}/u.test(preview)
    && reason === `Tool requested access to protected path "${preview}".`
  ) {
    const message = media
      ? t(
        `Save to protected path “${preview}”.`,
        `保存至受保护路径「${preview}」`,
        `儲存至受保護路徑「${preview}」`,
      )
      : t(
        `Access protected path “${preview}”.`,
        `请求访问受保护路径「${preview}」`,
        `請求存取受保護路徑「${preview}」`,
      );
    return { title, reason: [message, fee].filter(Boolean).join(language === "en" ? " " : " · ") };
  }
  return { title, reason: [fee, reason].filter(Boolean).join(" "), ...content };
}

/** Bridges one blocking agent confirmation to an authenticated Web UI. */
export class WebUiApprovalBroker {
  private pending: PendingApproval | undefined;
  private readonly queued: QueuedApproval[] = [];

  public getPending(): WebUiApprovalSnapshot | undefined {
    return this.pending ? { ...this.pending.snapshot } : undefined;
  }

  public request(request: WebUiApprovalRequest, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return Promise.resolve(false);
    if (this.queued.length >= MAX_QUEUED_APPROVALS) {
      throw new Error("Web UI approval queue capacity was reached.");
    }
    const snapshot = collectWebUiApproval({
      ...request,
      id: randomUUID(),
      requestedAt: new Date().toISOString(),
    });
    if (!snapshot) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const onAbort = () => {
        if (this.pending?.snapshot.id === snapshot.id) this.settle(false);
        else {
          const index = this.queued.indexOf(approval);
          if (index >= 0) this.queued.splice(index, 1)[0]!.resolve(false);
        }
      };
      const approval = {
        snapshot,
        resolve: (approved: boolean) => {
          signal?.removeEventListener("abort", onAbort);
          resolve(approved);
        },
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.queued.push(approval);
      this.activateNext();
    });
  }

  public respond(decision: WebUiApprovalDecision): {
    ok: boolean;
    message?: string;
  } {
    if (!this.pending || this.pending.snapshot.id !== decision.id) {
      return { ok: false, message: "Approval request is no longer active." };
    }
    this.settle(decision.approved);
    return { ok: true };
  }

  public cancel(): void {
    const queued = this.queued.splice(0);
    this.settle(false, false);
    for (const approval of queued) approval.resolve(false);
  }

  private settle(approved: boolean, activateNext = true): void {
    const pending = this.pending;
    if (!pending) return;
    this.pending = undefined;
    clearTimeout(pending.timeout);
    eventBus.emitEvent("web_approval_resolved", {
      approvalId: pending.snapshot.id,
      kind: pending.snapshot.kind,
      approved,
    });
    pending.resolve(approved);
    if (activateNext) this.activateNext();
  }

  private activateNext(): void {
    if (this.pending) return;
    const next = this.queued.shift();
    if (next) this.activate(next);
  }

  private activate(approval: QueuedApproval): void {
    const timeout = setTimeout(
      () => this.settle(false),
      WEB_APPROVAL_TIMEOUT_MS,
    );
    timeout.unref();
    this.pending = { ...approval, timeout };
    const snapshot = approval.snapshot;
    eventBus.emitEvent("web_approval_requested", {
      approvalId: snapshot.id,
      kind: snapshot.kind,
      title: snapshot.title,
      toolCallId: snapshot.toolCallId,
      agentId: snapshot.agentId,
      agentRole: snapshot.agentRole,
    });
  }
}
