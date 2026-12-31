import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  ImageMediaType,
  IMAGE_ATTACHMENT_LIMIT_BYTES,
  matchesImageSignature,
} from "./ComposerDraft.js";
import { collectWebUiMessagePage } from "./WebUiHistory.js";
import type { WebUiLoopSnapshot, WebUiImageAttachment } from "./WebUiContracts.js";

export const ReplaySource = z.object({
  position: z.number().int().min(1).max(9_999_999),
  reply: z.string().min(1).max(512),
  question: z.string().min(1).max(512),
}).strict();
const SavedImage = z.object({
  type: z.literal("image"),
  mediaType: ImageMediaType,
  name: z.string().max(255).optional(),
  data: z.string().min(1).max(4 * Math.ceil(IMAGE_ATTACHMENT_LIMIT_BYTES / 3)),
});
const SavedUser = z.object({
  role: z.literal("user"),
  id: z.string(),
  content: z.array(z.unknown()),
});

/** Resolve only the exact preceding user turn. Never copy a composer upload or a tool result. */
export function replayImages(
  loop: WebUiLoopSnapshot | undefined,
  source: z.infer<typeof ReplaySource>,
  prompt: string,
): WebUiImageAttachment[] | undefined {
  const { messages } = collectWebUiMessagePage(loop, { before: source.position + 1, limit: 20 });
  const reply = messages.at(-1), user = messages.at(-2);
  if (
    !reply || reply.position !== source.position || reply.id !== source.reply
    || reply.role === "user"
    || user?.id !== source.question || user.role !== "user" || user.text.trim() !== prompt
    || (user.turnId && reply.turnId && user.turnId !== reply.turnId)
  ) return;
  const images = user.blocks.filter(block => block.type === "image");
  if (!images.length) return [];
  if (images.length > 4) return;
  const saved = SavedUser.safeParse(loop?.getHistory?.()[user.historyIndex]);
  if (!saved.success || saved.data.id !== user.id) return;
  const files: WebUiImageAttachment[] = [];
  for (const block of saved.data.content) {
    const image = SavedImage.safeParse(block);
    if (!image.success) continue;
    const { data, mediaType, name } = image.data;
    const bytes = Buffer.from(data, "base64");
    if (
      bytes.length > IMAGE_ATTACHMENT_LIMIT_BYTES || bytes.toString("base64") !== data
      || !matchesImageSignature(mediaType, bytes)
    ) return;
    files.push({
      id: "replay_" + randomUUID(),
      name: name || "image",
      data,
      mediaType,
      size: bytes.length,
    });
  }
  return files.length === images.length ? files : undefined;
}
