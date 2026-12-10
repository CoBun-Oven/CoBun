import type {
  CoBunContentBlock,
  CoBunMessage,
  CoBunToolCall,
  CoBunToolDefinition,
  ModelProvider,
  TokenUsage,
} from "@cobun-oven/model-providers";

/** A tool granted by the host for the current conversation turn. */
export interface ChatTool {
  definition: CoBunToolDefinition;
  execute(input: unknown, signal: AbortSignal): Promise<string>;
}

export interface ChatTurn {
  provider: Pick<ModelProvider, "chat">;
  model: string;
  history: readonly CoBunMessage[];
  system?: string;
  tools?: readonly ChatTool[];
  signal: AbortSignal;
  userId?: string;
  promptCacheKey?: string;
  onText(text: string): void;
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

/** Run a conversation turn using the provider and capabilities supplied by its host. */
export async function runChatTurn(turn: ChatTurn): Promise<void> {
  const tools = new Map(turn.tools?.map(tool => [tool.definition.name, tool]));
  const definitions = Array.from(tools.values(), tool => tool.definition);
  const messages = [...turn.history];
  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    turn.signal.throwIfAborted();
    const content: CoBunContentBlock[] = [];
    const calls = new Map<string, CoBunToolCall>();
    let text = "";
    let completed = false;
    for await (const event of turn.provider.chat({
      model: turn.model,
      system: turn.system,
      messages: [...messages],
      tools: round < MAX_TOOL_ROUNDS ? definitions : [],
      abortSignal: turn.signal,
      ...(turn.userId ? { userId: turn.userId } : {}),
      ...(turn.promptCacheKey ? { promptCacheKey: turn.promptCacheKey } : {}),
      stream: true,
    })) {
      turn.signal.throwIfAborted();
      if (event.type === "error") throw event.error;
      if (event.type === "usage") turn.onUsage?.(event.usage);
      if (event.type === "text_delta") {
        text += event.text;
        turn.onText(event.text);
      }
      if (event.type === "tool_call") calls.set(event.toolCall.id, event.toolCall);
      if (event.type === "done") completed = true;
    }
    turn.signal.throwIfAborted();
    if (!completed) throw new Error("The model stream ended before it completed.");
    if (!calls.size) return;
    if (round === MAX_TOOL_ROUNDS) throw new Error("The conversation exceeded its tool budget.");
    if (text) content.push({ type: "text", text });
    for (const toolCall of calls.values()) content.push({ type: "tool_call", toolCall });
    messages.push(message("assistant", content));
    const results: CoBunContentBlock[] = [];
    for (const call of calls.values()) {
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
