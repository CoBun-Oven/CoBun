import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { it } from "node:test";
import assert from "node:assert/strict";
import { MessageBuilder } from "@cobun-oven/core";
import { taskFromDataset, taskIdentity } from "../../workspace-protocol/TaskActions.js";
import { parseMission, teamObjective, teamReply } from "./WebUiTeam.js";
import { TaskActionSchema } from "./WebUiRequestSchemas.js";

it("keeps mission controls distinct from goal text and rejects malformed pause flags", () => {
  assert.deepEqual(parseMission("/mission 账本 --pause-after-stage 1 保留界面\n更新测试"), {
    mission: "账本",
    prompt: "保留界面\n更新测试",
    pauseAfterStage: 1,
  });
  assert.deepEqual(parseMission("/mission example --preview change it"), {
    mission: "example",
    prompt: "change it",
    preview: true,
  });
  assert.ok("error" in parseMission("/mission demo --preview --pause-after-stage 1 task")!);
  assert.ok("error" in parseMission("/mission demo --preview")!);
  assert.equal(parseMission("tell me about /mission"), undefined);
  assert.ok("error" in parseMission("/mission ../escape test")!);
  assert.ok("error" in parseMission("/mission demo --pause-after-stage 5 task")!);
});

it("pins the child retry key to the observed revision and validates the request", () => {
  const revision = "a".repeat(64);
  const dataset = {
    taskAction: "resume-agent",
    runId: "run_safe",
    agentId: "agent_reader",
    revision,
    prompt: "unexpected override",
  };
  const task = taskFromDataset(dataset);
  assert.ok(task && task.action === "resume-agent");
  assert.deepEqual(taskIdentity(task), [
    "task",
    task.action,
    dataset.runId,
    dataset.agentId,
    revision,
  ]);
  assert.notDeepEqual(taskIdentity(task), taskIdentity({ ...task, revision: "b".repeat(64) }));
  const body = { ...task, sessionId: "current", turnId: "request_1" };
  assert.ok(TaskActionSchema.safeParse(body).success);
  for (const patch of [{ agentId: "../bad" }, { revision: "stale" }, { prompt: "substitute" }])
    assert.equal(TaskActionSchema.safeParse({ ...body, ...patch }).success, false);
  for (const key of ["revision", "agentId", "runId"])
    assert.equal(taskFromDataset({ ...dataset, [key]: "" }), undefined);
  assert.deepEqual(taskIdentity({ action: "resume-run", runId: dataset.runId }), [
    "task",
    "resume-run",
    dataset.runId,
  ]);
});

it("binds the active objective and corrections without copying prior launcher text", () => {
  const history = [
    MessageBuilder.userTurn("previous task", []),
    MessageBuilder.userTurn("keep the API", []),
    MessageBuilder.userTurn("update docs", [], { kind: "mid_turn_interjection" }),
    MessageBuilder.userTurn("generated plan recipe", [], { webRecipe: true }),
  ];
  const { prompt, title } = teamObjective({
    getGoal: () => "stable SDK",
    getHistory: () => history,
    getTaskPlan: () => ({
      schemaVersion: 1,
      sessionId: "sess_red-fox-123",
      updatedAt: new Date().toISOString(),
      items: [],
      binding: {
        instructionId: "instruction",
        constraints: ["no dependencies"],
        acceptance: ["green tests"],
      },
    }),
  }, "en");
  for (
    const item of ["keep the API", "update docs", "stable SDK", "no dependencies", "green tests"]
  )
    assert.ok(prompt.includes(item));
  assert.equal(title, "stable SDK");
  assert.doesNotMatch(prompt, /generated plan recipe|previous task/);
  assert.throws(
    () =>
      teamObjective({
        getGoal: () => undefined,
        getHistory: () => [],
        getTaskPlan: () => undefined,
      }, "zh"),
    /目标/,
  );
});

it("keeps the delivery visible when its accounting record cannot be read", () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-team-reply-"));
  try {
    const directory = join(root, ".cobun", "agent-runs");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "run_safe.json"), "{");
    const text = teamReply(root, {
      status: "completed",
      sessionId: "session",
      attempts: 1,
      agentRunId: "run_safe",
      teamDelivery: { integrationChecks: true, files: ["doc.md"] },
    }, "en");
    assert.match(text, /Integration checks passed/);
    assert.match(text, /doc\.md/);
    assert.match(text, /Team cost Unknown · run_safe/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("pins resumed requests to a turn and session and persists exactly one reply", () => {
  const action = {
    action: "resume-run",
    sessionId: "current",
    turnId: "request_1",
    runId: "run_safe",
  };
  assert.ok(TaskActionSchema.safeParse(action).success);
  for (const patch of [
    { sessionId: undefined },
    { turnId: undefined },
    { runId: "../bad" },
    { action: "parallel-improve" },
    { task: "substitute" },
  ])
    assert.equal(TaskActionSchema.safeParse({ ...action, ...patch }).success, false);
  const revision = "a".repeat(64);
  const selection = { files: ["src/view.ts"], apply: false };
  const check = { ...action, revision, selection };
  assert.ok(TaskActionSchema.safeParse(check).success);
  for (const change of [
    { revision: undefined },
    { selection: { ...selection, files: ["../x"] } },
    { selection: { ...selection, files: ["a", "a"] } },
    { selection: { ...selection, files: [] } },
  ])
    assert.equal(TaskActionSchema.safeParse({ ...check, ...change }).success, false);
  const data = {
    taskAction: "resume-run",
    runId: action.runId,
    revision,
    selection: JSON.stringify(selection.files),
  };
  const verify = taskFromDataset(data);
  const apply = taskFromDataset({ ...data, apply: "true" });
  assert.ok(verify && apply);
  assert.notDeepEqual(taskIdentity(verify), taskIdentity(apply));
  assert.equal(taskFromDataset({ ...data, selection: "{" }), undefined);
  const history = MessageBuilder.teamReply([], action.turnId, "result");
  assert.equal(MessageBuilder.teamReply(history, action.turnId, "duplicate"), history);
  assert.equal(history.length, 1);
  assert.equal(history[0].metadata?.turnId, action.turnId);
});
