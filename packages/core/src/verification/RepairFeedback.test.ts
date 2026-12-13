import { test } from "node:test";
import assert from "node:assert/strict";
import { compactHistoryMessages } from "../agent/compaction/HistoryCompaction.js";
import { buildRepairFeedback } from "./RepairFeedback.js";
import { countRepairAttemptsForCurrentTask } from "./RepairBudget.js";
import { MessageBuilder, projectInterruptedReplies } from "../agent/MessageBuilder.js";

const failure = {
  source: "project" as const,
  diagnostics: "AssertionError: expected 42\ntoken=never-disclose\n" + "details\n".repeat(1500),
  command: "node verify.cjs --password=never-disclose",
  snapshot: { digest: "one" },
  modifiedFiles: ["order.json"],
  attempt: 1,
  limit: 3,
};

test("identical diagnostics get a short targeted reminder while private evidence stays local", () => {
  const root = MessageBuilder.userTurn("Generate the order", []);
  const first = buildRepairFeedback([root], failure);
  assert.equal(first.summary.repeated, false);
  const history = [root, first.message];
  const next = buildRepairFeedback(history, { ...failure, attempt: 2 });
  assert.equal(next.summary.unchanged, true);
  assert.equal(next.summary.repeated, true);
  const brief = JSON.stringify(next.message.content);
  assert.match(brief, /unchanged inputs/);
  assert.match(brief, /AssertionError/);
  assert.match(brief, /Repair 2 of 3/);
  assert.ok(brief.length < 2500);
  assert.doesNotMatch(JSON.stringify([first, next]), /never-disclose/);
  assert.doesNotMatch(
    JSON.stringify(projectInterruptedReplies(history)),
    /repairWorkspace|repairFailure/,
  );
  assert.equal(countRepairAttemptsForCurrentTask([...history, next.message]), 2);
  assert.equal(first.message.metadata?.repairWorkspace, "one");
});

test("diagnostic comparison distinguishes changed inputs, corrected tasks and unknown snapshots", () => {
  const first = buildRepairFeedback([], failure);
  const changed = buildRepairFeedback([first.message], { ...failure, snapshot: { digest: "two" } });
  assert.equal(changed.summary.unchanged, false);
  assert.match(JSON.stringify(changed.message.content), /Reconsider/);
  assert.equal(
    buildRepairFeedback([first.message], { ...failure, source: "contract" }).summary.repeated,
    false,
  );
  assert.equal(
    buildRepairFeedback([first.message], { ...failure, snapshot: { error: "unavailable" } }).summary
      .unchanged,
    undefined,
  );
  for (const kind of ["mid_turn_interjection", "new_request"]) {
    const steer = MessageBuilder.userTurn("Try again", [], { kind });
    assert.equal(buildRepairFeedback([first.message, steer], failure).summary.repeated, false);
  }
});

test("recognizes alternating failures and the latest archived failure", () => {
  const root = MessageBuilder.userTurn("Fix two checks", []);
  const a = buildRepairFeedback([root], failure);
  const b = buildRepairFeedback([root, a.message], {
    ...failure,
    diagnostics: "Other test failed",
  });
  const recurring = buildRepairFeedback([root, a.message, b.message], failure);
  assert.equal(recurring.summary.repeated, true);
  assert.match(JSON.stringify(recurring.message.content), /Verify both/);
  assert.equal(
    buildRepairFeedback([{ ...root, metadata: a.message.metadata }], failure).summary.unchanged,
    true,
  );
});

test("runner timings may vary across attempts without hiding changed assertions or performance failures", () => {
  const report = (time: number, actual = 41) => ({
    ...failure,
    diagnostics: [
      "TAP version 13",
      "not ok 1 - invoice",
      "  ---",
      "  duration_ms: " + time,
      "  error: expected 42",
      "  actual: " + actual,
      "  ...",
      "# duration_ms " + time,
    ].join("\n"),
  });
  const history = [buildRepairFeedback([], report(1.4)).message];
  const second = buildRepairFeedback(history, report(9.5));
  assert.equal(second.summary.repeated, true);
  assert.match(JSON.stringify(second.message.content), /duration_ms: 9.5/);
  assert.equal(buildRepairFeedback(history, report(9.5, 40)).summary.repeated, false);
  const slow = (ms: number) => ({ ...failure, diagnostics: "Latency failed: actual " + ms + "ms" });
  assert.equal(
    buildRepairFeedback([buildRepairFeedback([], slow(240)).message], slow(300)).summary.repeated,
    false,
  );
});

test("compaction preserves recurring checks across intervening faults without crossing a correction", () => {
  const root = MessageBuilder.userTurn("Check both", []);
  let history = [root];
  for (const diagnostics of ["A failed", "B failed"]) {
    const feedback = buildRepairFeedback(history, { ...failure, diagnostics });
    const filler = Array.from({ length: 10 }, (_, i) => ({
      ...root,
      id: diagnostics + i,
      role: "assistant" as const,
      content: [{ type: "text" as const, text: "output ".repeat(600) }],
    }));
    history = compactHistoryMessages([...history, feedback.message, ...filler], {
      mode: "manual",
      compactAtTokens: 512,
      targetHistoryTokens: 512,
    }).history;
    assert.ok(!history.some(m => m.id === feedback.message.id));
  }
  assert.equal(countRepairAttemptsForCurrentTask(history), 2);
  const evidence = { ...failure, diagnostics: "A failed", attempt: 3 };
  const recurring = buildRepairFeedback(history, evidence);
  assert.equal(recurring.summary.repeated, true);
  assert.match(JSON.stringify(recurring.message.content), /Verify both/);
  assert.doesNotMatch(
    JSON.stringify(projectInterruptedReplies(history)),
    /repairTrail|repairFailure/,
  );
  const steer = MessageBuilder.userTurn("Now replace the check", [], {
    kind: "mid_turn_interjection",
  });
  assert.equal(buildRepairFeedback([...history, steer], evidence).summary.repeated, false);
  assert.equal(countRepairAttemptsForCurrentTask([...history, steer]), 2);
});
