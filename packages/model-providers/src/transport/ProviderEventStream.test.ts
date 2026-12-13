import { it } from "node:test";
import { deepStrictEqual, equal, rejects } from "node:assert/strict";
import { getEventListeners } from "node:events";
import { readProviderFrames } from "./ProviderEventStream.js";

it("decodes split UTF-8 characters and releases a reader on early consumer exit", async () => {
  const bytes = new TextEncoder().encode("data: 你好👋\r\n\r\n");
  let count = 0;
  const response = new Response(new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
    },
    cancel() {
      count++;
    },
  }));
  const controller = new AbortController();
  const seen = [];
  for await (const frame of readProviderFrames(response, { signal: controller.signal })) {
    seen.push(frame.data);
    break;
  }
  deepStrictEqual(seen, ["你好👋"]);
  equal(count, 1);
  equal(response.body?.locked, false);
  equal(getEventListeners(controller.signal, "abort").length, 0);
});

it("rejects truncated UTF-8 and unlocks malformed streams", async () => {
  const response = new Response(Uint8Array.of(0xf0, 0x9f));
  await rejects(async () => {
    for await (const frame of readProviderFrames(response, {})) void frame;
  }, TypeError);
  equal(response.body?.locked, false);
});
