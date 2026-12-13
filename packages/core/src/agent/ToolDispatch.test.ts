import { expect, it } from "../../../../scripts/testing/support.mjs";
import { ToolRegistry, type CoBunTool } from "@cobun-oven/tools";
import { z } from "zod";
import { StepRunner } from "./StepRunner.js";

const call = { id: "call_1", name: "sample", arguments: '{"value":"approved"}' };
function fixture() {
  const registry = new ToolRegistry();
  const executed: unknown[] = [];
  const tool: CoBunTool = {
    name: call.name,
    risk: "write",
    description: "fixture",
    inputSchema: z.object({ value: z.string() }),
    async execute(input) {
      executed.push(input);
      return { ok: true };
    },
  };
  registry.register(tool);
  return { registry, tool, executed };
}

for (const change of ["replace", "unregister", "arguments", "implementation"] as const) {
  it("rechecks an admitted call after waiting for workspace access: " + change, async () => {
    const { registry, tool, executed } = fixture();
    const request = { ...call };
    const runner = new StepRunner(process.cwd(), "fixture", undefined, {
      workspaceFence: {
        assertReady() {},
        reserve() {
          throw Error("unused");
        },
        async wait() {
          if (change === "replace") registry.register({ ...tool }, { replace: true });
          if (change === "unregister") registry.unregister(tool.name);
          if (change === "arguments") request.arguments = '{"value":"changed"}';
          if (change === "implementation")
            tool.execute = async () => {
              executed.push("replacement");
              return { ok: true };
            };
        },
      },
    }, registry);
    const result = await runner.run(request, undefined, tool);
    expect(executed).toEqual([]);
    expect(result).toMatchObject({
      ok: false,
      failure: { code: "unavailable", details: { executionStarted: false } },
    });
    runner.assertIdle();
  });
}

it("does not start an execution if the last precondition cancels the call", async () => {
  const { registry, tool, executed } = fixture();
  const runner = new StepRunner(process.cwd(), "fixture", undefined, undefined, registry);
  const controller = new AbortController();
  const result = await runner.run(call, controller.signal, tool, () => controller.abort());
  expect(executed).toEqual([]);
  expect(result).toMatchObject({
    failure: { code: "cancelled", details: { executionStarted: false } },
  });
  await runner.whenIdle();
});

it("enforces the parallel cap even when callers submit directly to the runner", async () => {
  const { registry, tool, executed } = fixture();
  let finish!: () => void;
  const wait = new Promise<void>(resolve => {
    finish = resolve;
  });
  tool.risk = "read";
  tool.execution = {
    version: 2,
    readOnly: true,
    idempotent: true,
    concurrency: "parallel",
    cancellation: "cooperative",
  };
  tool.execute = async input => {
    executed.push(input);
    await wait;
    return { ok: true };
  };
  const runner = new StepRunner(process.cwd(), "fixture", undefined, undefined, registry);
  const requests = Array.from({ length: 5 }, (_, i) => runner.run({ ...call, id: "read_" + i }));
  await new Promise<void>(resolve => setImmediate(resolve));
  finish();
  const results = await Promise.all(requests);
  expect(executed).toHaveLength(4);
  expect(results[4]).toMatchObject({
    failure: { code: "unavailable", details: { executionStarted: false } },
  });
  runner.assertIdle();
});
