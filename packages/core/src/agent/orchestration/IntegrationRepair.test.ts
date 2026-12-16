import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyPermissionModePreset, DEFAULT_CONFIG } from "@cobun-oven/config";
import { AgentRunStore } from "@cobun-oven/session";
import { ScriptedModelProvider } from "../../evaluation/ScriptedModelProvider.js";
import { VerificationWorkspace } from "../../verification/VerificationWorkspace.js";
import { ProjectMemoryStore } from "../../memory/ProjectMemoryStore.js";
import { Orchestrator } from "./Orchestrator.js";

for (const restart of [false, true, "mission"])
  test(
    restart === "mission"
      ? "replans an invalid mission once, carries both costs over restart and rejects drift and duplicate delivery"
      : restart
      ? "resumes verified stages in another process without repaying previous roles"
      : "repairs an incompatible pair once before review without replaying either writer",
    {
      timeout: 60000,
    },
    async t => {
      const cwd = mkdtempSync(join(tmpdir(), "cobun-integrated-"));
      t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 5 }));
      const git = (...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" });
      const write = (name: string, text: string) => writeFileSync(join(cwd, name), text);
      git("init", "-q");
      if (restart === "mission") git("config", "core.autocrlf", "true");
      git("config", "user.name", "Test");
      git("config", "user.email", "test@example.invalid");
      write(".gitignore", ".cobun/\n");
      write("api.mjs", "export const rate=0;");
      write("client.mjs", 'import {rate} from "./api.mjs"; export const total=rate;');
      write("verify.mjs", 'import {total} from "./client.mjs"; if(total!==42) process.exitCode=1;');
      git("add", "-A");
      git("commit", "--no-verify", "--no-gpg-sign", "-qm", "base");
      mkdirSync(join(cwd, ".cobun"));
      write(
        ".cobun/verification.json",
        JSON.stringify({ suites: { combined: "node verify.mjs" } }),
      );
      const steps: unknown[] = [];
      function step(action: object, messageIncludes: string[] = []) {
        steps.push({
          id: "step-" + steps.length,
          expect: { messageIncludes },
          actions: [action, { type: "usage", inputTokens: 50, outputTokens: 20 }, { type: "done" }],
        });
      }
      const text = (value: string) => step({ type: "text_delta", text: value });
      const edit = (path: string, content: string, expected: string[] = []) => {
        step(
          { type: "tool_call", id: "read-" + steps.length, name: "read_file", arguments: { path } },
          expected,
        );
        step({
          type: "tool_call",
          id: "edit-" + steps.length,
          name: "write_file",
          arguments: { path, content },
        });
        text("Ready for verification.");
      };
      const replan = restart === "mission";
      if (replan)
        text(
          '{"summary":"bad","tasks":[{"id":"api","task":"invalid","scopes":["api.mjs"],"dependsOn":["missing"]}]}',
        );
      const firstStageTurns = replan ? 5 : 4;
      text(JSON.stringify({
        summary: "Migrate a client",
        tasks: [
          { id: "api", task: "set the rate", scopes: ["api.mjs"] },
          { id: "client", task: "compute the total", scopes: ["client.mjs"], dependsOn: ["api"] },
        ],
      }));
      edit("api.mjs", "export const rate=6;");
      edit("client.mjs", 'import {rate} from "./api.mjs"; export const total=rate*8;');
      edit("client.mjs", 'import {rate} from "./api.mjs"; export const total=rate*7;', [
        "combined",
        "Review diagnostics",
      ]);
      text('{"verdict":"approved","feedback":""}');
      const scenario = { schemaVersion: 1, id: "integration-repair", steps };
      const provider = new ScriptedModelProvider({
        ...scenario,
        steps: restart ? steps.slice(firstStageTurns) : steps,
      });
      const config = structuredClone(DEFAULT_CONFIG);
      applyPermissionModePreset(config, "auto");
      config.provider.default = provider.id;
      config.providers[provider.id] = { type: provider.type, baseUrl: "https://example.invalid" };
      config.agent.teamPreset = "fast";
      config.agent.maxReviewAttempts = 2;
      config.context.autoRepair = true;
      config.context.testCommands = ["node --check api.mjs", "node --check client.mjs"];
      config.security.trustProjectExecutables = true;
      config.tools.bash.timeoutMs = 15000;
      config.models.coder = config.models.reviewer = config.models.planner = "fixture";
      config.pricing.fixture = { inputCostPer1M: 1, outputCostPer1M: 1 };
      const task = "Migrate the API and client. Keep total 42.";
      const invocation = {
        modelOverride: "fixture",
        disallowedTools: ["grep"],
        extraRules: ["Retain the API."],
      };
      config.models.reviewer = "unused";
      const create = (prompt = task, policy = invocation) =>
        new Orchestrator(
          cwd,
          config,
          provider,
          prompt,
          {
            askApproval: async () => false,
            askToolApproval: async () => true,
            showText: () => {},
            showDiff: () => {},
          },
          undefined,
          policy,
        );
      let resumeRunId: string | undefined;
      if (restart) {
        const loader = new URL("../../../../../scripts/testing/register.mjs", import.meta.url).href;
        const input = JSON.stringify({
          config,
          mission: restart === "mission" ? "订单" : undefined,
          scenario: { ...scenario, steps: steps.slice(0, firstStageTurns) },
          task,
          invocation,
        });
        write("unrelated.txt", "user changes");
        execFileSync(process.execPath, [
          "--import",
          loader,
          "--input-type=module",
          "-e",
          `
      import {readFileSync} from "node:fs";
      import {Orchestrator,ScriptedModelProvider} from "@cobun-oven/core";
      const {config,scenario,task,invocation,mission}=JSON.parse(readFileSync(0,"utf8"));
      const provider=new ScriptedModelProvider(scenario);
      const outcome=await new Orchestrator(process.cwd(),config,provider,task,
        {askApproval:async()=>false,askToolApproval:async()=>true,showText:()=>{},showDiff:()=>{}},
        undefined,invocation).run({pauseAfterStage:1,mission});
      if(outcome.status!=="aborted" || !outcome.message.includes("Paused after")) throw Error(JSON.stringify(outcome));
      provider.assertExhausted();
    `,
        ], { cwd, input, timeout: 30000 });
        const store = new AgentRunStore(cwd);
        const [run] = store.listRuns();
        resumeRunId = run.id;
        assert.equal(run.handoff?.completedStages, 1);
        assert.equal(run.usage?.totalInputTokens, firstStageTurns * 50);
        assert.equal(readFileSync(join(cwd, "api.mjs"), "utf8"), "export const rate=0;");
        assert.equal((await create("another task").run({ resumeRunId })).status, "failed");
        assert.equal(
          (await create(task, { ...invocation, disallowedTools: [] }).run({ resumeRunId })).status,
          "failed",
        );
        write("unrelated.txt", "changed again");
        assert.equal((await create().run({ resumeRunId })).status, "failed");
        write("unrelated.txt", "user changes");
        assert.deepEqual(store.getRun(run.id), run);
        assert.equal(provider.requests.length, 0);
      }
      const options = restart === "mission" ? { mission: "订单" } : { resumeRunId };
      if (restart === "mission") {
        assert.equal((await create("different").run(options)).status, "failed");
        const memory = new ProjectMemoryStore(cwd);
        memory.set("decision", "api", "Do not modify the API");
        assert.equal((await create().run(options)).status, "failed");
        memory.clear();
        assert.equal(provider.requests.length, 0);
      }
      const outcome = await create().run(options);
      assert.equal(outcome.status, "completed", JSON.stringify(outcome));
      assert.equal(outcome.teamDelivery?.integrationChecks, true);
      assert.deepEqual([...(outcome.teamDelivery?.files ?? [])].sort(), ["api.mjs", "client.mjs"]);
      provider.assertExhausted();
      assert.match(readFileSync(join(cwd, "client.mjs"), "utf8"), /rate\*7/);
      const [run] = new AgentRunStore(cwd).listRuns();
      assert.deepEqual(run.agents.map(agent => agent.role), [
        "planner",
        ...(replan ? ["planner:retry"] : []),
        "writer:api",
        "writer:client",
        "coder:2",
        "reviewer:correctness",
      ]);
      assert.deepEqual(run.agents.at(-2)?.access.scopes, ["api.mjs", "client.mjs"]);
      assert.equal(run.usage?.pendingCostEstimate, 0);
      assert.equal(run.usage?.totalInputTokens, steps.length * 50);
      assert.ok(
        run.agents.every(agent =>
          agent.model === "fixture" && !agent.allowedTools?.includes("grep")
        ),
      );
      assert.equal(run.handoff, undefined);
      if (restart) {
        assert.equal(run.id, resumeRunId);
        if (restart === "mission") {
          const workspace = new VerificationWorkspace();
          const snapshot = await workspace.capture(cwd, []);
          assert.ok("digest" in snapshot);
          assert.deepEqual(run.delivery, { digest: snapshot.digest, attempts: 2, changedFiles: 2 });
          assert.equal(new ProjectMemoryStore(cwd).needsRegressionReview(["api.mjs"]), true);
          assert.ok(run.agents[1].budgetUsd < run.agents[0].budgetUsd);
          assert.equal(run.agents[1].access.mode, "read");
          assert.equal((await create().run(options)).status, "failed");
          assert.equal(new AgentRunStore(cwd).listRuns().length, 1);
          provider.assertExhausted();
        }
        assert.equal(readFileSync(join(cwd, "unrelated.txt"), "utf8"), "user changes");
        assert.equal((await create().run({ resumeRunId })).status, "failed");
        assert.equal(new AgentRunStore(cwd).listRuns().length, 1);
      }
    },
  );
