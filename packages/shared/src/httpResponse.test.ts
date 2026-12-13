import { EventEmitter } from "node:events";
import type { ServerResponse } from "node:http";
import { setImmediate as nextTurn } from "node:timers/promises";
import { describe, expect, it, mockTools as vi } from "../../../scripts/testing/support.mjs";
import {
  readResponseJsonWithinLimit,
  readResponseTextWithinLimit,
  writeHttpFrame,
} from "./httpResponse.js";

describe("bounded HTTP responses", () => {
  it("reads text and JSON within the byte limit", async () => {
    await expect(
      readResponseTextWithinLimit(new Response("hello"), 5),
    ).resolves.toBe("hello");
    await expect(
      readResponseJsonWithinLimit(new Response('{"ok":true}'), 32),
    ).resolves.toEqual({ ok: true });
  });

  it("rejects declared and streamed oversized responses", async () => {
    await expect(
      readResponseTextWithinLimit(
        new Response("small", { headers: { "content-length": "100" } }),
        10,
      ),
    ).rejects.toThrow(/10-byte limit/);

    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("12345"));
        controller.enqueue(new TextEncoder().encode("67890"));
        controller.close();
      },
    });
    await expect(
      readResponseTextWithinLimit(new Response(body), 9),
    ).rejects.toThrow(/9-byte limit/);
  });

  it("releases the stream reader when the response fails mid-read", async () => {
    const response = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("partial"));
          controller.error(new Error("connection reset"));
        },
      }),
    );

    await expect(
      readResponseTextWithinLimit(response, 1024, "broken response"),
    ).rejects.toThrow("connection reset");
    expect(response.body?.locked).toBe(false);
  });
});

it("times out an idle JSON response, cancels its body and releases the reader", async () => {
  let canceled = false;
  const response = new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"pending":'));
    },
    cancel() {
      canceled = true;
    },
  }));
  await expect(readResponseJsonWithinLimit(response, 1024, "JSON response", 25)).rejects
    .toMatchObject({ name: "TimeoutError" });
  expect(canceled).toBe(true);
  expect(response.body?.locked).toBe(false);
});

describe("HTTP frame backpressure", () => {
  function fixture() {
    const signals: string[] = [];
    let flushed!: (error?: Error) => void;
    const response = Object.assign(new EventEmitter(), {
      socket: { destroyed: false, writableNeedDrain: false },
      writableLength: 0,
      write(_frame: string, callback: typeof flushed) {
        flushed = callback;
        return false;
      },
    });
    const cancel = writeHttpFrame(
      response as unknown as ServerResponse,
      "frame",
      () => signals.push("resume"),
      () => signals.push("disconnect"),
    );
    return { response, signals, flushed, cancel };
  }

  it("resumes once after a flushed socket misses drain", async () => {
    const { response, signals, flushed } = fixture();
    flushed();
    await nextTurn();
    expect(signals).toEqual(["resume"]);
    expect(response.listenerCount("drain")).toBe(0);
    response.emit("drain");
    expect(signals).toEqual(["resume"]);
  });

  it("waits for pending bytes and ignores redundant notifications", async () => {
    const { response, signals, flushed } = fixture();
    response.writableLength = 9;
    flushed();
    await nextTurn();
    expect(signals).toEqual([]);
    response.writableLength = 0;
    response.emit("drain");
    flushed();
    await nextTurn();
    expect(signals).toEqual(["resume"]);
  });

  it("disconnects only the stalled writer and releases its deadline and drain listener", () => {
    vi.useFakeTimers();
    try {
      const stalled = fixture();
      const fast = fixture();
      fast.flushed();
      fast.response.emit("drain");
      vi.advanceTimersByTime(29_999);
      expect(stalled.signals).toEqual([]);
      vi.advanceTimersByTime(1);
      stalled.flushed();
      stalled.response.emit("drain");
      expect(stalled.signals).toEqual(["disconnect"]);
      expect(fast.signals).toEqual(["resume"]);
      expect(stalled.response.listenerCount("drain")).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("releases callbacks after cancellation or a failed write", async () => {
    const closed = fixture();
    closed.flushed();
    closed.cancel?.();
    const failed = fixture();
    failed.flushed(Error("write failed"));
    await nextTurn();
    expect(closed.signals).toEqual([]);
    expect(failed.signals).toEqual(["disconnect"]);
    for (const item of [closed, failed]) expect(item.response.listenerCount("drain")).toBe(0);
  });
});
