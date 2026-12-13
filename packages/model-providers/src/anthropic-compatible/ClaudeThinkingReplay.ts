import { createHash } from "node:crypto";
import { z } from "zod";
import type { ClaudeThinkingPrefixRecovery, CoBunMessage } from "../types.js";

const PrefixRecovery = z.object({ blockFingerprint: z.string().regex(/^[a-f0-9]{64}$/u) });
const ClaudeInvalidRequest = z.object({
  type: z.literal("error"),
  error: z.object({ type: z.literal("invalid_request_error"), message: z.string() }),
});

interface ReplayBlock {
  type: string;
  signature?: string;
  data?: string;
}

interface ReplayMessage {
  content: ReplayBlock[];
}

interface BlockPosition {
  messageIndex: number;
  blockIndex: number;
}

export const CLAUDE_THINKING_BINDING_BETA = "thinking-binding-controls-2026-08-01";

function fingerprint(block: ReplayBlock | undefined): string | undefined {
  if (!block) return;
  const proof = block.type === "thinking"
    ? block.signature
    : block.type === "redacted_thinking"
    ? block.data
    : undefined;
  if (proof) return createHash("sha256").update(block.type + "\0" + proof).digest("hex");
}

export function hasClaudeReplay(messages: readonly ReplayMessage[]): boolean {
  return messages.some(message =>
    message.content.some(block =>
      (block.type === "thinking" && Boolean(block.signature)) || block.type === "redacted_thinking"
    )
  );
}

/** Read recovery evidence from persisted assistant messages without trusting free-form metadata. */
export function priorClaudePrefixMismatch(
  history: readonly CoBunMessage[],
  outgoing: readonly ReplayMessage[],
): (BlockPosition & ClaudeThinkingPrefixRecovery) | undefined {
  const previous = new Set<string>();
  for (const message of history) {
    if (message.role !== "assistant" || !message.metadata?.anthropicPrefixRecovery) continue;
    const result = PrefixRecovery.safeParse(message.metadata.anthropicPrefixRecovery);
    if (result.success) previous.add(result.data.blockFingerprint);
  }
  if (!previous.size) return;
  for (const [messageIndex, message] of outgoing.entries()) {
    for (const [blockIndex, block] of message.content.entries()) {
      const blockFingerprint = fingerprint(block);
      if (blockFingerprint && previous.has(blockFingerprint))
        return { messageIndex, blockIndex, blockFingerprint };
    }
  }
}

export function matchClaudePrefixError(
  responseText: string,
  outgoing: readonly ReplayMessage[],
): (BlockPosition & ClaudeThinkingPrefixRecovery) | undefined {
  let body: unknown;
  try {
    body = JSON.parse(responseText);
  } catch {
    return;
  }
  const result = ClaudeInvalidRequest.safeParse(body);
  if (!result.success) return;
  const error = result.data.error.message;
  const path = /^messages\.(\d+)\.content\.(\d+):\s/iu.exec(error);
  if (!path || !/\bis bound to a different conversation\b/iu.test(error)) return;
  const messageIndex = Number(path[1]);
  const blockIndex = Number(path[2]);
  const blockFingerprint = fingerprint(outgoing[messageIndex]?.content[blockIndex]);
  if (blockFingerprint) return { messageIndex, blockIndex, blockFingerprint };
}

/** Apply Anthropic's suffix removal to a request copy when adaptive binding is unavailable. */
export function removeStaleClaudeThinking<Block extends ReplayBlock>(
  messages: readonly { role: "user" | "assistant"; content: Block[] }[],
  firstInvalid: BlockPosition,
): Array<{ role: "user" | "assistant"; content: Block[] }> {
  return messages.flatMap((message, messageIndex) => {
    if (messageIndex < firstInvalid.messageIndex) return [message];
    const content = message.content.filter((block, blockIndex) =>
      (messageIndex === firstInvalid.messageIndex && blockIndex < firstInvalid.blockIndex)
      || (block.type !== "thinking" && block.type !== "redacted_thinking")
    );
    return content.length ? [{ ...message, content }] : [];
  });
}
