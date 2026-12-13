import { randomUUID } from "node:crypto";
import type { CoBunContentBlock, CoBunMessage, CoBunToolCall } from "@cobun-oven/model-providers";

/** Persist each tool result and close interrupted exchanges without replaying tools. */
export class AgentToolTurn {
  private readonly results = new Map<string, CoBunContentBlock>();
  private readonly awaitingFinalization = new Set<string>();
  private message?: CoBunMessage;
  private dirty = false;
  private admittedThrough?: CoBunToolCall;

  constructor(
    private readonly calls: readonly CoBunToolCall[],
    private readonly history: CoBunMessage[],
    private readonly persist: () => void,
  ) {}

  public get throughCallId(): string | undefined {
    return this.admittedThrough?.id;
  }

  /** Mark the furthest call that could have started in a serial or parallel batch. */
  public admitThrough(call: CoBunToolCall): void {
    this.admittedThrough = call;
  }

  /** Retain the execution outcome while post-tool hooks, edit review and verification are pending. */
  public recordReturned(call: CoBunToolCall, ok: boolean): void {
    if (this.results.has(call.id)) return;
    this.awaitingFinalization.add(call.id);
    this.record(this.returnedResult(call, ok));
  }

  /** A late receipt can precede the cancellation record or refine an unknown result. */
  public recordLateReturn(call: CoBunToolCall, ok: boolean): void {
    const previous = this.results.get(call.id);
    if (previous) {
      if (previous.type !== "tool_result" || previous.toolResult.recovery !== "execution_unknown")
        return;
      this.results.delete(call.id);
    }
    this.record(this.returnedResult(call, ok));
  }

  private returnedResult(call: CoBunToolCall, ok: boolean): CoBunContentBlock {
    return {
      type: "tool_result",
      toolResult: {
        toolCallId: call.id,
        name: call.name,
        isError: true,
        recovery: ok ? "returned_success" : "returned_error",
        content: `The tool reported ${
          ok ? "success" : "failure"
        } before final checks were recorded. Inspect the current state and finish any outstanding checks before deciding whether to retry.`,
      },
    };
  }

  /** Save completed results immediately, in the original call order. */
  public record(...blocks: CoBunContentBlock[]): void {
    for (const block of blocks) {
      if (block.type !== "tool_result")
        throw new Error("Expected tool result.");
      const id = block.toolResult.toolCallId;
      if (!this.calls.some((call) => call.id === id))
        throw new Error("Tool result has no call in the current turn.");
      if (this.results.has(id) && !this.awaitingFinalization.delete(id)) continue;
      this.dirty = true;
      this.results.set(id, block);
    }
    if (!this.dirty) return;
    if (!this.message) {
      this.message = {
        id: `msg_tool_${randomUUID()}`,
        role: "tool",
        createdAt: new Date().toISOString(),
        content: [],
      };
      this.history.push(this.message);
    }
    this.message.content = this.calls.flatMap((call) => {
      const result = this.results.get(call.id);
      return result ? [result] : [];
    });
    this.persist();
    this.dirty = false;
  }

  /** Close every remaining call on cancellation or failure, never implying success. */
  public close(): void {
    const activeIndex = this.admittedThrough ? this.calls.indexOf(this.admittedThrough) : -1;
    const unstarted = new Set(this.calls.slice(activeIndex + 1));
    const missing = this.calls.filter((call) => !this.results.has(call.id));
    this.record(
      ...missing.map((call): CoBunContentBlock => ({
        type: "tool_result",
        toolResult: {
          toolCallId: call.id,
          name: call.name,
          isError: true,
          recovery: unstarted.has(call) ? "not_started" : "execution_unknown",
          content: unstarted.has(call)
            ? "Execution stopped before this queued call started."
            : "Execution stopped before a result was recorded. This tool was not replayed. Its outcome may be unknown; inspect the current state before retrying.",
        },
      })),
    );
  }
}
