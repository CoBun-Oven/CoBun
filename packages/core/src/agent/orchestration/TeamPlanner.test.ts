import assert from "node:assert/strict";
import { test } from "node:test";
import { planTeamWork } from "./TeamPlanner.js";

const request = { cwd: ".", task: "repair", model: "fixture", options: {} };
const policy = {
  mission: "reports",
  budgetLimit: 1,
  canRetry: () => true,
  spent: () => 0.05,
  beforeRetry() {},
};

test("never converts an invalid mission to an unrestricted writer or a third attempt", async () => {
  const calls: number[] = [];
  await assert.rejects(
    planTeamWork(request, policy, {
      async run(child) {
        assert.equal(child.mode, "read");
        calls.push(child.budgetFraction);
        return {
          id: "a",
          text: "unstructured",
          outcome: { status: "completed", attempts: 1, sessionId: "test" },
        };
      },
    }),
    /structured plan/,
  );
  assert.equal(calls.length, 2);
  assert.equal(calls[0], 0.15);
  assert.ok(Math.abs(calls[1] - 0.1) < 1e-9);
});

test("never retries if the planner budget is spent or a retry is disallowed", async () => {
  for (const overrides of [{ spent: () => 0.15 }, { canRetry: () => false }, { budgetLimit: 0 }]) {
    let runs = 0;
    await assert.rejects(
      planTeamWork(
        request,
        { ...policy, ...overrides },
        {
          async run() {
            runs++;
            return {
              id: "a",
              text: '{"tasks":[]}',
              outcome: { status: "completed", attempts: 1, sessionId: "test" },
            };
          },
        },
      ),
      /Invalid writer/,
    );
    assert.equal(runs, 1);
  }
});
