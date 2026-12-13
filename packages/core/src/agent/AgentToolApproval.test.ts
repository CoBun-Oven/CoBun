import { describe, expect, it, mockTools as vi } from "../../../../scripts/testing/support.mjs";
import { z } from "zod";
import { requestAgentToolApproval } from "./AgentToolApproval.js";

describe("tool approval", () => {
  it("stops a field editor when its run ends while the host still has the field open", async () => {
    const controller = new AbortController();
    const choices = ["edit", "form"];
    let opened!: () => void;
    const ready = new Promise<void>(resolve => {
      opened = resolve;
    });
    let finish!: (value: string) => void;
    const askText = vi.fn(() => {
      opened();
      return new Promise<string>(resolve => {
        finish = resolve;
      });
    });
    const showText = vi.fn();
    const call = { id: "one", name: "fixture", arguments: '{"path":"draft"}' };
    const result = requestAgentToolApproval({
      call,
      tool: {
        name: "fixture",
        description: "Test",
        risk: "write",
        inputSchema: z.object({ path: z.string(), note: z.string().optional() }),
        execute: async () => ({ ok: true }),
      },
      reason: "Review",
      preview: "",
      reusable: false,
      signal: controller.signal,
      interaction: {
        showText,
        showDiff() {},
        askApproval: async () => false,
        prompt: {
          askSelect: async () => choices.shift() ?? null,
          askText,
          askMultiSelect: async () => null,
        },
      },
    });
    await ready;
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    finish("late answer");
    expect(askText).toHaveBeenCalledOnce();
    expect(showText).not.toHaveBeenCalled();
    expect(call.arguments).toBe('{"path":"draft"}');
  });
});
