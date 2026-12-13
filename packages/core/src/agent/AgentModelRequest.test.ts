import { describe, expect, it, mockTools as vi } from "../../../../scripts/testing/support.mjs";
import { ProviderError, type ModelChatInput, type ModelEvent } from "@cobun-oven/model-providers";
import { SessionUsageLedger } from "./SessionUsageLedger.js";
import { runAgentModelRequest } from "./AgentModelRequest.js";

const input: ModelChatInput = {
  model: "fixture",
  messages: [],
  maxTokens: 1000,
};
const usage = { inputTokens: 100, outputTokens: 20, totalTokens: 120 };
const pricing = { inputCostPer1M: 1, outputCostPer1M: 10 };
const consume = async (stream: AsyncIterable<ModelEvent>) => {
  for await (const event of stream) {
    void event;
  }
};
function policy(budgetLimit = 1) {
  return {
    ledger: new SessionUsageLedger(),
    pricing,
    budgetLimit,
    publishCost: vi.fn(),
  };
}

describe("model request admission", () => {
  it("caps output before dispatch, reserves durably, and settles cumulative usage once", async () => {
    const state = policy(0.003);
    const snapshots: ReturnType<SessionUsageLedger["snapshot"]>[] = [];
    state.publishCost.mockImplementation(() => {
      snapshots.push(state.ledger.snapshot());
    });
    const chat = vi.fn(async function*(
      request: ModelChatInput,
    ): AsyncIterable<ModelEvent> {
      expect(request.maxTokens).toBeLessThan(1000);
      expect(request.retryBudget).toBe(0);
      expect(state.ledger.pendingCostUsd).toBeGreaterThan(0);
      yield { type: "usage", usage: { ...usage, outputTokens: 10 } };
      yield { type: "usage", usage };
      yield { type: "done" };
    });
    await consume(runAgentModelRequest({ chat }, input, state));
    expect(state.ledger.snapshot()).toMatchObject({
      totalInputTokens: 100,
      totalOutputTokens: 20,
      pendingCostEstimate: 0,
      costEstimateKnown: true,
    });
    expect(state.ledger.costUsd).toBeCloseTo(0.0003);
    expect(snapshots[0].pendingCostEstimate).toBeGreaterThan(0);
    expect(snapshots.at(-1)?.pendingCostEstimate).toBe(0);
  });

  it("prevents concurrent requests from reusing an outstanding reservation", async () => {
    const state = policy(0.003);
    let finish!: () => void;
    const wait = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const chat = vi.fn(async function*(): AsyncIterable<ModelEvent> {
      await wait;
      yield { type: "usage", usage };
      yield { type: "done" };
    });
    const first = consume(runAgentModelRequest({ chat }, input, state));
    await expect(
      consume(runAgentModelRequest({ chat }, input, state)),
    ).rejects.toMatchObject({ code: "budget_exceeded" });
    finish();
    await first;
    expect(chat).toHaveBeenCalledTimes(1);
  });

  it("retains ambiguous charges after interruption and session restoration", async () => {
    const state = policy();
    const chat = async function*(): AsyncIterable<ModelEvent> {
      yield { type: "text_delta", text: "partial" };
      throw new ProviderError("TRANSPORT", "lost connection");
    };
    await expect(
      consume(runAgentModelRequest({ chat }, input, state)),
    ).rejects.toThrow("lost connection");
    const restored = new SessionUsageLedger();
    restored.restore(JSON.parse(JSON.stringify(state.ledger.snapshot())));
    expect(restored.pendingCostUsd).toBeGreaterThan(0);
    expect(restored.costKnown).toBe(false);
    expect(restored.remainingBudget(1)).toBeLessThan(1);
  });

  it("releases definitely rejected requests and never dispatches an already cancelled request", async () => {
    const state = policy();
    const chat = vi.fn(async function*(): AsyncIterable<ModelEvent> {
      yield { type: "error", error: new ProviderError("RATE_LIMIT", "busy") };
    });
    await expect(
      consume(runAgentModelRequest({ chat }, input, state)),
    ).rejects.toThrow("busy");
    expect(state.ledger.pendingCostUsd).toBe(0);
    expect(state.ledger.costKnown).toBe(true);
    const controller = new AbortController();
    controller.abort();
    await expect(
      consume(
        runAgentModelRequest(
          { chat },
          { ...input, abortSignal: controller.signal },
          state,
        ),
      ),
    ).rejects.toThrow();
    expect(chat).toHaveBeenCalledTimes(1);
  });

  it("retains the outstanding hold when the consumer stops at a cumulative receipt", async () => {
    const state = policy();
    const chat = async function*(): AsyncIterable<ModelEvent> {
      yield { type: "usage", usage };
      yield { type: "done" };
    };
    for await (const event of runAgentModelRequest({ chat }, input, state)) {
      expect(event.type).toBe("usage");
      break;
    }
    expect(state.ledger.outputTokens).toBe(20);
    expect(state.ledger.pendingCostUsd).toBeGreaterThan(0);
    expect(state.ledger.costKnown).toBe(false);
  });

  it("persists incomplete pricing before dispatching an unpriced request", async () => {
    const state = { ...policy(), pricing: undefined };
    let persisted: boolean | undefined;
    state.publishCost.mockImplementation(() => {
      persisted = state.ledger.costKnown;
    });
    await consume(runAgentModelRequest(
      {
        async *chat() {
          expect(persisted).toBe(false);
          yield { type: "usage", usage };
          yield { type: "done" };
        },
      },
      input,
      state,
    ));
    expect(state.ledger.snapshot()).toMatchObject({
      costEstimateKnown: false,
      totalInputTokens: usage.inputTokens,
    });
  });

  it("blocks auxiliary requests even without known prices once the budget is exhausted", async () => {
    const state = { ...policy(), pricing: undefined };
    state.ledger.recordCharge(1, true);
    const chat = vi.fn(async function*(): AsyncIterable<ModelEvent> {
      yield { type: "done" };
    });
    await expect(
      consume(runAgentModelRequest({ chat }, input, state)),
    ).rejects.toMatchObject({ code: "budget_exceeded" });
    expect(chat).not.toHaveBeenCalled();
  });
});

