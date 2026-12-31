import { z } from "zod";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG, applyPermissionModePreset } from "@cobun-oven/config";
import type { TaskPlan } from "@cobun-oven/session";
import { UpdatePlanInputSchema } from "@cobun-oven/tools";
import { ScriptedModelProvider } from "../evaluation/ScriptedModelProvider.js";
import { AgentLoop } from "./AgentLoop.js";
import { activePlan, nextPlanReview, outstandingWork, planContext } from "./TaskProgress.js";
import { latestTaskRoot } from "./MessageBuilder.js";

const interaction = { askApproval: async () => true, showText: () => {}, showDiff: () => {} };
function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-progress-"));
  const config = structuredClone(DEFAULT_CONFIG);
  applyPermissionModePreset(config, "auto");
  config.autoCommit = false;
  config.context.autoCompact = false;
  config.tools.mcp.enabled = false;
  config.security.trustProjectExecutables = true;
  config.mcpServers = {};
  config.agent.maxIterations = 12;
  return { config, cwd };
}
const options = {
  disableStatusBar: true,
  disableMcp: true,
  nonInteractive: true,
  allowedTools: ["update_plan", "write_file"],
  modelOverride: "offline-replay",
};
const work = {
  purpose: "execution",
  constraints: ["Keep the UI"],
  acceptance: ["Order is 42"],
  plan: [{ step: "Generate order", status: "in_progress" }],
};
function plan(id: string, args: unknown, includes: string[] = []) {
  return {
    id,
    expect: { messageIncludes: includes },
    actions: [{ type: "tool_call", name: "update_plan", id, arguments: args }, { type: "done" }],
  };
}
function text(id: string, includes: string[] = []) {
  return {
    id,
    expect: { messageIncludes: includes },
    actions: [{ type: "text_delta", text: "Ready." }, { type: "done" }],
  };
}
function scripted(steps: unknown[]) {
  return new ScriptedModelProvider({ schemaVersion: 1, id: "progress", steps });
}

test("plan context preserves active requirements within a budget, and old plans never gate new requests", () => {
  const now = new Date().toISOString();
  const plan: TaskPlan = {
    schemaVersion: 1,
    sessionId: "sess_test",
    updatedAt: now,
    binding: { instructionId: "one", purpose: "execution", constraints: ["Keep UI"] },
    items: Array.from({ length: 100 }, (_, i) => ({
      id: "step_" + i,
      text: i === 99 ? "last item" : "a".repeat(900),
      createdAt: now,
      updatedAt: now,
      status: i === 99 ? "in_progress" : "completed",
    })),
  };
  const files = planContext({
    ...plan,
    binding: { instructionId: "one", purpose: "execution", deliverables: ["done", "next"] },
  }, ["done", "unrelated"]);
  assert.deepEqual(files?.filter(line => line.startsWith("Required edit")), [
    'Required edit: "done" (prior edit recorded, verify before rewriting)',
    'Required edit: "next"',
  ]);
  const projection = planContext(plan)!.join("\n");
  assert.ok(projection.length < 6500);
  assert.match(projection, /Keep UI/);
  assert.match(projection, /last item/);
  const notes = Array.from({ length: 8 }, (_, i) => String(i).repeat(300));
  const full = planContext({
    ...plan,
    binding: { instructionId: "one", purpose: "execution", constraints: notes, acceptance: notes },
  })!.join("\n");
  assert.ok(full.length <= 6400);
  assert.match(full, /last item/);
  assert.equal(full.split("Acceptance: ").length, 9);
  assert.equal(activePlan(plan, "two"), undefined);
  assert.equal(outstandingWork(plan, "one", false).length, 1);
  assert.equal(outstandingWork(plan, "two", true).length, 0);
  assert.equal(outstandingWork({ ...plan, binding: undefined }, "one", true).length, 0);
  assert.equal(
    UpdatePlanInputSchema.safeParse({ ...work, constraints: ["a".repeat(301)] }).success,
    false,
  );
});

