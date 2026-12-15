import { it, expect } from "../../../scripts/testing/support.mjs";
import { z } from "zod";
import { ChatToolScheduler } from "./ChatToolScheduler.js";
import type { ChatTool } from "./index.js";

function call(id: number, key = id, name = "read") {
  return { id: String(id), name, arguments: JSON.stringify({ key }) };
}
function scheduler(read: ChatTool["execute"], signal = new AbortController().signal) {
  const tools = new Map<string, ChatTool>();
  for (const name of ["read", "serial"])
    tools.set(name, {
      definition: { name, description: name, inputSchema: z.object({ key: z.number() }) },
      independentRead: name === "read",
      execute: read,
    });
  return new ChatToolScheduler(tools, { signal });
}

it("overlaps independent reads, joins repeated requests and returns in call order", async () => {
  const started: number[] = [];
  let peak = 0, active = 0;
  const s = scheduler(async input => {
    const key = (input as { key: number }).key;
    started.push(key);
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, key === 1 ? 15 : 1));
    active--;
    return String(key);
  });
  const result = await s.dispatch([call(1), call(2), call(3), call(4, 1), call(5), call(6, 5)]);
  expect(peak).toBe(3);
  expect(started).toEqual([1, 2, 3, 5]);
  expect(
    result.map(b => b.type === "tool_result" && [b.toolResult.toolCallId, b.toolResult.content]),
  ).toEqual([["1", "1"], ["2", "2"], ["3", "3"], ["4", "1"], ["5", "5"], ["6", "5"]]);
  await s.dispatch([call(7, 1), call(8, 0, "serial"), call(9, 1)]);
  expect(started).toEqual([1, 2, 3, 5, 0, 1]);
});

it("releases failed reads for retry, redacts failures and rejects an oversized batch before work", async () => {
  let runs = 0;
  const s = scheduler(async () => {
    if (++runs === 1) throw Error("Bearer " + "x".repeat(48));
    return "ok";
  });
  const failed = await s.dispatch([call(1)]);
  expect(JSON.stringify(failed)).not.toContain("x".repeat(48));
  expect(await s.dispatch([call(2, 1)])).toMatchObject([{
    toolResult: { content: "ok", isError: false },
  }]);
  await expect(s.dispatch(Array.from({ length: 23 }, (_, i) => call(i + 3)))).rejects.toThrow(
    /budget/,
  );
  expect(runs).toBe(2);
});

it("does not admit queued reads after cancellation", async () => {
  const controller = new AbortController();
  let runs = 0;
  const s = scheduler(async () => {
    runs++;
    await Promise.resolve();
    controller.abort(Error("stop"));
    return "late";
  }, controller.signal);
  await expect(s.dispatch([1, 2, 3, 4, 5].map(id => call(id)))).rejects.toThrow(/stop/);
  expect(runs).toBe(3);
});
