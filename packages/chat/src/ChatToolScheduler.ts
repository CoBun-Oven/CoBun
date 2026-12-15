import { canonicalizeJson, redactSecrets } from "@cobun-oven/shared";
import type { CoBunContentBlock, CoBunToolCall } from "@cobun-oven/model-providers";
import type { ChatTool, ChatTurn } from "./index.js";

type Observation = { ok: boolean; content: string };
const parallelReads = 3;
const maximumProposals = 24;

/** Turn-scoped execution. Only explicitly independent reads can overlap or share an observation. */
export class ChatToolScheduler {
  private readonly reads = new Map<string, Promise<Observation>>();
  private remaining = maximumProposals;
  public constructor(
    private readonly tools: ReadonlyMap<string, ChatTool>,
    private readonly turn: Pick<ChatTurn, "signal" | "onToolStart" | "onToolEnd">,
  ) {}

  private async observe(call: CoBunToolCall): Promise<Observation> {
    const tool = this.tools.get(call.name);
    const { signal } = this.turn;
    signal.throwIfAborted();
    try {
      if (!tool) throw Error("This tool is not available in the conversation.");
      const input = tool.definition.inputSchema.parse(JSON.parse(call.arguments));
      const execute = async () => ({ ok: true, content: await tool.execute(input, signal) });
      if (!tool.independentRead) return await execute();
      const key = JSON.stringify([call.name, canonicalizeJson(input)]);
      const existing = this.reads.get(key);
      if (existing) return await existing;
      const pending = execute();
      this.reads.set(key, pending);
      try {
        return await pending;
      } catch (error) {
        this.reads.delete(key);
        throw error;
      }
    } catch (error) {
      signal.throwIfAborted();
      return {
        ok: false,
        content: error instanceof Error && error.message.trim()
          ? redactSecrets(error.message.trim()).slice(0, 500)
          : "The requested tool could not run.",
      };
    }
  }

  private async run(call: CoBunToolCall): Promise<CoBunContentBlock> {
    this.turn.signal.throwIfAborted();
    this.turn.onToolStart?.(call);
    const observation = await this.observe(call);
    this.turn.signal.throwIfAborted();
    this.turn.onToolEnd?.(call, observation);
    return {
      type: "tool_result",
      toolResult: {
        toolCallId: call.id,
        name: call.name,
        content: observation.content,
        isError: !observation.ok,
      },
    };
  }

  /** Preserve proposal order, including duplicates. Drain admitted reads before leaving the turn. */
  public async dispatch(calls: readonly CoBunToolCall[]): Promise<CoBunContentBlock[]> {
    if (calls.length > this.remaining) throw Error("The conversation exceeded its tool budget.");
    this.remaining -= calls.length;
    const results: CoBunContentBlock[] = [];
    const independent = (call: CoBunToolCall) =>
      this.tools.get(call.name)?.independentRead === true;
    for (let at = 0; at < calls.length;) {
      this.turn.signal.throwIfAborted();
      if (!independent(calls[at])) {
        this.reads.clear();
        results.push(await this.run(calls[at++]));
        continue;
      }
      const batch = [];
      while (at < calls.length && independent(calls[at]) && batch.length < parallelReads)
        batch.push(this.run(calls[at++]));
      const completed = await Promise.allSettled(batch);
      for (const result of completed) {
        if (result.status === "rejected") throw result.reason;
        results.push(result.value);
      }
    }
    return results;
  }
}
