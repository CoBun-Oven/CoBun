import assert from "node:assert/strict";
import { it } from "node:test";
import { McpHttpSessionRecovery } from "./McpHttpSessionRecovery.js";

it("shares recovery across callers, isolates cancellation and ignores late expiry", async () => {
  const session = new McpHttpSessionRecovery();
  const first = session.generation;
  let starts = 0;
  let finish!: () => void;
  const handshake = new Promise<void>(resolve => {
    finish = resolve;
  });
  const init = () => {
    starts++;
    return handshake;
  };
  session.expire(first);
  const cancel = new AbortController();
  const one = session.ready(init, cancel.signal);
  const two = session.ready(init);
  cancel.abort();
  await assert.rejects(one, { name: "AbortError" });
  finish();
  await two;
  session.expire(first);
  await session.ready(init);
  assert.equal(starts, 1);
  session.expire(session.generation);
  await assert.rejects(
    session.ready(async () => {
      throw Error("unavailable");
    }),
    /unavailable/,
  );
  await session.ready(init);
  assert.equal(starts, 2);
});
