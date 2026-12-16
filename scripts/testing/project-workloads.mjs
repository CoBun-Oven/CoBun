import { routeId, routeSuite, replayRoutes, routeRevision } from "./project-routes.mjs";
import {
  catalogId,
  catalogSuite,
  replayCatalog,
  catalogRule,
  seedCatalogPreferences,
} from "./project-catalog.mjs";
import { inventoryId, inventorySuite, replayInventory } from "./project-inventory.mjs";
import {
  shippingId,
  shippingSuite,
  shippingReads,
  withShippingChange,
} from "./project-shipping.mjs";
import {
  ledgerId,
  ledgerSuite,
  ledgerReplay,
  ledgerFailure,
  ledgerCorrection,
} from "./project-ledger.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AgentLoop, Orchestrator, ScriptedModelProvider } from "@cobun-oven/core";
import { DEFAULT_CONFIG, applyPermissionModePreset } from "@cobun-oven/config";
import {
  buildSanitizedChildEnvironment,
  readBoundedRegularFile,
  resolveSafePath,
} from "@cobun-oven/shared";
import {
  evaluateAcceptanceSuite,
  loadAcceptanceSuite,
} from "../../packages/cli/src/commands/eval.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const invoice = "evals/fixtures/invoice-rounding/";
const batch = "evals/fixtures/api-migration/";
const resumeId = "resume-batch-migration";
const originalRule = "Legacy batch preference";
const revisedRule = "Preserve batch option defaults";
const corrections = ["Keep existing callers compatible", "Verify both pipeline and normalizer"];
const normalize = "export function normalizeRecords(records,options={}) {\n"
  + '  if(!Array.isArray(records)) throw new TypeError("Expected array");\n'
  + "  return records.map(record=>Object.fromEntries(Object.entries(record).map(([key,value])=>[\n"
  + "    options.lowercaseKeys ? key.toLowerCase() : key,\n"
  + '    typeof value==="string" && options.trim!==false ? value.trim() : value\n'
  + "  ])));\n}\n"
  + "export function normalizeRecord(record,trim=true){return normalizeRecords([record],{trim})[0];}\n";
const pipeline = 'import { normalizeRecords } from "./normalize.mjs";\n'
  + "export function processRecords(records, options){ return normalizeRecords(records, options); }\n";
const corrected = "export function calculateInvoiceTotal(lines, taxRate){\n"
  + "  const subtotal=lines.reduce((sum,line)=>sum+line.unitCents*line.quantity,0);\n"
  + "  return subtotal+Math.round(subtotal*taxRate);\n}\n";