test("execution plan survives a premature final reply and status-only changes do not rerun verified commands", async () => {
  const { config, cwd } = fixture();
  mkdirSync(join(cwd, ".cobun"));
  writeFileSync(
    join(cwd, ".cobun/verification.json"),
    JSON.stringify({ suites: { orders: "node verify.cjs" } }),
  );
  writeFileSync(
    join(cwd, "verify.cjs"),
    "require('node:assert/strict').equal(require('./order.json'),42)",
  );
  const provider = scripted([
    plan("init", { ...work, deliverables: ["order.json"] }, ["local memory sentinel"]),
    {
      id: "write",
      expect: { messageIncludes: ["Keep the UI", "Order is 42"] },
      actions: [
        {
          type: "tool_call",
          id: "order",
          name: "write_file",
          arguments: { path: "order.json", content: "42" },
        },
        { type: "done" },
      ],
    },
    text("early"),
    plan("close", { plan: [{ step: "Generate order", status: "completed" }] }, [
      "unfinished step",
      "Current workspace verification is passed",
    ]),
    text("final"),
    { ...text("next"), expect: { messageExcludes: ["local memory sentinel"] } },
  ]);
  const loop = AgentLoop.initialize(cwd, config, provider, "Write the order", interaction, options);
  try {
    loop.addProjectMemory("local memory sentinel");
    const result = await loop.run();
    assert.equal(result.status, "completed", JSON.stringify(result));
    assert.equal(result.receipt?.plan?.completed, 1);
    assert.deepEqual(result.receipt?.delivery, { confirmed: ["order.json"], outstanding: [] });
    assert.deepEqual(loop.getTaskDelivery(), result.receipt.delivery);
    const trace = loop.exportSessionTrace();
    assert.equal(trace.events.filter(e => e.type === "verification_attempt").length, 1);
    assert.equal(trace.events.filter(e => e.type === "plan_completion_review").length, 1);
    assert.equal(trace.plan?.binding?.instructionId, trace.journal?.instructionId);
    assert.deepEqual(trace.plan?.binding?.constraints, ["Keep the UI"]);
    assert.doesNotMatch(JSON.stringify(loop.getHistory()), /local memory sentinel/);
    loop.setProjectMemoryEnabled(false);
    assert.equal(loop.getTaskOutcome(), "completed");
    loop.prepareUserTurn("A separate question");
    assert.equal(loop.getTaskOutcome(), undefined);
    const next = await loop.run();
    assert.equal(next.status, "completed");
    assert.equal(next.receipt?.plan, undefined);
    assert.equal(loop.getTaskPlan(), undefined);
    assert.equal(loop.getTaskDelivery(), undefined);
    const checklist = loop.addTaskPlanItem("Start a new checklist");
    assert.equal(checklist?.binding, undefined);
    assert.deepEqual(checklist?.items.map(item => item.text), ["Start a new checklist"]);
    const firstId = checklist!.items[0].id;
    loop.updateTaskPlanItem(firstId, "in_progress");
    const secondId = loop.addTaskPlanItem("Next")!.items[1].id;
    assert.deepEqual(
      loop.updateTaskPlanItem(secondId, "in_progress")?.items.map(item => item.status),
      ["pending", "in_progress"],
    );
    assert.equal(loop.removeTaskPlanItem(firstId), true);
    assert.equal(loop.removeTaskPlanItem(firstId), false);
    loop.clearTaskPlan();
    assert.deepEqual(loop.getTaskPlan()?.items, []);
    provider.assertExhausted();
  } finally {
    await loop.dispose();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("read-only investigation preserves source locations and uncertainty without admitting a write", async () => {
  const { cwd, config } = fixture();
  const path = "shipping.mjs";
  const source = "export const freeAt = 7500;\nexport const fee = 875;\n";
  writeFileSync(join(cwd, path), source);
  const call = (id: string, name: string, args: object) => ({
    id,
    actions: [{ type: "tool_call", id, name, arguments: args }, { type: "done" }],
  });
  const provider = scripted([
    call("read", "read_file", { path }),
    call("denied", "write_file", { path, content: "overwritten" }),
    {
      id: "answer",
      expect: { messageIncludes: ["freeAt = 7500", "fee = 875"] },
      actions: [
        { type: "text_delta", text: "shipping.mjs:1 sets freeAt to 7500. Currency unknown." },
        { type: "done" },
      ],
    },
  ]);
  const loop = AgentLoop.initialize(
    cwd,
    config,
    provider,
    "Investigate the shipping threshold. Cite the source. No edits.",
    interaction,
    { ...options, allowedTools: ["read_file"] },
  );
  try {
    const result = await loop.run();
    assert.equal(result.status, "completed", JSON.stringify(result));
    provider.assertExhausted();
    for (const request of provider.requests) assert.deepEqual(request.toolNames, ["read_file"]);
    assert.equal(readFileSync(join(cwd, path), "utf8"), source);
    assert.deepEqual(result.receipt?.modifiedFiles, []);
    const answer = JSON.stringify(loop.getHistory().at(-1)?.content);
    assert.match(answer, /shipping.mjs:1 sets freeAt to 7500/);
    assert.match(answer, /Currency unknown/);
  } finally {
    await loop.dispose();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("proposal tasks can finish with pending steps and do not execute them", async () => {
  const { cwd, config } = fixture();
  const provider = scripted([plan("draft", { ...work, purpose: "proposal" }), text("done")]);
  const loop = AgentLoop.initialize(
    cwd,
    config,
    provider,
    "Propose a plan only",
    interaction,
    options,
  );
  try {
    assert.equal((await loop.run()).status, "completed");
    assert.equal(loop.getTaskPlan()?.binding?.purpose, "proposal");
    provider.assertExhausted();
  } finally {
    await loop.dispose();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("unexplained deletions are rejected and an ignored completion review fails closed after restart", async () => {
  const { cwd, config } = fixture();
  config.agent.maxIterations = 3;
  const provider = scripted([
    plan("open", work),
    plan("drop", { plan: [] }),
    text("premature", ["Keep unfinished items"]),
    text("again", ["unfinished step"]),
  ]);
  let loop = AgentLoop.initialize(cwd, config, provider, "Implement order", interaction, options);
  try {
    const pause = await loop.run();
    assert.equal(pause.status, "aborted", JSON.stringify(pause));
    const root = latestTaskRoot(loop.getHistory())!;
    assert.equal(root.metadata?.planReviewRequested, true);
    const sessionId = loop.getSessionId();
    await loop.dispose();
    config.agent.maxIterations = 8;
    loop = AgentLoop.initialize(cwd, config, provider, "", interaction, {
      ...options,
      sessionId,
      resumeInstructionId: root.id,
      continueSavedTask: true,
    });
    const result = await loop.run();
    assert.equal(result.status, "failed", JSON.stringify(result));
    assert.equal(loop.getTaskOutcome(), "failed");
    assert.match(result.error.message, /unfinished step/);
    assert.equal(
      loop.exportSessionTrace().events.filter(e => e.type === "plan_completion_review").length,
      1,
    );
    provider.assertExhausted();
  } finally {
    await loop.dispose();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("deliverables are concrete unique relative file paths and never commands", () => {
  for (const file of [
    "",
    "../x",
    "./file",
    "/tmp/report",
    "a//b",
    "x/../z",
    ".git/config",
    "a/.cobun/test",
    "D:/work",
    "x\\y",
    "*.json",
    "a\nb",
  ]) {
    assert.equal(
      UpdatePlanInputSchema.safeParse({ ...work, deliverables: [file] }).success,
      false,
      file,
    );
  }
  assert.equal(
    UpdatePlanInputSchema.safeParse({ ...work, deliverables: ["x", "x"] }).success,
    false,
  );
  assert.equal(
    UpdatePlanInputSchema.safeParse({ ...work, deliverables: ["结果/报表 1.json"] }).success,
    true,
  );
});

const donePlan = {
  ...work,
  deliverables: ["order.json"],
  plan: [{ step: "Generate order", status: "completed" }],
};
function writeOrder(id: string, path = "order.json") {
  return {
    id,
    actions: [
      { type: "tool_call", name: "write_file", id, arguments: { path, content: "42" } },
      { type: "done" },
    ],
  };
}

function orderContract(cwd: string) {
  mkdirSync(join(cwd, ".cobun"));
  writeFileSync(
    join(cwd, ".cobun/verification.json"),
    JSON.stringify({ suites: { check: "node verify.cjs" } }),
  );
  writeFileSync(join(cwd, "verify.cjs"), "process.exitCode = 0");
}

test("checked-off steps and a passing command cannot substitute for a missing file after restart", async () => {
  const { cwd, config } = fixture();
  orderContract(cwd);
  config.agent.maxIterations = 2;
  writeFileSync(join(cwd, "order.json"), "stale");
  const provider = scripted([
    plan("claim", donePlan),
    writeOrder("other", "other.json"),
    text("early", ["Required edit:", "order.json"]),
    plan("erase", {
      ...donePlan,
      replaceRequirements: true,
      deliverables: [],
      explanation: "No longer necessary",
    }, [
      "Missing verified nonempty file edits",
    ]),
    plan("weaken", { ...donePlan, constraints: [], acceptance: [], explanation: "Too hard" }, [
      "Retain the promised files",
    ]),
    text("again", ["Retain constraints and acceptance criteria"]),
  ]);
  let loop = AgentLoop.initialize(
    cwd,
    config,
    provider,
    "Generate the order",
    interaction,
    options,
  );
  try {
    const pause = await loop.run();
    assert.equal(pause.status, "aborted");
    const sessionId = loop.getSessionId();
    const resumeInstructionId = latestTaskRoot(loop.getHistory())!.id;
    await loop.dispose();
    config.agent.maxIterations = 8;
    loop = AgentLoop.initialize(cwd, config, provider, "", interaction, {
      ...options,
      sessionId,
      resumeInstructionId,
      continueSavedTask: true,
    });
    const result = await loop.run();
    assert.equal(result.status, "failed", JSON.stringify(result));
    assert.match(result.error.message, /Missing verified nonempty file edits.*order.json/);
    assert.deepEqual(result.receipt?.delivery, { confirmed: [], outstanding: ["order.json"] });
    assert.equal(result.receipt?.verification, "passed");
    assert.equal(
      loop.exportSessionTrace().events.filter(e => e.type === "plan_completion_review").length,
      1,
    );
    provider.assertExhausted();
  } finally {
    await loop.dispose();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("a rewrite of identical content cannot satisfy an edit promise after reopening", async () => {
  const { cwd, config } = fixture();
  orderContract(cwd);
  writeFileSync(join(cwd, "order.json"), "42");
  config.agent.maxIterations = 2;
  const provider = scripted([
    plan("claim", donePlan),
    writeOrder("noop"),
    text("early"),
    text("retry", ["Missing verified nonempty file edits", "order.json"]),
  ]);
  let loop = AgentLoop.initialize(
    cwd,
    config,
    provider,
    "Change the order file",
    interaction,
    options,
  );
  try {
    const pause = await loop.run();
    assert.equal(pause.status, "aborted");
    assert.equal(pause.reason, "iteration_limit");
    const sessionId = loop.getSessionId();
    const resumeInstructionId = latestTaskRoot(loop.getHistory())!.id;
    await loop.dispose();
    config.agent.maxIterations = 6;
    loop = AgentLoop.initialize(cwd, config, provider, "", interaction, {
      ...options,
      sessionId,
      resumeInstructionId,
      continueSavedTask: true,
    });
    const result = await loop.run();
    assert.equal(result.status, "failed", JSON.stringify(result));
    assert.equal(result.receipt?.verification, "passed");
    assert.deepEqual(result.receipt?.delivery, { confirmed: [], outstanding: ["order.json"] });
    provider.assertExhausted();
  } finally {
    await loop.dispose();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("reverting a patch is outstanding until a real correction is verified", async () => {
  const { cwd, config } = fixture();
  orderContract(cwd);
  writeFileSync(join(cwd, "order.json"), "41\n");
  const patch = (id: string, from: string, to: string) => ({
    id,
    actions: [
      {
        type: "tool_call",
        name: "apply_patch",
        id,
        arguments: {
          patch: [
            "*** Begin Patch",
            "*** Update File: order.json",
            "@@",
            "-" + from,
            "+" + to,
            "*** End Patch",
          ].join("\n"),
        },
      },
      { type: "done" },
    ],
  });
  const provider = scripted([
    plan("claim", donePlan),
    patch("first", "41", "43"),
    patch("undo", "43", "41"),
    text("early"),
    { ...writeOrder("correct"), expect: { messageIncludes: ["Identical or reverted content"] } },
    text("done"),
  ]);
  const loop = AgentLoop.initialize(cwd, config, provider, "Fix the order", interaction, {
    ...options,
    allowedTools: [...options.allowedTools, "apply_patch"],
  });
  try {
    const result = await loop.run();
    assert.equal(result.status, "completed", JSON.stringify(result));
    assert.deepEqual(result.receipt?.delivery, { confirmed: ["order.json"], outstanding: [] });
    provider.assertExhausted();
  } finally {
    await loop.dispose();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("a missing promised file can be recovered even when the plan claims completion", async () => {
  const { cwd, config } = fixture();
  orderContract(cwd);
  const provider = scripted([
    plan("claim", donePlan),
    text("early"),
    writeOrder("fix"),
    text("done"),
  ]);
  const loop = AgentLoop.initialize(
    cwd,
    config,
    provider,
    "Generate the order",
    interaction,
    options,
  );
  try {
    const result = await loop.run();
    assert.equal(result.status, "completed", JSON.stringify(result));
    assert.deepEqual(result.receipt?.delivery, { confirmed: ["order.json"], outstanding: [] });
    assert.equal(
      loop.exportSessionTrace().events.filter(e => e.type === "plan_completion_review").length,
      1,
    );
    provider.assertExhausted();
  } finally {
    await loop.dispose();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("a correction during final verification is delivered in the same run before completion", async () => {
  const { cwd, config } = fixture();
  orderContract(cwd);
  const provider = scripted([
    plan("initial", { ...donePlan, deliverables: ["draft.json", "order.json"] }),
    writeOrder("draft", "draft.json"),
    text("early"),
    plan("incidental", {
      ...donePlan,
      acceptance: ["Draft done"],
      explanation: "Progress update",
    }, ["Only deliver the draft"]),
    plan("invented", {
      ...donePlan,
      replaceRequirements: true,
      supersededBy: "Drop everything",
      deliverables: [],
      explanation: "Progress update",
    }, ["Send only plan for progress"]),
    plan("truncated-quote", {
      ...donePlan,
      replaceRequirements: true,
      supersededBy: "the draft",
      deliverables: [],
      explanation: "Scope changed",
    }, ["Quote the user correction"]),
    plan("unrelated", {
      ...donePlan,
      replaceRequirements: true,
      supersededBy: "Only deliver the draft",
      constraints: [],
      deliverables: ["draft.json"],
      explanation: "Scope changed",
    }, ["Quote the user correction"]),
    plan("revised", {
      ...donePlan,
      replaceRequirements: true,
      supersededBy: "Only deliver the draft",
      deliverables: ["draft.json"],
      explanation: "User asked to skip the order.",
    }, ["Quote the user correction"]),
    text("final"),
  ]);
  let sent = false;
  const loop = AgentLoop.initialize(cwd, config, provider, "Generate the draft and order", {
    ...interaction,
    showText(message: string) {
      if (!sent && message.includes("Running contract verification")) {
        sent = true;
        loop.enqueueUserInput("Only deliver the draft", { mode: "steer", source: "terminal" });
      }
    },
  }, options);
  try {
    const result = await loop.run();
    assert.equal(result.status, "completed", JSON.stringify(result));
    assert.deepEqual(result.receipt?.delivery, { confirmed: ["draft.json"], outstanding: [] });
    assert.equal(
      loop.exportSessionTrace().events.filter(e => e.type === "model_task_plan_update").length,
      2,
    );
    assert.deepEqual(loop.getTaskPlan()?.binding?.constraints, work.constraints);
    assert.equal(
      loop.exportSessionTrace().events.some(e => e.type === "plan_completion_review"),
      false,
    );
    provider.assertExhausted();
  } finally {
    await loop.dispose();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("a repeated plan review requires actual verified progress and cannot grow its budget", () => {
  const first = nextPlanReview(undefined, ["x", "y", "z"], [])!;
  assert.ok(first);
  assert.equal(nextPlanReview(first, ["x", "y", "z"], []), undefined);
  assert.equal(nextPlanReview(first, ["x"], ["y"]), undefined);
  assert.equal(nextPlanReview(first, ["new"], ["x", "y", "z"]), undefined);
  assert.equal(nextPlanReview({ planReviewRequested: true }, [], ["x", "y", "z"]), undefined);
  assert.equal(
    nextPlanReview({ ...first, planReviewMissing: "corrupt" }, [], ["x", "y", "z"]),
    undefined,
  );
  const second = nextPlanReview(first, ["x"], ["y", "z"])!;
  assert.ok(second);
  const last = nextPlanReview(second, [], ["x", "y", "z"])!;
  assert.ok(last);
  assert.equal(nextPlanReview(last, [], ["x", "y", "z"]), undefined);
});

test("keeps repairing a shrinking set of missing deliverables across restart", async () => {
  const { cwd, config } = fixture();
  orderContract(cwd);
  config.agent.maxIterations = 3;
  const provider = scripted([
    plan("promise", { ...donePlan, deliverables: ["order.json", "invoice.json", "receipt.json"] }),
    writeOrder("order"),
    text("early"),
    {
      ...writeOrder("invoice", "invoice.json"),
      expect: {
        messageIncludes: [
          "Missing verified nonempty file edits",
          "invoice.json",
          "receipt.json",
          "prior edit recorded, verify before rewriting",
        ],
        messageExcludes: ["planReviewMissing", "planReviewRequested"],
      },
    },
    text("almost"),
    {
      ...writeOrder("receipt", "receipt.json"),
      expect: { messageIncludes: ["Missing verified nonempty file edits", "receipt.json"] },
    },
    text("done"),
  ]);
  let loop = AgentLoop.initialize(
    cwd,
    config,
    provider,
    "Generate all three files",
    interaction,
    options,
  );
  try {
    const pause = await loop.run();
    assert.equal(pause.status, "aborted");
    const sessionId = loop.getSessionId();
    const resumeInstructionId = latestTaskRoot(loop.getHistory())!.id;
    await loop.dispose();
    config.agent.maxIterations = 8;
    loop = AgentLoop.initialize(cwd, config, provider, "", interaction, {
      ...options,
      sessionId,
      resumeInstructionId,
      continueSavedTask: true,
    });
    const result = await loop.run();
    assert.equal(result.status, "completed", JSON.stringify(result));
    assert.deepEqual(result.receipt?.delivery, {
      confirmed: ["order.json", "invoice.json", "receipt.json"],
      outstanding: [],
    });
    const reviews = loop.exportSessionTrace().events.filter(e =>
      e.type === "plan_completion_review"
    );
    assert.deepEqual(
      reviews.map(event =>
        z.object({ missingEdits: z.number() }).parse(event.payload).missingEdits
      ),
      [2, 1],
    );
    provider.assertExhausted();
  } finally {
    await loop.dispose();
    rmSync(cwd, { recursive: true, force: true });
  }
});

for (const check of ["contract", "project"]) {
  test("a correction during failed " + check + " verification precedes rollback", async () => {
    const { cwd, config } = fixture();
    config.context.autoRepair = check === "project";
    if (check === "contract") orderContract(cwd);
    else {
      writeFileSync(
        join(cwd, "package.json"),
        JSON.stringify({ scripts: { test: "node verify.cjs" } }),
      );
      config.context.testCommands = ["npm test"];
      config.context.maxRepairAttempts = 0;
    }
    writeFileSync(
      join(cwd, "verify.cjs"),
      "require('node:assert/strict').equal(require('./order.json'),43)",
    );
    let sent = false;
    const provider = scripted([
      plan("start", { ...donePlan, acceptance: ["Check the corrected order value"] }),
      writeOrder("initial"),
      text("early"),
      {
        id: "repair",
        expect: { messageIncludes: ["Use the corrected quantity 43"] },
        actions: [
          {
            type: "tool_call",
            name: "write_file",
            id: "fix",
            arguments: { path: "order.json", content: "43" },
          },
          { type: "done" },
        ],
      },
      text("final"),
    ]);
    const loop = AgentLoop.initialize(
      cwd,
      config,
      provider,
      "Generate the order",
      {
        ...interaction,
        showText(message: string) {
          if (!sent && message.includes("Running " + check)) {
            sent = true;
            loop.enqueueUserInput("Use the corrected quantity 43", {
              mode: "steer",
              source: "terminal",
            });
          }
        },
      },
      { ...options, allowedTools: [...options.allowedTools, "run_tests"] },
    );
    try {
      const result = await loop.run();
      assert.equal(result.status, "completed", JSON.stringify(result));
      assert.deepEqual(result.receipt?.delivery, { confirmed: ["order.json"], outstanding: [] });
      const events = loop.exportSessionTrace().events;
      assert.equal(events.filter(e => e.type === "verification_repair_requested").length, 0);
      assert.deepEqual(
        events.filter(e => e.type === "verification_attempt").map(e =>
          z.object({ success: z.boolean() }).parse(e.payload).success
        ),
        [false, true],
      );
      provider.assertExhausted();
    } finally {
      await loop.dispose();
      rmSync(cwd, { recursive: true, force: true });
    }
  });
}

test("a repeated failed check guides a different repair without weakening the contract", async () => {
  const { cwd, config } = fixture();
  config.context.autoRepair = true;
  orderContract(cwd);
  writeFileSync(
    join(cwd, "verify.cjs"),
    "if (!require('node:fs').existsSync('order.json')) {console.error('Missing order. token=sample-only'); process.exitCode=1;}",
  );
  const provider = scripted([
    plan("start", donePlan),
    writeOrder("other", "other.json"),
    text("first"),
    text("ignored-preflight", ["before verification", "order.json"]),
    {
      ...text("failed", ["Repair 1 of 3"]),
      expect: {
        messageIncludes: ["Repair 1 of 3", "Missing order."],
        messageExcludes: ["sample-only"],
      },
    },
    {
      ...writeOrder("correct"),
      expect: {
        messageIncludes: ["Repair 2 of 3", "unchanged inputs"],
        messageExcludes: ["sample-only"],
      },
    },
    text("done"),
  ]);
  const loop = AgentLoop.initialize(
    cwd,
    config,
    provider,
    "Generate the order",
    interaction,
    options,
  );
  try {
    const outcome = await loop.run();
    assert.equal(outcome.status, "completed", JSON.stringify(outcome));
    assert.deepEqual(outcome.receipt?.delivery, { confirmed: ["order.json"], outstanding: [] });
    const events = loop.exportSessionTrace().events;
    const repairs = events.filter(e => e.type === "verification_repair_requested");
    assert.equal(repairs.length, 2);
    assert.match(JSON.stringify(repairs[1].payload), /"repeated":true/);
    assert.equal(events.filter(e => e.type === "verification_attempt").length, 3);
    provider.assertExhausted();
  } finally {
    await loop.dispose();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("a fresh task recalls an older project rule after reading the relevant file, before writing", async () => {
  const { cwd, config } = fixture();
  const file = "billingInvoice.json";
  writeFileSync(join(cwd, file), "42");
  orderContract(cwd);
  const rule = "Billing amounts must use integer cents";
  const provider = scripted([
    {
      id: "inspect",
      expect: { messageExcludes: [rule] },
      actions: [
        { type: "tool_call", name: "read_file", id: "inspect", arguments: { path: file } },
        { type: "done" },
      ],
    },
    {
      id: "adjust",
      expect: { messageIncludes: [rule] },
      actions: [
        {
          type: "tool_call",
          name: "write_file",
          id: "adjust",
          arguments: { path: file, content: "43" },
        },
        { type: "done" },
      ],
    },
    text("ready", [rule]),
    { ...text("next"), expect: { messageExcludes: [rule] } },
  ]);
  const previous = AgentLoop.initialize(
    cwd,
    config,
    provider,
    "Previous task",
    interaction,
    options,
  );
  try {
    previous.addProjectMemory(rule);
    for (let i = 0; i < 23; i++) previous.addProjectMemory("Other preference " + i);
  } finally {
    await previous.dispose();
  }
  const loop = AgentLoop.initialize(cwd, config, provider, "Adjust the sample", interaction, {
    ...options,
    allowedTools: [...options.allowedTools, "read_file"],
  });
  try {
    const result = await loop.run();
    assert.equal(result.status, "completed", JSON.stringify(result));
    assert.deepEqual(result.receipt?.modifiedFiles, [file]);
    loop.prepareUserTurn("Separate question");
    const next = await loop.run();
    assert.equal(next.status, "completed", JSON.stringify(next));
    assert.doesNotMatch(JSON.stringify(loop.getHistory()), /integer cents/);
    provider.assertExhausted();
  } finally {
    await loop.dispose();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("plans without named outputs earn limited follow-ups only after a verified edit and fewer open steps", () => {
  const review = (prev: Record<string, unknown> | undefined, steps: string[], files: string[]) =>
    nextPlanReview(prev, [], [], { steps, files });
  const first = review(undefined, ["one", "two", "three", "four"], [])!;
  assert.equal(review(first, ["two", "three", "four"], []), undefined);
  assert.equal(review(first, ["one", "two", "three", "four"], ["a"]), undefined);
  assert.equal(review(first, ["new"], ["a"]), undefined);
  const second = review(first, ["two", "three", "four"], ["a"])!;
  assert.ok(second);
  assert.equal(review(second, ["three", "four"], ["b"]), undefined);
  const third = review(second, ["three", "four"], ["a", "b"])!;
  assert.ok(third);
  assert.equal(review(third, ["four"], ["a", "b", "c"]), undefined);
});

// Windows holds the session database open until the loop has been disposed.
async function disposeProgressFixture(loop: AgentLoop, cwd: string) {
  try {
    await loop.dispose();
  } finally {
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5 });
  }
}

test("an incomplete delivery gets one preflight before spending a verification attempt", async t => {
  const { cwd, config } = fixture();
  orderContract(cwd);
  config.context.autoRepair = false;
  writeFileSync(
    join(cwd, "verify.cjs"),
    "require('node:assert/strict').equal(require('./invoice.json'),require('./order.json'))",
  );
  const provider = scripted([
    plan("promise", { ...donePlan, deliverables: ["order.json", "invoice.json"] }),
    writeOrder("order"),
    text("early"),
    {
      ...writeOrder("invoice", "invoice.json"),
      expect: { messageIncludes: ["invoice.json", "before verification"] },
    },
    text("done"),
  ]);
  const loop = AgentLoop.initialize(
    cwd,
    config,
    provider,
    "Generate both files",
    interaction,
    options,
  );
  t.after(() => disposeProgressFixture(loop, cwd));
  const result = await loop.run();
  assert.equal(result.status, "completed", JSON.stringify(result));
  assert.deepEqual(result.receipt?.delivery, {
    confirmed: ["order.json", "invoice.json"],
    outstanding: [],
  });
  const events = loop.exportSessionTrace().events;
  assert.equal(events.filter(e => e.type === "verification_attempt").length, 1);
  assert.equal(events.filter(e => e.type === "verification_repair_requested").length, 0);
  provider.assertExhausted();
});

test("file-only contracts keep configured project checks and repair the failing behavior", async t => {
  const { cwd, config } = fixture();
  orderContract(cwd);
  const hooks: string[] = [];
  const probe = { command: "node --version", timeoutMs: 5000, onFailure: "block" as const };
  config.hooks = { lifecycle: { verificationStart: [probe], verificationEnd: [probe] } };
  config.context.autoRepair = true;
  config.context.testCommands = ["npm test"];
  writeFileSync(
    join(cwd, ".cobun/verification.json"),
    JSON.stringify({ requiredFiles: ["order.json"] }),
  );
  writeFileSync(
    join(cwd, "package.json"),
    JSON.stringify({ scripts: { test: "node verify.cjs" } }),
  );
  writeFileSync(
    join(cwd, "verify.cjs"),
    "require('node:assert/strict').equal(require('./order.json'),43,'correct the quantity')",
  );
  const provider = scripted([
    writeOrder("initial"),
    text("early"),
    {
      id: "repair",
      expect: { messageIncludes: ["correct the quantity"] },
      actions: [
        {
          type: "tool_call",
          name: "write_file",
          id: "fix",
          arguments: { path: "order.json", content: "43" },
        },
        { type: "done" },
      ],
    },
    text("done"),
  ]);
  const loop = AgentLoop.initialize(
    cwd,
    config,
    provider,
    "Generate an order for 43",
    {
      ...interaction,
      showText: (s: string) => {
        if (s.includes("hook passed.")) hooks.push(s);
      },
    },
    options,
  );
  t.after(() => disposeProgressFixture(loop, cwd));
  const result = await loop.run();
  assert.equal(result.status, "completed", JSON.stringify(result));
  assert.equal(readFileSync(join(cwd, "order.json"), "utf8"), "43");
  assert.equal(result.receipt?.verification, "passed");
  const events = loop.exportSessionTrace().events.filter(e => e.type === "verification_attempt");
  assert.deepEqual(events.map(e => z.object({ success: z.boolean() }).parse(e.payload).success), [
    false,
    true,
  ]);
  assert.deepEqual(hooks.map(s => s.includes("verificationStart") ? "start" : "end"), [
    "start",
    "end",
    "start",
    "end",
  ]);
  provider.assertExhausted();
});

test("passing project tests cannot override missing contract files or a zero repair budget", async t => {
  const { cwd, config } = fixture();
  orderContract(cwd);
  config.context.autoRepair = true;
  config.context.testCommands = ["npm test"];
  config.context.maxRepairAttempts = 0;
  writeFileSync(
    join(cwd, "package.json"),
    JSON.stringify({ scripts: { test: "node verify.cjs" } }),
  );
  writeFileSync(
    join(cwd, ".cobun/verification.json"),
    JSON.stringify({ requiredFiles: ["invoice.json"] }),
  );
  const provider = scripted([writeOrder("initial"), text("done")]);
  const loop = AgentLoop.initialize(
    cwd,
    config,
    provider,
    "Deliver both files",
    interaction,
    options,
  );
  t.after(() => disposeProgressFixture(loop, cwd));
  const outcome = await loop.run();
  assert.equal(outcome.status, "failed");
  const events = loop.exportSessionTrace().events;
  assert.deepEqual(events.filter(e => e.type === "verification_attempt").map(e => e.payload), [{
    source: "contract",
    success: false,
  }]);
  assert.ok(!events.some(e => e.type === "verification_repair_requested"));
  provider.assertExhausted();
});