it("persists a final receipt before returning it and holds only the unpaid remainder of a partial receipt", async () => {
  for (const incomplete of [true, false]) {
    const state = policy();
    let hold = 0;
    const chat = async function*(): AsyncIterable<ModelEvent> {
      hold = state.ledger.pendingCostUsd;
      yield {
        type: "usage",
        usage: { ...usage, ...(incomplete ? { incomplete: true as const } : {}) },
        final: true,
      };
      throw Error("lost terminal marker");
    };
    const stream = runAgentModelRequest({ chat }, input, state)[Symbol.asyncIterator]();
    await stream.next();
    expect(state.ledger.costUsd).toBeCloseTo(0.0003, 8);
    expect(state.ledger.pendingCostUsd).toBeCloseTo(incomplete ? hold - 0.0003 : 0, 8);
    expect(state.ledger.costKnown).toBe(!incomplete);
    await expect(stream.next()).rejects.toThrow("lost terminal marker");
    expect(state.ledger.outputTokens).toBe(20);
  }
});

it("keeps cumulative usage provisional when an adapter silently closes after a tool proposal", async () => {
  for (const final of [false, true]) {
    const state = policy();
    const chat = async function*(): AsyncIterable<ModelEvent> {
      yield { type: "tool_call", toolCall: { id: "once", name: "record", arguments: "{}" } };
      yield { type: "usage", usage, ...(final ? { final: true as const } : {}) };
    };
    await expect(consume(runAgentModelRequest({ chat }, input, state))).rejects.toMatchObject({
      code: "STREAM_CLOSED",
      delivery: "uncertain",
    });
    expect(state.ledger.outputTokens).toBe(20);
    expect(state.ledger.costKnown).toBe(final);
    expect(state.ledger.pendingCostUsd > 0).toBe(!final);
  }
});

it("does not release a request as rejected when the provider already sent its completion marker", async () => {
  const state = policy();
  const chat = async function*(): AsyncIterable<ModelEvent> {
    yield { type: "done" };
    throw new ProviderError("RATE_LIMIT", "late transport failure", {
      delivery: "not_sent",
      retryable: true,
    });
  };
  await expect(consume(runAgentModelRequest({ chat }, input, state))).rejects.toMatchObject({
    code: "RATE_LIMIT",
    delivery: "uncertain",
  });
  expect(state.ledger.costKnown).toBe(false);
  expect(state.ledger.pendingCostUsd).toBeGreaterThan(0);
});

