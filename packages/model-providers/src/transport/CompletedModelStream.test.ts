import { deepStrictEqual, rejects, equal } from "node:assert";
import { getEventListeners } from "node:events";
import { it } from "node:test";
import type { ModelEvent } from "../types.js";
import { readCompletedModelStream } from "./CompletedModelStream.js";

async function* events(...values: ModelEvent[]) {
  yield* values;
}

async function collect(stream: AsyncIterable<ModelEvent>) {
  const seen: ModelEvent[] = [];
  for await (const event of stream) seen.push(event);
  return seen;
}

const done = { type: "done" } as const;
const text = { type: "text_delta", text: "partial" } as const;
const receipt = {
  type: "usage",
  usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
  final: true,
} as const;

it("emits completion only after trailing accounting and successful iterator cleanup", async () => {
  deepStrictEqual(await collect(readCompletedModelStream(events(text, done, receipt))), [
    text,
    receipt,
    done,
  ]);
  async function* interrupted() {
    yield done;
    yield receipt;
    throw Error("interrupted during close");
  }
  const seen: ModelEvent[] = [];
  await rejects(async () => {
    for await (const event of readCompletedModelStream(interrupted())) seen.push(event);
  }, /interrupted during close/);
  deepStrictEqual(seen, [receipt]);
});

it("classifies missing markers and output following a marker as uncertain delivery", async () => {
  for (const stream of [
    events(),
    events(text),
    events(receipt),
  ]) {
    await rejects(collect(readCompletedModelStream(stream)), {
      code: "STREAM_CLOSED",
      delivery: "uncertain",
    });
  }
  for (const stream of [events(done, text, receipt), events(done, done)]) {
    await rejects(collect(readCompletedModelStream(stream)), {
      code: "MALFORMED_RESPONSE",
      delivery: "uncertain",
    });
  }
});

it("retains the terminal usage receipt for a rejected tool batch", async () => {
  const call = {
    type: "tool_call",
    toolCall: { id: "a", name: "lookup", arguments: "{}" },
  } as const;
  const seen: ModelEvent[] = [];
  await rejects(async () => {
    for await (const event of readCompletedModelStream(events(call, call, receipt, done)))
      seen.push(event);
  }, /duplicate tool call/);
  deepStrictEqual(seen, [call, receipt]);
});

it(
  "cancels a stalled pull and ignores late output even if cleanup also stalls",
  { timeout: 2000 },
  async () => {
    const controller = new AbortController();
    let release!: (value: IteratorResult<ModelEvent>) => void;
    let returns = 0;
    const source: AsyncIterable<ModelEvent> = {
      [Symbol.asyncIterator]() {
        return {
          next: () =>
            new Promise(resolve => {
              release = resolve;
            }),
          return: () => {
            returns++;
            return new Promise(() => {});
          },
        };
      },
    };
    const reading = collect(readCompletedModelStream(source, controller.signal));
    controller.abort(Error("user stopped stream"));
    await rejects(reading, /user stopped stream/);
    release({ value: text, done: false });
    equal(returns, 1);
    equal(getEventListeners(controller.signal, "abort").length, 0);
  },
);

it("releases cancellation listeners on long streams and preserves the last receipt", async () => {
  const { signal } = new AbortController();
  const stream = events(...Array<ModelEvent>(10000).fill(text), done, receipt);
  let count = 0;
  for await (const event of readCompletedModelStream(stream, signal)) {
    if (++count % 500 === 0) equal(getEventListeners(signal, "abort").length, 0);
    if (count === 10001) deepStrictEqual(event, receipt);
  }
  equal(count, 10002);
  equal(getEventListeners(signal, "abort").length, 0);
});

it("rejects conflicting indexed blocks before completion without losing usage", async () => {
  const fragment = { ...text, blockIndex: 0 };
  const tool = (id: string) => ({
    type: "tool_call" as const,
    toolCall: { id, name: "lookup", arguments: "{}" },
    blockIndex: 0,
  });
  const hidden = { type: "redacted_thinking", data: "opaque", blockIndex: 0 } as const;
  for (const batch of [
    [tool("one"), tool("two")],
    [fragment, tool("three")],
    [hidden, hidden],
    [{ ...fragment, blockIndex: -1 }],
    [{ ...fragment, blockIndex: 0.5 }],
  ]) {
    const seen: ModelEvent[] = [];
    await rejects(async () => {
      for await (const event of readCompletedModelStream(events(...batch, done, receipt)))
        seen.push(event);
    }, { code: "MALFORMED_RESPONSE", delivery: "uncertain" });
    deepStrictEqual(seen.at(-1), receipt);
    equal(seen.includes(done), false);
  }
  deepStrictEqual(await collect(readCompletedModelStream(events(fragment, fragment, done))), [
    fragment,
    fragment,
    done,
  ]);
});
