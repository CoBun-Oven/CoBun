import { describe, expect, it, mockTools as vi } from "../../../../scripts/testing/support.mjs";
import { DEFAULT_CONFIG } from "@cobun-oven/config";
import { contractFailure, ToolRegistry, type ToolResult } from "@cobun-oven/tools";
import { z } from "zod";
import { StepRunner } from "./StepRunner.js";
import { runAgentToolRequest, runBudgetedToolRequest } from "./AgentToolRequest.js";
import { SessionUsageLedger } from "./SessionUsageLedger.js";

const call = {
  id: "search",
  name: "web_search",
  arguments: '{"query":"test"}',
};
const receipt: ToolResult = {
  ok: true,
  metadata: {
    externalUsage: {
      provider: "deepseek",
      operation: "search",
      successfulRequests: 1,
      estimatedCostUsd: 0.00075,
      pricingAsOf: "2026-11-16",
    },
  },
};
function policy() {
  const config = structuredClone(DEFAULT_CONFIG);
  config.tools.webSearch.taskProvider = "deepseek";
  config.budgetLimit = 0.001;
  return {
    config,
    ledger: new SessionUsageLedger(),
    publishCost: vi.fn(),
    recordUsage: vi.fn(),
  };
}
describe("paid tool admission", () => {
  it("reserves before execution and settles the receipt exactly once", async () => {
    const p = policy();
    const runner = {
      run: vi.fn(async () => {
        expect(p.ledger.pendingCostUsd).toBe(0.00075);
        expect(p.publishCost).toHaveBeenCalledWith(0);
        return receipt;
      }),
    };
    await runAgentToolRequest(runner, call, p);
    expect(p.ledger.costUsd).toBe(0.00075);
    expect(p.ledger.pendingCostUsd).toBe(0);
    await expect(runAgentToolRequest(runner, call, p)).rejects.toMatchObject({
      code: "budget_exceeded",
    });
    expect(runner.run).toHaveBeenCalledOnce();
  });
  it("prevents concurrent paid tools from reusing the same money", async () => {
    const p = policy();
    let finish!: (result: ToolResult) => void;
    const runner = {
      run: vi.fn(
        () =>
          new Promise<ToolResult>((resolve) => {
            finish = resolve;
          }),
      ),
    };
    const running = runAgentToolRequest(runner, call, p);
    await expect(
      runAgentToolRequest(runner, { ...call, id: "second" }, p),
    ).rejects.toMatchObject({ code: "budget_exceeded" });
    finish(receipt);
    await running;
    expect(p.ledger.costUsd).toBe(0.00075);
  });
  it("retains ambiguous holds and releases pre-dispatch failures", async () => {
    const ambiguous = policy();
    await runAgentToolRequest(
      {
        run: async () => ({
          ok: false,
          metadata: { externalUsageUnknown: true },
        }),
      },
      call,
      ambiguous,
    );
    expect(ambiguous.ledger.pendingCostUsd).toBe(0.00075);
    expect(ambiguous.ledger.costKnown).toBe(false);
    const invalid = policy();
    await runAgentToolRequest(
      {
        run: async () => contractFailure("invalid_input", "Invalid input", false, {
          executionStarted: false,
          executionSettled: true,
        }),
      },
      call,
      invalid,
    );
    expect(invalid.ledger.pendingCostUsd).toBe(0);
    expect(invalid.ledger.costKnown).toBe(true);
  });
  it("reserves for the search provider selected by Chat independently of Task", async () => {
    const p = policy();
    p.config.tools.webSearch.provider = "deepseek";
    p.config.tools.webSearch.taskProvider = "duckduckgo";
    p.config.budgetLimit = 0.0005;
    const execute = vi.fn(async () => receipt);
    await expect(runBudgetedToolRequest("web_search", "chat", execute, p))
      .rejects.toMatchObject({ code: "budget_exceeded" });
    expect(execute).not.toHaveBeenCalled();
    p.config.budgetLimit = 1;
    await runBudgetedToolRequest("web_search", "chat", async () => {
      expect(p.ledger.pendingCostUsd).toBe(0.00075);
      return receipt;
    }, p);
    expect(p.ledger.costUsd).toBe(0.00075);
    expect(p.ledger.pendingCostUsd).toBe(0);
  });
  it("refunds when the workspace gate fails before running a paid tool", async () => {
    const p = policy();
    const registry = new ToolRegistry();
    const execute = vi.fn(async () => receipt);
    registry.register({
      name: "web_search",
      description: "A paid fixture",
      risk: "network",
      inputSchema: z.object({ query: z.string() }),
      execute,
    });
    const runner = new StepRunner(process.cwd(), "fixture", p.config, {
      workspaceFence: {
        async wait() {
          throw Error("Workspace admission failed.");
        },
        assertReady() {},
        reserve() {
          throw Error("Unexpected workspace reservation.");
        },
      },
    }, registry);
    expect(await runAgentToolRequest(runner, call, p)).toMatchObject({
      ok: false,
      failure: { details: { executionStarted: false } },
    });
    expect(execute).not.toHaveBeenCalled();
    expect(p.ledger.pendingCostUsd).toBe(0);
    expect(p.ledger.costKnown).toBe(true);
  });

  it("keeps the reserved amount when a paid success has missing or malformed billing evidence", async () => {
    for (const metadata of [
      undefined,
      { externalUsageUnknown: false, externalUsage: { estimatedCostUsd: "not a receipt" } },
    ]) {
      const p = policy();
      const result = await runBudgetedToolRequest(
        "web_search",
        "task",
        async () => ({ ok: true, data: "Unverified result", metadata }),
        p,
      );
      expect(result.ok).toBe(true);
      expect(p.ledger.pendingCostUsd).toBe(0.00075);
      expect(p.ledger.costKnown).toBe(false);
      expect(p.recordUsage).toHaveBeenCalledWith({ known: false });
    }
  });

  it.each([true, false])(
    "settles late billing before releasing a cancelled execution (billable: %s)",
    async (billable) => {
      const p = policy();
      const registry = new ToolRegistry();
      const controller = new AbortController();
      let declareStarted!: () => void, finish!: () => void;
      const started = new Promise<void>(resolve => {
        declareStarted = resolve;
      });
      const wait = new Promise<void>(resolve => {
        finish = resolve;
      });
      registry.register({
        name: "web_search",
        description: "Deliver a paid fixture after the caller stops waiting",
        risk: "network",
        inputSchema: z.object({ query: z.string() }),
        execute: async (_input, ctx) => {
          ctx.reportUsage?.({ externalUsageUnknown: true });
          declareStarted();
          await wait;
          const result = billable ? receipt : {
            ok: false as const,
            error: "The vendor rejected the request.",
            metadata: { externalUsageUnknown: false },
          };
          return result;
        },
      });
      const runner = new StepRunner(process.cwd(), "fixture", p.config, undefined, registry);
      const pending = runAgentToolRequest(runner, call, { ...p, abortSignal: controller.signal });
      await started;
      controller.abort();
      expect(await pending).toMatchObject({ ok: false, failure: { code: "cancelled" } });
      expect(p.ledger.pendingCostUsd).toBe(0.00075);
      expect(p.ledger.costKnown).toBe(false);
      expect(runner.hasPendingExecutions()).toBe(true);
      finish();
      await runner.whenIdle();
      expect(p.ledger.pendingCostUsd).toBe(0);
      expect(p.ledger.costUsd).toBe(billable ? 0.00075 : 0);
      expect(p.ledger.costKnown).toBe(true);
      expect(p.recordUsage).toHaveBeenCalledTimes(billable ? 1 : 0);
      if (billable)
        expect(p.recordUsage).toHaveBeenCalledWith(expect.objectContaining({
          known: true,
          estimatedCostUsd: 0.00075,
        }));
    },
  );

  it("does not reserve or dispatch already cancelled work", async () => {
    const p = policy();
    const runner = { run: vi.fn() };
    await expect(
      runAgentToolRequest(runner, call, {
        ...p,
        abortSignal: AbortSignal.abort(),
      }),
    ).rejects.toThrow();
    expect(runner.run).not.toHaveBeenCalled();
    expect(p.ledger.pendingCostUsd).toBe(0);
  });
});