function replay(task) {
  const steps = [];
  function step(action, messageIncludes = []) {
    steps.push({
      id: "step-" + steps.length,
      expect: { messageIncludes },
      actions: [action, { type: "done" }],
    });
  }
  function tool(name, args, expected) {
    step({ type: "tool_call", id: "call-" + steps.length, name, arguments: args }, expected);
  }
  const finish = () => step({ type: "text_delta", text: "Ready for verification." });
  if (task.mode === "multi")
    step({
      type: "text_delta",
      text: JSON.stringify({
        summary: "Migrate the coupled API and caller",
        tasks: [
          { id: "api", task: "Implement the new batch API", scopes: [batch + "normalize.mjs"] },
          {
            id: "caller",
            task: "Read the verified API and migrate processRecords",
            scopes: [batch + "pipeline.mjs"],
            dependsOn: ["api"],
          },
        ],
      }),
    });
  if (task.id === routeId) {
    replayRoutes(tool);
    steps[1].expect.messageExcludes = [routeRevision.before];
  } else if (task.id === catalogId) {
    replayCatalog(tool);
    steps[0].expect.messageExcludes = [catalogRule];
  } else if (task.id === inventoryId) replayInventory(tool, finish);
  else if (task.id === shippingId) {
    for (const path of shippingReads) tool("read_file", { path });
    tool("write_file", {
      path: "zones.json",
      content: '{"A":"standard","B":"remote","C":"remote"}',
    }, ["rate.freeAt", "standard", "9000"]);
    tool("write_file", {
      path: "rates.json",
      content: '{"standard":{"fee":350,"freeAt":4000},"remote":{"fee":850,"freeAt":7500}}',
    });
    tool("read_file", { path: "rates.json" }, ["read_file again"]);
    tool("write_file", {
      path: "rates.json",
      content: '{"standard":{"fee":350,"freeAt":4000},"remote":{"fee":875,"freeAt":7500}}',
    }, ["875"]);
  } else if (task.id === "repair-invoice-rounding") {
    const path = invoice + "invoice.mjs";
    tool("read_file", { path: invoice + "SPEC.md" });
    tool(
      "write_file",
      { path, content: "export function calculateInvoiceTotal(){ return 0; }\n" },
      ["Sum the"],
    );
    finish();
    tool("write_file", { path, content: corrected }, ["Verification Failed", "AssertionError"]);
  } else {
    tool("read_file", { path: batch + "SPEC.md" }, task.id === resumeId ? [originalRule] : []);
    tool("write_file", { path: batch + "normalize.mjs", content: normalize }, [
      "normalizeRecords(records, options)",
    ]);
    if (task.mode === "multi") {
      finish();
      tool("read_file", { path: batch + "normalize.mjs" }, ["Completed prerequisites", "api"]);
    }
    tool(
      "write_file",
      { path: batch + "pipeline.mjs", content: pipeline },
      task.mode === "multi"
        ? ["export function normalizeRecords(records,options={})"]
        : ["normalize.mjs"],
    );
    if (task.id === resumeId) {
      const { expect } = steps.at(-1);
      expect.messageIncludes.push(revisedRule, ...corrections);
      expect.messageExcludes = [originalRule];
    }
  }
  finish();
  if (task.mode === "multi") {
    // API migrations add a regression reviewer to the balanced team.
    for (let i = 0; i < 3; i++)
      step({ type: "text_delta", text: '{"verdict":"approved","feedback":""}' });
  }
  return new ScriptedModelProvider({ schemaVersion: 1, id: task.id, steps });
}

// Only the fixture's scoped tools are preapproved. Never grant run or spending extensions.
export const projectInteraction = Object.freeze({
  askApproval: async () => false,
  askToolApproval: async () => true,
  reviewFileChange: async () => true,
  showText: () => {},
  showDiff: () => {},
});

