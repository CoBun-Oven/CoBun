import { z } from "zod";
import type { CoBunConfig } from "@cobun-oven/config";
import type { CoBunMessage } from "@cobun-oven/model-providers";
import {
  mediaIntent,
  mediaRequest,
  progressPath,
  pendingMediaReceipt as submittedMedia,
} from "@cobun-oven/tools";

/** Follow a direct asynchronous submission once. Never infer a job from prose or send the prompt again. */
function mediaPoll(history: readonly CoBunMessage[]) {
  const owner = history.at(-2), result = history.at(-1);
  const call = owner?.content[0], reply = result?.content[0];
  if (
    owner?.role !== "assistant" || owner.metadata?.kind !== "media_request"
    || call?.type !== "tool_call" || result?.role !== "tool" || reply?.type !== "tool_result"
    || reply.toolResult.isError || reply.toolResult.toolCallId !== call.toolCall.id
    || reply.toolResult.name !== call.toolCall.name
    || !["generate_image", "generate_video"].includes(call.toolCall.name)
  ) return;
  try {
    const { path, job } = submittedMedia.parse(JSON.parse(reply.toolResult.content));
    const original = z.object({ path: z.literal(path), prompt: z.string() });
    if (original.safeParse(JSON.parse(call.toolCall.arguments)).success)
      return { name: call.toolCall.name, input: { path, job } };
  } catch {
    return;
  }
}

/** Propose only an unambiguous request. Tool availability and approval still apply. */
export function proposeMedia(
  history: readonly CoBunMessage[],
  instruction: CoBunMessage | undefined,
  root: CoBunMessage | undefined,
  config: CoBunConfig,
  list: () => readonly { path: string; job?: string }[],
) {
  const block = instruction?.content[0];

  if (["plan", "strict"].includes(config.permissions.mode)) return;
  if (
    !instruction || instruction !== history.at(-1) || instruction !== root
    || instruction.metadata?.kind || instruction.content.length !== 1 || block?.type !== "text"
  ) return mediaPoll(history);
  if (mediaIntent(block.text)?.kind !== "progress")
    return mediaRequest(block.text, config, instruction.id);
  const pending = list();
  const path = progressPath(block.text, pending.map(row => row.path));
  const job = pending.find(row => row.path === path)?.job;
  if (path && job)
    return {
      name: path.endsWith(".mp4") ? "generate_video" : "generate_image",
      input: { path, job },
    };
}
