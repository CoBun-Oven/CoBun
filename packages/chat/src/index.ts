import { readCompletedModelStream } from "@cobun-oven/model-providers";
import type {
  CoBunContentBlock,
  ClaudeThinkingPrefixRecovery,
  CoBunMessage,
  CoBunToolCall,
  CoBunToolDefinition,
  ModelProvider,
  ModelChatInput,
  ModelEvent,
  TokenUsage,
} from "@cobun-oven/model-providers";

import { fitChatRequest, type ChatRequestBudget } from "./ChatRequestBudget.js";

export type { ChatRequestBudget } from "./ChatRequestBudget.js";

/** A tool granted by the host for the current conversation turn. */
export interface ChatTool {
  definition: CoBunToolDefinition;
  execute(input: unknown, signal: AbortSignal): Promise<string>;
}

export interface ChatTurn {
  provider: Pick<ModelProvider, "chat" | "estimateImageTokens">;
  budget?: ChatRequestBudget;
  model: string;
  history: readonly CoBunMessage[];
  system?: string;
  tools?: readonly ChatTool[];
  signal: AbortSignal;
  userId?: string;
  promptCacheKey?: string;
  onText(text: string): void;
  /** Last available receipt per request, including partial usage after a failed stream. */
  onUsage?(usage: TokenUsage): void;
  onToolStart?(call: CoBunToolCall): void;
  onToolEnd?(call: CoBunToolCall, result: { ok: boolean; content: string }): void;
}

const MAX_TOOL_ROUNDS = 8;

function message(role: CoBunMessage["role"], content: CoBunContentBlock[]): CoBunMessage {
  return { id: crypto.randomUUID(), role, content, createdAt: new Date().toISOString() };
}

async function runTool(
  call: CoBunToolCall,
  tools: ReadonlyMap<string, ChatTool>,
  signal: AbortSignal,
): Promise<CoBunContentBlock> {
  signal.throwIfAborted();
  const tool = tools.get(call.name);
  try {
    if (!tool) throw new Error("This tool is not available in the conversation.");
    const input = tool.definition.inputSchema.parse(JSON.parse(call.arguments));
    const content = await tool.execute(input, signal);
    signal.throwIfAborted();
    return {
      type: "tool_result",
      toolResult: { toolCallId: call.id, name: call.name, content, isError: false },
    };
  } catch (error) {
    signal.throwIfAborted();
    const detail = error instanceof Error && error.message.trim()
      ? error.message.trim().slice(0, 500)
      : "The requested tool could not run.";
    return {
      type: "tool_result",
      toolResult: {
        toolCallId: call.id,
        name: call.name,
        content: detail,
        isError: true,
      },
    };
  }
}

function appendReplyDelta(
  event: Extract<ModelEvent, { type: "text_delta" | "thinking_delta" }>,
  content: CoBunContentBlock[],
  indexed: Map<number, CoBunContentBlock>,
): void {
  const prior = event.blockIndex === undefined ? content.at(-1) : indexed.get(event.blockIndex);
  let block: CoBunContentBlock;
  if (event.type === "text_delta") {
    if (prior?.type === "text") {
      prior.text += event.text;
      return;
    }
    block = { type: "text", text: event.text };
  } else {
    if (
      prior?.type === "thinking"
      && (event.blockIndex !== undefined || !(prior.signature && event.text))
    ) {
      prior.text += event.text;
      if (event.signature) prior.signature = (prior.signature ?? "") + event.signature;
      return;
    }
    block = {
      type: "thinking",
      text: event.text,
      ...(event.signature ? { signature: event.signature } : {}),
    };
  }
  if (event.blockIndex === undefined) content.push(block);
  else indexed.set(event.blockIndex, block);
}

/** Run a conversation turn using the provider and capabilities supplied by its host. */
export async function runChatTurn(turn: ChatTurn): Promise<void> {
  const tools = new Map(turn.tools?.map(tool => [tool.definition.name, tool]));
  const definitions = Array.from(tools.values(), tool => tool.definition);
  const messages = [...turn.history];
  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    turn.signal.throwIfAborted();
    const content: CoBunContentBlock[] = [];
    const indexed = new Map<number, CoBunContentBlock>();
    const calls: CoBunToolCall[] = [];
    let prefixRecovery: ClaudeThinkingPrefixRecovery | undefined;
    let pendingUsage: TokenUsage | undefined;
    let usageFinal = false;
    let completed = false;
    const input: ModelChatInput = {
      model: turn.model,
      system: turn.system,
      messages: [...messages],
      tools: round < MAX_TOOL_ROUNDS ? definitions : [],
      abortSignal: turn.signal,
      ...(turn.userId ? { userId: turn.userId } : {}),
      ...(turn.promptCacheKey ? { promptCacheKey: turn.promptCacheKey } : {}),
      stream: true,
    };
    const request = turn.budget ? fitChatRequest(input, turn.budget, turn.provider) : input;
    try {
      for await (
        const event of readCompletedModelStream(turn.provider.chat(request), turn.signal)
      ) {
        if (event.type === "usage" && !usageFinal) {
          pendingUsage = event.usage;
          if (event.final) {
            usageFinal = true;
            turn.onUsage?.(event.usage);
          }
        }
        turn.signal.throwIfAborted();
        if (event.type === "response_metadata" && event.anthropicPrefixRecovery) {
          prefixRecovery = event.anthropicPrefixRecovery;
        } else if (event.type === "text_delta" || event.type === "thinking_delta") {
          appendReplyDelta(event, content, indexed);
          if (event.type === "text_delta") turn.onText(event.text);
        } else if (event.type === "redacted_thinking") {
          indexed.set(event.blockIndex, { type: "redacted_thinking", data: event.data });
        } else if (event.type === "tool_call") {
          const call = event.toolCall;
          calls.push(call);
          const block = { type: "tool_call", toolCall: call } as const;
          if (event.blockIndex === undefined) content.push(block);
          else indexed.set(event.blockIndex, block);
        } else if (event.type === "done") completed = true;
      }
    } finally {
      if (pendingUsage && !usageFinal)
        turn.onUsage?.(completed ? pendingUsage : { ...pendingUsage, incomplete: true });
    }
    turn.signal.throwIfAborted();
    if (!calls.length) return;
    if (round === MAX_TOOL_ROUNDS) throw new Error("The conversation exceeded its tool budget.");
    const orderedBlocks = [...indexed].sort(([left], [right]) => left - right);
    const assistant = message("assistant", [
      ...content,
      ...orderedBlocks.map(([, block]) => block),
    ]);
    if (prefixRecovery) assistant.metadata = { anthropicPrefixRecovery: prefixRecovery };
    messages.push(assistant);
    const results: CoBunContentBlock[] = [];
    for (const call of calls) {
      turn.signal.throwIfAborted();
      turn.onToolStart?.(call);
      const block = await runTool(call, tools, turn.signal);
      if (block.type === "tool_result") {
        turn.onToolEnd?.(call, {
          ok: !block.toolResult.isError,
          content: block.toolResult.content,
        });
      }
      results.push(block);
    }
    messages.push(message("tool", results));
  }
}
