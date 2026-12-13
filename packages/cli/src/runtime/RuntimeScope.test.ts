import { it } from "node:test";
import { deepEqual, equal, rejects, throws } from "node:assert/strict";
import { hostShutdown, withRuntimeScope, type RuntimeScope } from "./RuntimeScope.js";

it("aborts work and unwinds partial startup even when a disposer fails", async () => {
  const events: string[] = [];
  const original = new Error("startup");
  let retired: RuntimeScope | undefined;
  await rejects(
    withRuntimeScope(async scope => {
      retired = scope;
      scope.signal.addEventListener("abort", () => events.push("abort"));
      scope.defer(() => events.push("first"));
      scope.defer(async () => {
        await Promise.resolve();
        events.push("second");
        throw new Error("close");
      });
      throw original;
    }),
    error =>
      error instanceof AggregateError && error.cause === original && error.errors.length === 2,
  );
  deepEqual(events, ["abort", "second", "first"]);
  throws(() => retired?.defer(() => {}), /abort/i);
});

it("removes process hooks on repeated handoff and startup failure", async () => {
  const listeners = () => ["SIGINT", "SIGTERM"].map(name => process.listenerCount(name));
  const before = listeners();
  for (let run = 0; run < 3; run++) {
    await withRuntimeScope(async scope => {
      await Promise.race([hostShutdown(scope, 0), Promise.resolve()]);
      deepEqual(listeners(), before.map(n => n + 1));
      equal(scope.signal.aborted, false);
    });
    deepEqual(listeners(), before);
  }
});