it("restores cost certainty after a definitely rejected unpriced request", async () => {
  const state = { ...policy(), pricing: undefined };
  let inFlight: ReturnType<SessionUsageLedger["snapshot"]> | undefined;
  await expect(consume(runAgentModelRequest(
    {
      async *chat() {
        inFlight = state.ledger.snapshot();
        expect(inFlight.costEstimateKnown).toBe(false);
        yield { type: "error", error: new ProviderError("AUTH", "rejected") };
      },
    },
    input,
    state,
  ))).rejects.toMatchObject({ code: "AUTH" });
  expect(state.ledger.costKnown).toBe(true);
  expect(state.ledger.pendingCostUsd).toBe(0);
  const reopened = new SessionUsageLedger();
  reopened.restore(inFlight);
  expect(reopened.costKnown).toBe(false);
});

it("retains another unpriced dispatch's uncertainty when the first is rejected", async () => {
  const state = { ...policy(), pricing: undefined };
  let openFirst!: () => void, openSecond!: () => void;
  const firstGate = new Promise<void>(resolve => {
    openFirst = resolve;
  });
  const secondGate = new Promise<void>(resolve => {
    openSecond = resolve;
  });
  const reject = (gate: Promise<void>) =>
    consume(runAgentModelRequest(
      {
        async *chat() {
          await gate;
          yield { type: "error", error: new ProviderError("RATE_LIMIT", "rejected") };
        },
      },
      input,
      state,
    ));
  const first = expect(reject(firstGate)).rejects.toMatchObject({ code: "RATE_LIMIT" });
  const second = expect(reject(secondGate)).rejects.toMatchObject({ code: "RATE_LIMIT" });
  openFirst();
  await first;
  expect(state.ledger.costKnown).toBe(false);
  openSecond();
  await second;
  expect(state.ledger.costKnown).toBe(true);
});

it("reserves the highest configured input rate before a request that may write to the cache", async () => {
  const chat = vi.fn(async function*(): AsyncIterable<ModelEvent> {
    yield { type: "done" };
  });
  // The input estimate has a minimum of 64 tokens before considering the output budget.
  const state = {
    ...policy(0.0002),
    pricing: {
      inputCostPer1M: 1,
      cacheReadCostPer1M: 0.2,
      cacheWriteCostPer1M: 4,
      outputCostPer1M: 0,
    },
  };
  await expect(consume(runAgentModelRequest({ chat }, input, state)))
    .rejects.toMatchObject({ code: "budget_exceeded" });
  expect(chat).not.toHaveBeenCalled();
  expect(state.ledger.costKnown).toBe(true);
});

it("keeps the hold when cancellation detaches a provider that could still charge", async () => {
  const state = policy();
  const controller = new AbortController();
  let release!: () => void;
  const wait = new Promise<void>(resolve => {
    release = resolve;
  });
  const chat = async function*(): AsyncIterable<ModelEvent> {
    await wait;
    yield { type: "usage", usage, final: true };
    yield { type: "done" };
  };
  const reading = consume(
    runAgentModelRequest({ chat }, { ...input, abortSignal: controller.signal }, state),
  );
  controller.abort(Error("stop"));
  await expect(reading).rejects.toThrow("stop");
  const snapshot = state.ledger.snapshot();
  expect(snapshot.costEstimateKnown).toBe(false);
  expect(snapshot.pendingCostEstimate).toBeGreaterThan(0);
  release();
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(state.ledger.snapshot()).toEqual(snapshot);
}, 2000);

it("retains a conservative balance for malformed or inconsistent final receipts", async () => {
  for (const receipt of [
    { ...usage, outputTokens: NaN },
    { ...usage, totalTokens: 180 },
    { ...usage, cacheReadTokens: 300 },
  ]) {
    const state = policy();
    const chat = async function*(): AsyncIterable<ModelEvent> {
      yield { type: "usage", usage: receipt, final: true };
      yield { type: "done" };
    };
    await consume(runAgentModelRequest({ chat }, input, state));
    expect(state.ledger.costKnown).toBe(false);
    expect(state.ledger.pendingCostUsd).toBeGreaterThan(0);
    expect(Number.isFinite(state.ledger.costUsd)).toBe(true);
    expect(state.ledger.inputTokens).toBe(usage.inputTokens);
  }
});
