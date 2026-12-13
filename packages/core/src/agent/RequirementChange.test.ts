import { test } from "node:test";
import assert from "node:assert/strict";
import { supportsReduction } from "./RequirementChange.js";

test("narrowing an output list does not supersede an unrelated instruction", () => {
  const before = { deliverables: ["订单.json", "汇总.json"], constraints: ["保留格式"] };
  const after = { ...before, deliverables: ["汇总.json"] };
  for (const line of [
    "只交付汇总。",
    "取消订单.json",
    "Skip 订单.json",
    "Please only deliver 汇总.json",
  ])
    assert.equal(supportsReduction(line, before, after), true, line);
  for (const line of [
    "进度如何？",
    "继续",
    "不要取消订单.json",
    "只交付汇总吗？",
    "skip 订单.json?",
    "Only deliver 汇总 and 订单",
  ])
    assert.equal(supportsReduction(line, before, after), false, line);
  assert.equal(supportsReduction("只交付汇总", before, { ...after, constraints: [] }), false);
  assert.equal(supportsReduction("去掉保留格式", before, { ...before, constraints: [] }), true);
  assert.equal(
    supportsReduction(
      "Only deliver draft",
      { deliverables: ["draft.md", "draft.json"] },
      { deliverables: ["draft.md"] },
    ),
    false,
  );
});

test("a file substitution keeps independent outputs and verification rules", () => {
  const before = { deliverables: ["draft.json", "index.md"], acceptance: ["schema"] };
  const after = { ...before, deliverables: ["orders.json", "index.md"] };
  for (const directive of [
    "请将 draft.json 改为 orders.json。",
    "Replace draft.json with orders.json",
    "Rename draft.json to orders.json",
  ]) {
    assert.ok(supportsReduction(directive, before, after));
    assert.ok(!supportsReduction(directive, before, { ...after, acceptance: [] }));
    assert.ok(!supportsReduction(directive, before, { ...after, deliverables: ["orders.json"] }));
    assert.ok(!supportsReduction("Do not " + directive, before, after));
  }
  assert.ok(
    !supportsReduction(
      "Skip schema",
      { constraints: ["schema"], acceptance: ["schema"] },
      { constraints: ["schema"] },
    ),
  );
});
