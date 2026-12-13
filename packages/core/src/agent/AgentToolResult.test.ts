import type { CoBunMessage } from "@cobun-oven/model-providers";
import { contractFailure } from "@cobun-oven/tools";
import { expect, it, mockTools as vi } from "../../../../scripts/testing/support.mjs";
import { eventBus } from "../events/EventBus.js";
import { AgentToolTurn } from "./AgentToolTurn.js";
import { recordAgentToolResult } from "./AgentToolResult.js";

const call = { id: "read-1", name: "read_file", arguments: "{}" };
function fixture() {
  const history: CoBunMessage[] = [], snapshots: CoBunMessage[][] = [];
  const turn = new AgentToolTurn([call], history, () => snapshots.push(structuredClone(history)));
  return {
    context: {
      turn,
      guard: { record: () => null },
      interaction: { showText: vi.fn() },
      session: { recordToolExecution: vi.fn(), logEvent: vi.fn() },
    },
    snapshots,
  };
}

it("retains the exact answer when the diagnostic audit fails after execution", () => {
  const { context, snapshots } = fixture();
  context.session.recordToolExecution.mockImplementation(() => {
    throw Error("audit unavailable");
  });
  expect(() =>
    recordAgentToolResult(context, call, { ok: true, data: "read once" }, "now", "read", "allow")
  ).toThrow("audit unavailable");
  context.turn.close();
  expect(snapshots).toHaveLength(1);
  expect(snapshots[0]![0]!.content[0]).toMatchObject({
    toolResult: { content: "read once", isError: false },
  });
  expect(context.interaction.showText).not.toHaveBeenCalled();
});

it("publishes a cancellation before execution with its durable not-started disposition", () => {
  const { context, snapshots } = fixture();
  const listener = vi.fn(() => {
    expect(snapshots).toHaveLength(1);
  });
  eventBus.on("tool_result", listener);
  try {
    const result = contractFailure("cancelled", "Cancelled before starting", false, {
      executionStarted: false,
      executionSettled: true,
    });
    recordAgentToolResult(context, call, result, "now", "read", "allow");
    expect(snapshots[0]![0]!.content[0]).toMatchObject({
      toolResult: { toolCallId: call.id, isError: true, recovery: "not_started" },
    });
    expect(listener).toHaveBeenCalledOnce();
    expect(context.session.recordToolExecution).toHaveBeenCalledOnce();
  } finally {
    eventBus.off("tool_result", listener);
  }
});
