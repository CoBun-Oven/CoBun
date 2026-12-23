import { strict as assert } from "node:assert";
import { it } from "../../../../../scripts/testing/support.mjs";
import { createPreviewRequests } from "./PreviewRequests.js";

function fixture() {
  const calls: Array<
    {
      signal: AbortSignal;
      resolve: (value: { streamUrl: string }) => void;
      reject: (err: Error) => void;
    }
  > = [];
  const previews = createPreviewRequests((_, signal) => new Promise((resolve, reject) => {
    calls.push({ signal, resolve, reject });
  }));
  return { previews, calls };
}

it("shares a read while a second preview still needs it, never reusing a completed grant", async () => {
  const { previews, calls } = fixture();
  const a = new AbortController(), b = new AbortController();
  const inline = previews.read("clip.mp4", a.signal);
  const board = previews.read("clip.mp4", b.signal);
  a.abort();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].signal.aborted, false);
  calls[0].resolve({ streamUrl: "first" });
  await assert.rejects(inline, { name: "AbortError" });
  assert.equal((await board).streamUrl, "first");
  const next = previews.read("clip.mp4", b.signal);
  calls[1].resolve({ streamUrl: "second" });
  assert.equal((await next).streamUrl, "second");
});
it("aborts the underlying fetch only when the last viewer goes away", async () => {
  const { previews, calls } = fixture();
  const a = new AbortController(), b = new AbortController();
  const consumers = [previews.read("lake.png", a.signal), previews.read("lake.png", b.signal)];
  a.abort();
  b.abort();
  assert.equal(calls[0].signal.aborted, true);
  calls[0].reject(new DOMException("cancelled", "AbortError"));
  await Promise.all(consumers.map(read => assert.rejects(read, { name: "AbortError" })));
  await assert.rejects(previews.read("lake.png", b.signal), { name: "AbortError" });
  assert.equal(calls.length, 1);
});
it("late results from a previous session cannot replace or remove another read", async () => {
  const { previews, calls } = fixture();
  const { signal } = new AbortController();
  const old = previews.read("sun.png", signal);
  previews.clear();
  const active = previews.read("sun.png", signal);
  calls[0].resolve({ streamUrl: "old" });
  await assert.rejects(old, { name: "AbortError" });
  const duplicate = previews.read("sun.png", signal);
  assert.equal(calls.length, 2);
  calls[1].resolve({ streamUrl: "current" });
  assert.equal((await active).streamUrl, "current");
  assert.equal((await duplicate).streamUrl, "current");
});
it("a failed preview can be retried, and a revised file invalidates only its own grant", async () => {
  const { previews, calls } = fixture();
  const { signal } = new AbortController();
  const first = previews.read("cat.png", signal);
  calls[0].reject(new Error("missing"));
  await assert.rejects(first, /missing/);
  const retry = previews.read("cat.png", signal);
  const other = previews.read("fox.png", signal);
  previews.invalidate("fox.png");
  calls[1].resolve({ streamUrl: "cat" });
  calls[2].resolve({ streamUrl: "fox" });
  assert.equal((await retry).streamUrl, "cat");
  await assert.rejects(other, { name: "AbortError" });
});