async function execute(cwd, task, live) {
  const interaction = projectInteraction;
  const ledger = task.id === ledgerId;
  const revision = task.id === routeId
    ? routeRevision
    : task.id === resumeId && !live
    ? { before: originalRule, after: revisedRule, corrections }
    : undefined;
  const pauseAfter = task.id === routeId ? 1 : ledger || revision ? 2 : 0;
  const provider = live
    ? await (await import("./project-live.mjs")).fixtureProvider(task.id, task.model)
    : ledger
    ? new ScriptedModelProvider(ledgerReplay())
    : replay(task);
  const config = structuredClone(DEFAULT_CONFIG);
  config.tools.mcp.enabled = false;
  config.mcpServers = {};
  config.hooks = {};
  config.autoCommit = false;
  config.context.autoCompact = false;
  config.context.autoRepair = true;
  config.security.trustProjectExecutables = true;
  config.agent.maxIterations = pauseAfter || task.limits.maxAttempts;
  config.budgetLimit = task.limits.maxCostUsd ?? 1;
  config.managedPolicy = { ...config.managedPolicy, maxBudgetUsd: config.budgetLimit };
  if (live && provider.id === "oauth-openrouter") {
    config.pricing[task.model] = { inputCostPer1M: 0, outputCostPer1M: 0 };
  }
  if (!live) {
    config.provider.default = provider.id;
    config.providers[provider.id] = { type: provider.type, baseUrl: "https://example.invalid" };
  }
  applyPermissionModePreset(config, "auto");
  if (task.mode === "multi") {
    config.context.testCommands = [
      "node --check " + batch + "normalize.mjs",
      "node --check " + batch + "pipeline.mjs",
    ];
    for (const role of ["planner", "coder", "reviewer"]) config.models[role] = task.model;
    const outcome = await new Orchestrator(cwd, config, provider, task.prompt, interaction).run();
    if (outcome.status === "completed") provider.assertExhausted();
    return outcome;
  }
  const options = {
    disableStatusBar: true,
    disableMcp: true,
    nonInteractive: true,
    allowedTools: live
      ? [...(await import("./project-live.mjs")).fixtureSchemas(task.id).keys()]
      : ledger
      ? ["update_plan", "write_file"]
      : task.id === catalogId
      ? ["read_file", "edit_file"]
      : ["read_file", "write_file"],
    modelOverride: task.model,
  };
  const runtime = task.id === shippingId ? withShippingChange(cwd, provider) : provider;
  let loop = AgentLoop.initialize(
    cwd,
    config,
    runtime,
    task.prompt,
    interaction,
    ledger ? { ...options, stageOutputs: ["ledger.json"] } : options,
  );
  try {
    if (task.id === catalogId) seedCatalogPreferences(loop);
    let boundPlan;
    if (pauseAfter) {
      const rule = revision ? loop.addProjectMemory(revision.before) : undefined;
      const pause = await loop.run();
      if (pause.status === "failed") return pause;
      if (pause.reason !== "iteration_limit")
        return {
          ...pause,
          status: "failed",
          error: { code: "verification_failed", message: "Task did not pause for recovery." },
        };
      if (rule) {
        assert.ok(loop.editProjectMemory(rule.id, revision.after, revision.before));
        for (const text of revision.corrections)
          loop.enqueueUserInput(text, { mode: "steer", source: "terminal" });
      }
      if (ledger) {
        assert.deepEqual(
          pause.receipt?.modifiedFiles,
          ["ledger.json"],
          "Expected only the ledger before the pause",
        );
        loop.enqueueUserInput(ledgerCorrection, { mode: "steer", source: "terminal" });
      }
      boundPlan = loop.getTaskPlan();
      const sessionId = loop.getSessionId();
      const resumeInstructionId = loop.sessionManager.getRunJournal()?.instructionId;
      assert.ok(resumeInstructionId);
      await loop.dispose();
      config.agent.maxIterations = task.limits.maxAttempts - pause.attempts;
      loop = AgentLoop.initialize(cwd, config, provider, "", interaction, {
        ...options,
        ...(ledger ? { stageOutputs: ["totals.json"] } : {}),
        sessionId,
        resumeInstructionId,
        continueSavedTask: true,
      });
      assert.equal(loop.getSessionId(), sessionId);
    }
    const outcome = await loop.run();
    if (ledger && outcome.status === "completed") {
      const message = ledgerFailure(boundPlan, loop.exportSessionTrace(), outcome.receipt);
      if (message)
        return { ...outcome, status: "failed", error: { code: "verification_failed", message } };
    }
    if (!live) {
      if (outcome.status !== "completed")
        throw outcome.error ?? Error("Replay ended early: " + outcome.reason);
      if (revision) {
        const history = JSON.stringify(loop.getHistory());
        for (const rule of [revision.before, revision.after]) assert.ok(!history.includes(rule));
      }
      provider.assertExhausted();
    }
    return outcome;
  } finally {
    await loop.dispose();
  }
}

function materialize(cwd, file, contents) {
  const target = resolveSafePath(cwd, file);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, contents, { flag: "wx" });
}

function copyFixture(cwd, from, to = from) {
  const contents = readBoundedRegularFile(resolveSafePath(root, from), 65536, {
    allowSymbolicLink: false,
  });
  assert.ok(contents);
  materialize(cwd, to, contents);
}

