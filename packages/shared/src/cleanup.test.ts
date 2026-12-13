import { it } from "node:test";
import assert from "node:assert/strict";
import { runCleanupSteps } from "./cleanup.js";

it("awaits cleanup in order and retains synchronous and asynchronous errors", async () => {
  const first = Error("first"), second = Error("second");
  const events: string[] = [];
  await assert.rejects(
    runCleanupSteps(
      async () => {
        await Promise.resolve();
        events.push("first");
        throw first;
      },
      () => {
        events.push("second");
        throw second;
      },
      () => {
        events.push("last");
      },
    ),
    (error: unknown) =>
      error instanceof AggregateError && error.errors[0] === first && error.errors[1] === second,
  );
  assert.deepEqual(events, ["first", "second", "last"]);
  await assert.rejects(
    runCleanupSteps(() => {
      throw first;
    }),
    (error: unknown) => error === first,
  );
});
