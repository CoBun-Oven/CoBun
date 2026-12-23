import { redactSecrets } from "@cobun-oven/shared";
import { mediaPath } from "@cobun-oven/tools";
import { z } from "zod";
import type { WebUiApprovalSnapshot } from "./WebUiContracts.js";

const submission = z.strictObject({
  prompt: z.string().min(1).max(5000),
  path: mediaPath,
});
const videoSubmission = submission.extend({
  ratio: z.string().regex(/^\d{1,2}:\d{1,2}$/).optional(),
  duration: z.number().int().min(1).max(60).optional(),
  resolution: z.string().regex(/^\d{3,4}P$/).optional(),
});

/** Preserve every parameter. Unknown or extended payloads keep their full preview. */
export function mediaApprovalPreview(
  toolName: string,
  preview?: string,
): Pick<WebUiApprovalSnapshot, "media" | "preview"> {
  const video = toolName === "generate_video";
  if (!preview || preview.length > 24000 || (!video && toolName !== "generate_image"))
    return { preview };
  try {
    const parsed = (video ? videoSubmission : submission).safeParse(JSON.parse(preview));
    if (!parsed.success || parsed.data.path.endsWith(".mp4") !== video) return { preview };
    const { path, ratio, duration, resolution, prompt }: z.infer<typeof videoSubmission> =
      parsed.data;
    const summary = [path, duration && duration + " s", ratio, resolution].filter(Boolean).join(
      "  ·  ",
    );
    return { media: video ? "video" : "image", preview: summary + "\n" + prompt };
  } catch {
    return { preview };
  }
}

const approval = z.object({
  id: z.string(),
  kind: z.enum(["tool", "change", "action"]),
  title: z.string(),
  reason: z.string(),
  media: z.enum(["image", "video"]).optional().catch(undefined),
  preview: z.string().optional().catch(undefined),
  toolCallId: z.string().optional().catch(undefined),
  agentId: z.string().regex(/^agent_[a-z0-9-]+$/).optional().catch(undefined),
  agentRole: z.string().optional().catch(undefined),
  requestedAt: z.string().catch(""),
});

/** Project both queued and external approval snapshots through one bounded, redacted shape. */
export function collectWebUiApproval(input: unknown): WebUiApprovalSnapshot | undefined {
  const parsed = approval.safeParse(input);
  if (!parsed.success) return;
  const value = parsed.data;
  const id = safeApprovalText(value.id, 200);
  const title = safeApprovalText(value.title, 200);
  const reason = safeApprovalText(value.reason, 1500);
  if (!id || !title || !reason) return;
  return {
    id,
    kind: value.kind,
    title,
    reason,
    ...(value.kind === "tool" && value.media ? { media: value.media } : {}),
    preview: value.preview ? safeApprovalText(value.preview, 24000, true) : undefined,
    toolCallId: value.toolCallId ? safeApprovalText(value.toolCallId, 200) : undefined,
    agentId: value.agentId?.slice(0, 128),
    agentRole: value.agentRole ? safeApprovalText(value.agentRole, 80) : undefined,
    requestedAt: safeApprovalText(value.requestedAt, 100),
  };
}

function safeApprovalText(
  value: string,
  maxLength: number,
  preserveLines = false,
): string {
  const safe = redactSecrets(value.replace(/\u001b\[[0-9;]*m/g, "")).replace(
    preserveLines
      ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g
      : /[\u0000-\u001f\u007f]/g,
    " ",
  );
  return (preserveLines ? safe : safe.replace(/\s+/g, " "))
    .trim()
    .slice(0, maxLength);
}
