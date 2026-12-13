import { describe, expect, it, mockTools as vi } from "../../../../scripts/testing/support.mjs";
import type { CoBunContentBlock, CoBunMessage } from "@cobun-oven/model-providers";
import { BashTool } from "@cobun-oven/tools";
import { AgentToolTurn } from "./AgentToolTurn.js";
import { createInterruptedToolReplayGuard } from "./InterruptedToolReplay.js";

describe("tool turn durability", () => {
  const calls = ["first", "second", "third"].map((id) => ({
    id,
    name: "read_file",
    arguments: "{}",
  }));
  const result = (id: string): CoBunContentBlock => ({
    type: "tool_result",
    toolResult: { toolCallId: id, name: "read_file", content: `result ${id}` },
  });

  it("can restore replay protection alongside a malformed interrupted call", () => {
    const tool = new BashTool();
    const guard = createInterruptedToolReplayGuard([]);
    guard.remember({ id: "partial", name: tool.name, arguments: "{" });
    guard.remember({ id: "ran", name: tool.name, arguments: '{"timeoutMs":1000,"command":"ls"}' });
    const check = (args: object) => guard.check(tool, args, tool.inputSchema.parse(args));
    expect(check({ command: "ls", timeoutMs: 1000 })).toContain("already attempted");
    expect(check({ command: "pwd" })).toBeUndefined();
  });

  it("persists each completion and fills only missing results on interruption", () => {
    const history: CoBunMessage[] = [];
    const snapshots: CoBunMessage[][] = [];
    const turn = new AgentToolTurn(calls, history, () => snapshots.push(structuredClone(history)));
    turn.admitThrough(calls[2]);
    turn.record(result("second"));
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0][0].content).toEqual([result("second")]);
    turn.record(result("first"));
    turn.close();
    expect(history[0].content.slice(0, 2)).toEqual([
      result("first"),
      result("second"),
    ]);
    expect(history[0].content[2]).toMatchObject({
      toolResult: {
        toolCallId: "third",
        isError: true,
        content: expect.stringContaining("not replayed"),
      },
    });
    const saved = snapshots.length;
    turn.close();
    expect(snapshots).toHaveLength(saved);
  });

  it("retains a returned error, retries an interrupted save, and replaces the provisional outcome once", () => {
    const history: CoBunMessage[] = [];
    let flaky = true;
    const persist = vi.fn(() => {
      if (flaky) {
        flaky = false;
        throw Error("temporary write failure");
      }
    });
    const turn = new AgentToolTurn(calls.slice(0, 1), history, persist);
    expect(() => turn.recordReturned(calls[0], false)).toThrow("temporary write failure");
    turn.close();
    expect(persist).toHaveBeenCalledTimes(2);
    const error = {
      type: "tool_result" as const,
      toolResult: {
        toolCallId: "first",
        name: "read_file",
        isError: true,
        content: "Final failure",
      },
    };
    turn.record(error);
    turn.record(result("first"));
    turn.close();
    expect(history[0].content).toEqual([error]);
    expect(persist).toHaveBeenCalledTimes(3);
  });

  it("keeps an early late receipt through cancellation and ignores duplicates or queued calls", () => {
    const history: CoBunMessage[] = [];
    const turn = new AgentToolTurn(calls, history, vi.fn());
    turn.admitThrough(calls[1]);
    turn.record(result("first"));
    turn.recordLateReturn(calls[1], true);
    turn.record(result("second"));
    turn.close();
    turn.recordLateReturn(calls[0], false);
    turn.recordLateReturn(calls[1], false);
    turn.recordLateReturn(calls[2], true);
    expect(history[0].content).toMatchObject([
      result("first"),
      { toolResult: { isError: true, recovery: "returned_success" } },
      { toolResult: { recovery: "not_started" } },
    ]);
  });

  it("does not overwrite completed results or invent a result for an unknown call", () => {
    const history: CoBunMessage[] = [];
    const turn = new AgentToolTurn(calls.slice(0, 1), history, vi.fn());
    turn.record(result("first"));
    turn.record({
      type: "tool_result",
      toolResult: {
        toolCallId: "first",
        name: "read_file",
        content: "interrupted",
        isError: true,
      },
    });
    turn.close();
    expect(history[0].content).toEqual([result("first")]);
    expect(() => turn.record(result("unexpected"))).toThrow();
  });
});
