import { AgentToolCatalog } from "./AgentToolCatalog.js";
import assert from "node:assert/strict";
import { describe, expect, it, mockTools as vi } from "../../../../scripts/testing/support.mjs";
import { z } from "zod";
import { DEFAULT_CONFIG } from "@cobun-oven/config";
import { PermissionEngine } from "@cobun-oven/permissions";
import { ToolRegistry } from "@cobun-oven/tools";
import type { SessionManager } from "@cobun-oven/session";
import type { UserInteraction } from "./AgentInteraction.js";
import { StepRunner } from "./StepRunner.js";
import {
  executeParallelToolBatch,
  summarizeToolArguments,
  type ParallelToolBatchOptions,
} from "./ParallelToolBatchExecutor.js";

describe("ParallelToolBatchExecutor eligibility", () => {
  it("shows the full redacted command for approval even beyond the progress preview", () => {
    const command = "echo " + "a".repeat(100) + " && echo tail";
    const call = { id: "cmd", name: "bash", arguments: JSON.stringify({ command }) };
    expect(summarizeToolArguments(call).length).toBeLessThanOrEqual(80);
    expect(summarizeToolArguments(call, undefined, { approval: true })).toBe(command);
  });

  it("keeps concise path and search previews for the shared serial UI", () => {
    expect(
      summarizeToolArguments({
        id: "grep",
        name: "grep",
        arguments: JSON.stringify({ query: "contract", path: "packages" }),
      }),
    ).toBe('"contract" in packages');
    expect(
      summarizeToolArguments({
        id: "read",
        name: "read_file",
        arguments: JSON.stringify({ path: "src/index.ts" }),
      }),
    ).toBe("src/index.ts");
    expect(
      summarizeToolArguments({
        id: "grep-native",
        name: "grep",
        arguments: JSON.stringify({ pattern: "needle", path: "src" }),
      }),
    ).toBe('"needle" in src');
  });

  it("redacts credentials before truncating shared command previews", () => {
    const secret = `sk-${"fixture".repeat(20)}`;
    const summary = summarizeToolArguments({
      id: "secret-command",
      name: "bash",
      arguments: JSON.stringify({ command: `echo ${secret}` }),
    });

    expect(summary).toContain("***REDACTED***");
    expect(summary).not.toContain("sk-fixture");
    expect(summary.length).toBeLessThanOrEqual(80);
  });

  it("keeps command previews on one line without terminal control characters", () => {
    const summary = summarizeToolArguments({
      id: "control-command",
      name: "bash",
      arguments: JSON.stringify({ command: "echo a\r\nb\u001b[2J\u009b1G" }),
    });

    expect(summary).toBe("echo a  b [2J 1G");
  });

  it("executes exactly the normalized input seen by the read policy", async () => {
    const registry = new ToolRegistry();
    let sequence = 0;
    const allowed: number[] = [], actual: number[] = [];
    registry.register({
      ...parallelReadTool("read_file", async () => ({ ok: true, data: "ok" })),
      inputSchema: z.object({}).transform(() => ({ index: ++sequence })),
      execute: async (input) => {
        actual.push((input as { index: number }).index);
        return { ok: true, data: "ok" };
      },
    });
    const fixture = options(registry, ["read_file", "read_file"]);
    fixture.permissionEngine = {
      evaluate(_name, input) {
        allowed.push((input as { index: number }).index);
        return { action: "allow", risk: "read", reason: "ok" };
      },
    };
    fixture.stepRunner = new StepRunner(process.cwd(), "fixture", undefined, undefined, registry);
    fixture.interaction.showText = vi.fn();
    fixture.sessionManager.logEvent = vi.fn();
    await executeParallelToolBatch(fixture);
    // Both preflight and dispatch see the same transformation, exactly once per call.
    expect(allowed).toEqual([1, 2, 1, 2]);
    expect(actual).toEqual([1, 2]);
    expect(sequence).toBe(2);
  });

  it("drains started reads after a result fails and never dispatches the next group", async () => {
    const registry = new ToolRegistry();
    registry.register(parallelReadTool("read_file", async () => ({ ok: true, data: "ok" })));
    const fixture = options(registry, Array(5).fill("read_file"));
    fixture.interaction.showText = vi.fn();
    let release!: () => void;
    const slowRead = new Promise<void>(resolve => {
      release = resolve;
    });
    const started: string[] = [];
    const recorded: string[] = [];
    fixture.stepRunner.run = async call => {
      started.push(call.id);
      if (call.id === "call-1") await slowRead;
      return { ok: true, data: call.id };
    };
    fixture.onResult = call => {
      if (call.id === "call-0") throw Error("fixture result failure");
      recorded.push(call.id);
    };
    let finished = false;
    const batch = assert.rejects(executeParallelToolBatch(fixture), /fixture result failure/).then(
      () => {
        finished = true;
      },
    );
    try {
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(started, ["call-0", "call-1", "call-2", "call-3"]);
      assert.equal(finished, false);
    } finally {
      release();
      await batch;
    }
    assert.deepEqual(recorded, ["call-2", "call-3", "call-1"]);
    assert.equal(started.length, 4);
  });

  it("fills a free slot while an earlier read is pending, and stops admitting work on cancellation", async () => {
    const registry = new ToolRegistry();
    registry.register(parallelReadTool("read_file", async () => ({ ok: true, data: "ok" })));
    const fixture = options(registry, Array(8).fill("read_file"));
    const controller = new AbortController();
    fixture.abortSignal = controller.signal;
    fixture.interaction.showText = vi.fn();
    fixture.sessionManager.logEvent = vi.fn();
    const started: string[] = [];
    const releases: Array<() => void> = [];
    fixture.stepRunner.run = async call => {
      started.push(call.id);
      await new Promise<void>(resolve => {
        releases.push(resolve);
      });
      return { ok: true, data: call.id };
    };
    const batch = executeParallelToolBatch(fixture);
    try {
      await new Promise(resolve => setImmediate(resolve));
      expect(started).toEqual(["call-0", "call-1", "call-2", "call-3"]);
      releases[1]!();
      await new Promise(resolve => setImmediate(resolve));
      expect(started).toEqual(["call-0", "call-1", "call-2", "call-3", "call-4"]);
    } finally {
      controller.abort();
      for (const finish of releases) finish();
      await batch;
    }
    expect(fixture.sessionManager.logEvent).toHaveBeenCalledWith(
      "parallel_tool_batch_interrupted",
      expect.objectContaining({
        count: 5,
        requestedCount: 8,
        toolCallIds: started,
      }),
    );
  });

  it("reuses the normalized first proposal when a mixed batch falls back to serial execution", async () => {
    const registry = new ToolRegistry();
    const execute = vi.fn(async () => ({ ok: true, data: "ok" }));
    let count = 0;
    registry.register({
      ...parallelReadTool("read_file", execute),
      inputSchema: z.object({}).transform(() => ({ count: ++count })),
    });
    registry.register({
      ...parallelReadTool("write_file", execute),
      risk: "write",
      execution: undefined,
    });
    const fixture = options(registry, ["read_file", "write_file"]);
    fixture.catalog = new AgentToolCatalog(registry, DEFAULT_CONFIG, { finalResponseOnly: false });
    fixture.permissionEngine = {
      evaluate: () => ({ action: "allow", risk: "read", reason: "ok" }),
    };
    expect(await executeParallelToolBatch(fixture)).toBeUndefined();
    expect(count).toBe(1);
    const prepared = fixture.catalog.prepare(fixture.toolCalls[0]);
    if (!prepared.success) throw Error(prepared.reason);
    expect(prepared.invocation.input).toEqual({ count: 1 });
    expect(count).toBe(1);
    expect(execute).not.toHaveBeenCalled();
  });

  it("falls back before execution when any tool lacks the explicit v2 contract", async () => {
    const registry = new ToolRegistry();
    const execute = vi.fn(async () => ({ ok: true, data: "ok" }));
    registry.register(parallelReadTool("contracted", execute));
    registry.register({
      ...parallelReadTool("legacy", execute),
      execution: undefined,
    });

    const result = await executeParallelToolBatch(
      options(registry, ["contracted", "legacy"]),
    );

    expect(result).toBeUndefined();
    expect(execute).not.toHaveBeenCalled();
  });

  it("falls back before execution when a lifecycle hook applies", async () => {
    const registry = new ToolRegistry();
    const execute = vi.fn(async () => ({ ok: true, data: "ok" }));
    registry.register(parallelReadTool("first", execute));
    registry.register(parallelReadTool("second", execute));
    const fixture = options(registry, ["first", "second"]);
    fixture.hooks = {
      lifecycle: {
        preToolUse: [
          {
            command: "policy-check",
            matcher: "first",
            timeoutMs: 1_000,
            onFailure: "block",
          },
        ],
      },
    };

    const result = await executeParallelToolBatch(fixture);

    expect(result).toBeUndefined();
    expect(execute).not.toHaveBeenCalled();
  });
});

