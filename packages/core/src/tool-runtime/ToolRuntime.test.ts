import { expect, it } from "../../../../scripts/testing/support.mjs";
import { type CoBunTool } from "@cobun-oven/tools";
import { z } from "zod";
import { ToolRuntime } from "./ToolRuntime.js";

const context = { cwd: process.cwd(), sessionId: "fixture" };
const tool: CoBunTool = {
  name: "fixture",
  description: "fixture",
  risk: "write",
  inputSchema: z.object({}),
  execution: {
    version: 2,
    readOnly: false,
    idempotent: false,
    concurrency: "exclusive",
    cancellation: "boundary",
    outputSchema: z.string(),
  },
  async execute() {
    return { ok: true, data: 1 };
  },
};

it("validates the output and keeps the slot until an asynchronous receipt is durable", async () => {
  const runtime = new ToolRuntime();
  let finish!: () => void, begin!: () => void;
  const started = new Promise<void>(resolve => {
    begin = resolve;
  });
  const wait = new Promise<void>(resolve => {
    finish = resolve;
  });
  const pending = runtime.run(tool, {}, context, {
    async onSettled(result, detached) {
      begin();
      expect(detached).toBe(false);
      expect(result.failure?.code).toBe("invalid_output");
      await wait;
    },
  });
  await started;
  try {
    expect((await runtime.run(tool, {}, context)).failure?.code).toBe("unavailable");
  } finally {
    finish();
  }
  expect((await pending).failure?.code).toBe("invalid_output");
  await runtime.whenIdle();
  expect(runtime.hasPendingExecutions()).toBe(false);
});

it("surfaces receipt failure even if cancellation arrives while saving", async () => {
  const runtime = new ToolRuntime();
  const abort = new AbortController();
  const pending = runtime.run(
    tool,
    {},
    { ...context, abortSignal: abort.signal },
    {
      async onSettled() {
        abort.abort();
        await Promise.resolve();
        throw Error("receipt failed");
      },
    },
  );
  await expect(pending).rejects.toThrow("receipt failed");
  expect(runtime.hasPendingExecutions()).toBe(false);
});

it("releases the slot if persistence throws", async () => {
  const runtime = new ToolRuntime();
  await expect(runtime.run(tool, {}, context, {
    onSettled() {
      throw Error("failed to persist");
    },
  })).rejects.toThrow("failed to persist");
  expect(runtime.hasPendingExecutions()).toBe(false);
});

it("validates against the output contract captured before dispatch", async () => {
  const runtime = new ToolRuntime();
  const mutable: CoBunTool = {
    ...tool,
    execution: { ...tool.execution! },
    async execute() {
      mutable.execution!.outputSchema = z.number();
      return { ok: true, data: 123 };
    },
  };
  const result = await runtime.run(mutable, {}, context);
  expect(result.failure?.code).toBe("invalid_output");
});
it("rejects a swapped executor before the first dispatch microtask", async () => {
  const runtime = new ToolRuntime();
  const mutable = { ...tool };
  const pending = runtime.run(mutable, {}, context);
  mutable.execute = async () => ({ ok: true, data: "swapped" });
  expect((await pending).failure).toMatchObject({
    code: "unavailable",
    details: { executionStarted: false },
  });
  expect(runtime.hasPendingExecutions()).toBe(false);
});
