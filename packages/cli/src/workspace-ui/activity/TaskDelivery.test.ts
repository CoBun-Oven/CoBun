import { test } from "node:test";
import assert from "node:assert/strict";
import { taskDelivery } from "./TaskDelivery.js";
const idle = { task: { status: "ready" as const, reason: "" }, plan: { count: 0, completed: 0 } };
const en = (s: string) => s;
test("keeps ordinary replies quiet, exposes interruptions and never counts unknown checks as passed", () => {
  assert.deepEqual(taskDelivery(idle, false, en).items, []);
  assert.equal(taskDelivery(idle, true, en).items[0].destination, "activity");
  const view = taskDelivery(
    {
      ...idle,
      task: { ...idle.task, outcome: "interrupted" },
      review: {
        fileChanges: [{ path: "a" }, { path: "a" }],
        verification: [{}, { success: true }],
      },
    },
    false,
    en,
  );
  assert.deepEqual(view.items.map(item => item.label), [
    "Review activity",
    "Changed files · 1",
    "Check records · 2",
  ]);
});
test("counts distinct deliverables independently from edits and surfaces failed checks", () => {
  const record = { id: "receipt", createdAt: "now", path: "a" };
  const view = taskDelivery(
    {
      ...idle,
      review: {
        outputs: {
          media: [record],
          files: [{ ...record, deliverable: true }, { ...record, path: "b", deliverable: false }],
        },
        verification: [{ success: false }, { success: true }],
      },
    },
    false,
    en,
  );
  assert.deepEqual(view.items.map(item => item.label), ["Outputs · 1", "Failed checks · 1"]);
  assert.equal(view.items[1].attention, true);
});