function parallelReadTool(
  name: string,
  execute: () => Promise<{ ok: boolean; data: string }>,
) {
  return {
    name,
    description: `${name} fixture`,
    risk: "read" as const,
    inputSchema: z.object({}),
    execution: {
      version: 2 as const,
      readOnly: true,
      idempotent: true,
      concurrency: "parallel" as const,
      cancellation: "cooperative" as const,
      outputSchema: z.string(),
    },
    execute,
  };
}

function options(
  registry: ToolRegistry,
  names: string[],
): ParallelToolBatchOptions {
  const config = {
    ...DEFAULT_CONFIG,
    permissions: {
      ...DEFAULT_CONFIG.permissions,
      mode: "auto" as const,
      allowRead: true,
      protectSecrets: false,
    },
  };
  return {
    onDispatch: vi.fn(),
    toolCalls: names.map((name, index) => ({
      id: `call-${index}`,
      name,
      arguments: "{}",
    })),
    protocolErrors: new Map(),
    finalResponseLocked: false,
    registry,
    permissionEngine: new PermissionEngine(config, process.cwd()),
    hooks: {},
    sessionId: "parallel-fixture",
    attempt: 1,
    stepRunner: {} as StepRunner,
    interaction: {} as UserInteraction,
    sessionManager: {} as SessionManager,
    onResult: vi.fn(),
    sessionCostLabel: "$0.0000",
  };
}

it("refuses a read batch revoked after preflight without repeating input parsing", async () => {
  const registry = new ToolRegistry();
  const execute = vi.fn(async () => ({ ok: true, data: "ok" }));
  registry.register(parallelReadTool("read_file", execute));
  const fixture = options(registry, ["read_file", "read_file"]);
  const config = structuredClone(DEFAULT_CONFIG);
  config.permissions.mode = "normal";
  fixture.permissionEngine = new PermissionEngine(config);
  fixture.onDispatch = () => {
    config.permissions.allowRead = false;
  };
  fixture.stepRunner = new StepRunner(process.cwd(), "fixture", config, undefined, registry);
  fixture.interaction.showText = vi.fn();
  fixture.sessionManager.logEvent = vi.fn();
  const started: unknown[] = [];
  fixture.onResult = (_call, result) => started.push(result.failure?.details?.executionStarted);
  await executeParallelToolBatch(fixture);
  expect(started).toEqual([false, false]);
  expect(execute).not.toHaveBeenCalled();
});
