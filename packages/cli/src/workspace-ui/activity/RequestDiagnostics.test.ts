import { test } from "node:test";
import assert from "node:assert/strict";
import { requestDiagnostics } from "./RequestDiagnostics.js";

test("missing samples stay hidden and invalid denominators never produce a hit rate", () => {
  assert.deepEqual(requestDiagnostics(undefined, {}, undefined, s => s), {
    rows: [],
    cache: "",
    latency: "",
  });
  assert.equal(
    requestDiagnostics(undefined, { inputTokens: 5, cacheReadTokens: 10 }, 0, s => s).cache,
    "10",
  );
  assert.equal(requestDiagnostics(undefined, {}, 1550, s => s).latency, "1.6 s");
});
