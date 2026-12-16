import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { applyPermissionModePreset, DEFAULT_CONFIG } from "@cobun-oven/config";
import { IntegrationReview } from "./IntegrationReview.js";

function fixture(t: TestContext, contract: object, commands = true, mission?: string) {
  const root = mkdtempSync(join(tmpdir(), "cobun-review-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const cwd = join(root, "candidate");
  mkdirSync(join(root, ".cobun"));
  mkdirSync(join(cwd, ".cobun"), { recursive: true });
  const rules = join(root, ".cobun", "verification.json");
  writeFileSync(rules, JSON.stringify(contract));
  writeFileSync(join(cwd, ".cobun", "verification.json"), "{}");
  const config = structuredClone(DEFAULT_CONFIG);
  applyPermissionModePreset(config, "auto");
  config.security.trustProjectExecutables = true;
  config.tools.bash.enabled = true;
  const controller = new AbortController();
  const gate = new IntegrationReview(
    root,
    config,
    { askApproval: async () => true, showText: () => {}, showDiff: () => {} },
    controller.signal,
    commands,
  );
  gate.initialize(mission);
  writeFileSync(rules, "{}");
  return { cwd, gate, controller };
}

test("named missions require executable checks before dispatch", t => {
  assert.throws(() => fixture(t, { requiredFiles: ["x"] }, true, "demo"), /trusted executable/);
  assert.throws(
    () => fixture(t, { suites: { test: "node check.mjs" } }, false, "demo"),
    /trusted executable/,
  );
  assert.doesNotThrow(() => fixture(t, { suites: { test: "node check.mjs" } }, true, "demo"));
});

test("combined verification pins the caller's rules and sees files from earlier stages", async t => {
  const { cwd, gate } = fixture(t, {
    allowedModifiedFiles: ["new.txt"],
    requiredFiles: ["new.txt"],
  });
  writeFileSync(join(cwd, "new.txt"), "ok");
  const rejected = await gate.begin(cwd, ["ignored.txt", "new.txt"]);
  assert.ok(
    "error" in rejected && rejected.error?.includes("ignored.txt"),
    JSON.stringify(rejected),
  );
  const review = await gate.begin(cwd, ["new.txt"]);
  assert.ok("confirm" in review && review.confirm);
  assert.equal(await review.confirm(), undefined);
  writeFileSync(join(cwd, "new.txt"), "no");
  assert.match(await review.confirm() ?? "", /stale/);
});

test("approved child edits cannot pass a failing combined contract", async t => {
  const { cwd, gate } = fixture(t, { suites: { syntax: "node --check index.js" } });
  writeFileSync(join(cwd, "index.js"), "const = invalid");
  const invalid = await gate.begin(cwd, ["index.js"]);
  assert.ok("error" in invalid && invalid.error?.includes("syntax"), JSON.stringify(invalid));
  assert.ok("repairable" in invalid && invalid.repairable);
  writeFileSync(join(cwd, "index.js"), "const value = 42");
  const fixed = await gate.begin(cwd, ["index.js"]);
  assert.ok("confirm" in fixed && fixed.confirm, JSON.stringify(fixed));
});

test("candidate checks respect a profile without command access", async t => {
  const { cwd, gate } = fixture(t, { suites: { syntax: "node --version" } }, false);
  const answer = await gate.begin(cwd, []);
  assert.ok("repairable" in answer && !answer.repairable);
  assert.ok("error" in answer && answer.error?.includes("profile"), JSON.stringify(answer));
});

test("follow-up review repairs cannot remove the output or widen the original writer scopes", async t => {
  const { cwd, gate } = fixture(t, {});
  for (const change of [[], ["src/a.ts"], ["src/a.ts", "docs/b", "out.ts"]]) {
    const outcome = await gate.begin(cwd, change, [["src"], ["docs"]]);
    assert.ok("error" in outcome && outcome.error.includes("approved plan"));
  }
});