function offlineSuite(cwd) {
  const source = loadAcceptanceSuite(root, "evals/deepseek-v4.yaml");
  const tasks = [];
  for (const [id, dir, files] of [
    ["repair-invoice-rounding", invoice, ["invoice.mjs"]],
    ["migrate-batch-normalization-api", batch, ["normalize.mjs", "pipeline.mjs"]],
  ]) {
    const task = source.tasks.find(t => t.id === id);
    assert.equal(task?.verification.length, 1);
    assert.equal(task.verification[0].command, "node " + dir + "verify.mjs");
    for (const name of [...files, "verify.mjs", "SPEC.md"]) {
      const path = dir + name;
      copyFixture(cwd, path);
    }
    const before = spawnSync(process.execPath, [dir + "verify.mjs"], {
      cwd,
      env: buildSanitizedChildEnvironment({ mode: "minimal" }),
      timeout: 10000,
      encoding: "utf8",
    });
    assert.equal(before.status, 1, "The unmodified fixture must fail verification.");
    assert.match(before.stderr, dir === invoice ? /AssertionError/ : /normalizeRecords/);
    tasks.push(task);
  }
  const extra = ["compat.mjs", "profiles.json"].map(name => batch + name);
  for (const file of extra) copyFixture(cwd, file);
  const multi = {
    ...tasks[1],
    prompt: tasks[1].prompt
      + " Preserve normalizeRecord(record, trim = true) for old clients."
      + " Support both profiles in profiles.json. Leave compat.mjs and profiles.json untouched.",
    forbiddenChangedFiles: [...tasks[1].forbiddenChangedFiles, ...extra],
    verification: [{ ...tasks[1].verification[0], command: "node " + extra[0] }],
  };
  tasks[1] = { ...multi, mode: "single", id: "single-batch-migration" };
  tasks.push({ ...tasks[1], id: resumeId }, multi);
  return {
    schemaVersion: 1,
    name: "CoBun project replays",
    metadata: { version: "5", fixturePaths: [invoice, batch] },
    tasks,
    defaultLimits: { ...source.defaultLimits, maxAttempts: 8, maxToolFailures: 0 },
  };
}

async function projectSuite(cwd, id, live) {
  const write = (file, text) => materialize(cwd, file, text);
  switch (id) {
    case routeId:
      return routeSuite(write, live);
    case catalogId:
      return catalogSuite(write, live);
    case shippingId:
      return shippingSuite(write, live);
    case inventoryId:
      return inventorySuite(
        name => copyFixture(cwd, "evals/fixtures/inventory/" + name, name),
        live,
      );
    case ledgerId:
      return ledgerSuite(cwd, live);
    default:
      return live ? (await import("./project-live.mjs")).orderSuite(cwd, id) : offlineSuite(cwd);
  }
}

/** Exercise real file tools, independent project checks and session recovery in a disposable repository. */
export async function evaluateProjects(
  reportRoot,
  { flash = false, muse = false, observeWorkspace, ...options } = {},
) {
  if (muse && flash) throw Error("Select one live evaluation model.");
  const live = muse || flash;
  const model = muse
    ? (await import("./project-live.mjs")).museModel
    : flash
    ? "deepseek-flash"
    : "offline-replay";
  const cwd = mkdtempSync(join(tmpdir(), "cobun-project-eval-"));
  try {
    const suite = await projectSuite(cwd, options.task, live);
    materialize(cwd, "suite.json", JSON.stringify(suite));
    materialize(cwd, ".gitignore", ".cobun/\n");
    const env = buildSanitizedChildEnvironment({ mode: "minimal" });
    const git = (...args) => execFileSync("git", args, { cwd, env, stdio: "pipe", timeout: 15000 });
    git("init", "-q");
    // Worktree snapshots are verified byte for byte, including line endings.
    git("config", "core.autocrlf", "false");
    git("add", "-A");
    git(
      "-c",
      "user.name=CoBun Eval",
      "-c",
      "user.email=eval@cobun.local",
      "commit",
      "--no-verify",
      "--no-gpg-sign",
      "-qm",
      "evaluation fixtures",
    );
    return await evaluateAcceptanceSuite(
      cwd,
      loadAcceptanceSuite(cwd, "suite.json"),
      {
        ...options,
        allowCommands: true,
        provider: muse ? "oauth-openrouter" : flash ? "deepseek" : "scripted-provider",
        model,
      },
      async (path, task) => {
        const outcome = await execute(path, task, live);
        observeWorkspace?.(path, task.id);
        return outcome;
      },
      reportRoot,
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5 });
  }
}
