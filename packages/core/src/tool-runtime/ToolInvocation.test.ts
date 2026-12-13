import { expect, it } from "../../../../scripts/testing/support.mjs";
import { type CoBunTool } from "@cobun-oven/tools";
import { z } from "zod";
import { ToolInvocation } from "./ToolInvocation.js";

const call = { id: "id", name: "fixture", arguments: '{"path":"original"}' };
function fixture(): CoBunTool {
  return {
    name: call.name,
    description: "fixture",
    risk: "read",
    inputSchema: z.object({ path: z.string() }),
    execution: {
      version: 2,
      readOnly: true,
      idempotent: true,
      concurrency: "parallel",
      cancellation: "cooperative",
    },
    async execute() {
      return { ok: true };
    },
  };
}

it("isolates observer input and invalidates in-place changes to the approved contract", () => {
  const tool = fixture();
  const checked = ToolInvocation.prepare(call, tool);
  if (!checked.success) throw Error(checked.reason);
  const { invocation } = checked;
  const preview = invocation.input as { path: string };
  preview.path = "changed";
  expect(invocation.input).toEqual({ path: "original" });
  expect(invocation.matches(call)).toBe(true);
  expect(invocation.matches({ ...call, id: "other" })).toBe(false);
  tool.execution!.timeoutMs = 9000;
  expect(invocation.matches(call)).toBe(false);
});

it("rejects an unshareable or throwing schema transform before dispatch", () => {
  const tool = fixture();
  for (const transform of [() => () => {}, () => {
    throw Error("bad transform");
  }]) {
    tool.inputSchema = z.unknown().transform(transform);
    expect(ToolInvocation.prepare(call, tool)).toMatchObject({ success: false });
  }
});
