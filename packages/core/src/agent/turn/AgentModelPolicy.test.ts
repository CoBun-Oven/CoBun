import { expect, it } from "../../../../../scripts/testing/support.mjs";
import { AgentModelPolicy } from "./AgentModelPolicy.js";

const task = {
  query: "describe this file",
  defaultModel: "balanced",
  fastModel: "fast",
  qualityModel: "quality",
};

it("keeps routing state local to one run and independent from retry counters", () => {
  const policy = new AgentModelPolicy();
  expect(policy.select(task).model).toBe("fast");
  expect(policy.select({ ...task, affectedFileCount: 2 })).toMatchObject({
    model: "quality",
    reason: "write_escalation",
  });
  policy.resetRetries();
  expect(policy.select(task)).toMatchObject({ model: "quality", reason: "continue_active_lane" });
  expect(new AgentModelPolicy().select(task).model).toBe("fast");
});

it("does not turn a locked request into a sticky automatic selection", () => {
  const policy = new AgentModelPolicy();
  expect(policy.select({ ...task, lockedModel: "custom", repairTurn: true })).toMatchObject({
    model: "custom",
    lane: "locked",
  });
  expect(policy.activeModel).toBeNull();
  expect(policy.select(task).model).toBe("fast");
});
