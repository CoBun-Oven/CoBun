import { it } from "node:test";
import { equal, deepEqual, throws } from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigLoader, CredentialsManager } from "./index.js";

function workspace(t: import("node:test").TestContext) {
  const homeDir = mkdtempSync(join(tmpdir(), "cobun-runtime-config-"));
  t.after(() => rmSync(homeDir, { recursive: true, force: true }));
  const credentialsManager = new CredentialsManager({
    cobunDir: join(homeDir, ".cobun"),
    platform: "linux",
    fallbackKey: Buffer.alloc(32, 2),
  });
  const env: NodeJS.ProcessEnv = {};
  const load = (overrides?: unknown) =>
    ConfigLoader.loadSync(homeDir, overrides, { homeDir, env, credentialsManager });
  return { homeDir, credentialsManager, env, load };
}

it("keeps credentials outside snapshots and resolves each rotation against the supplied host", t => {
  const { credentialsManager, env, load } = workspace(t);
  env.OPENAI_API_KEY = "fixture-one";
  const config = load({ providers: { anthropic: { apiKey: "fixture-inline" } } });
  const provider = config.providers.openai;
  equal(provider.apiKey, "fixture-one");
  equal(config.providers.anthropic.apiKey, "fixture-inline");
  equal(JSON.stringify(config).includes("fixture-"), false);
  equal(structuredClone(config).providers.openai.apiKey, undefined);
  env.OPENAI_API_KEY = "fixture-two";
  equal(provider.apiKey, "fixture-two");
  delete env.OPENAI_API_KEY;
  equal(provider.apiKey, undefined);
  credentialsManager.storeSecret("OPENAI_API_KEY", "fixture-three");
  equal(provider.apiKey, "fixture-three");
  credentialsManager.deleteSecret("OPENAI_API_KEY");
  equal(provider.apiKey, undefined);
});

it("respects custom credential slots and targets gateway overrides at the selected provider", t => {
  const { env, load } = workspace(t);
  env.DEEPSEEK_API_KEY = "fixture-other";
  env.COBUN_PROVIDER_TOTAL_TIMEOUT_MS = "120000";
  env.COBUN_PROVIDER_REQUEST_TIMEOUT_MS = "25000";
  env.COBUN_PROVIDER_MAX_RETRIES = "2";
  const config = load({
    provider: { default: "openai" },
    providers: { deepseek: { apiKeyEnv: "CUSTOM_SLOT" }, openai: { maxRetries: 1 } },
  });
  equal(config.providers.deepseek.apiKey, undefined);
  equal(config.providers.openai.requestTimeoutMs, 25000);
  equal(config.providers.openai.totalTimeoutMs, 120000);
  equal(config.providers.openai.maxRetries, 1);
  equal(config.providers.deepseek.requestTimeoutMs, 45000);
});

it("fails closed for a missing explicit policy or required signature", t => {
  const { env, homeDir, load } = workspace(t);
  env.COBUN_MANAGED_POLICY = join(homeDir, "missing.yaml");
  throws(() => load(), /Managed policy/);
  delete env.COBUN_MANAGED_POLICY;
  env.COBUN_MANAGED_POLICY_REQUIRE_SIGNATURE = "true";
  throws(() => load(), /Managed policy/);
});

it("untrusted project settings may only add disabled skills", t => {
  const { homeDir, load } = workspace(t);
  mkdirSync(join(homeDir, ".cobun"), { recursive: true });
  writeFileSync(
    join(homeDir, ".cobun", "config.yaml"),
    "skills:\n  disabled: [previous]\ncontext:\n  autoCodebaseRetrieval: false\n  ignore: [private]\n",
  );
  const before = load();
  writeFileSync(
    join(homeDir, "cobun.config.yaml"),
    "skills:\n  disabled: [extra, extra]\ncontext:\n  ignore: [cache]\n  autoCodebaseRetrieval: true\n",
  );
  deepEqual(load().context.ignore, ["private", "cache"]);
  equal(load().context.autoCodebaseRetrieval, false);
  deepEqual(load().skills.disabled, [...before.skills.disabled, "extra"]);
});

it("validates configured trust roots before activating an administrator policy", t => {
  const { homeDir, env, load } = workspace(t);
  const policy = join(homeDir, "managed.yaml");
  const roots = join(homeDir, "trust.json");
  writeFileSync(policy, "schemaVersion: 1\nmaxBudgetUsd: 2\nprotectedPaths: [private]\n");
  env.COBUN_MANAGED_POLICY = policy;
  env.COBUN_MANAGED_POLICY_TRUST_ROOTS_FILE = roots;
  throws(() => load(), /Managed policy/);
  writeFileSync(roots, "fixture-sensitive");
  throws(
    () => load(),
    error => error instanceof Error && !error.message.includes("fixture-sensitive"),
  );
  writeFileSync(roots, "{}");
  const config = load({ budgetLimit: 10 });
  equal(config.budgetLimit, 2);
  equal(config.managedPolicy?.maxBudgetUsd, 2);
  deepEqual(config.managedPolicy?.protectedPaths, ["private"]);
});

it("applies project restrictions without permitting broader agent or tool settings", t => {
  const { homeDir, load } = workspace(t);
  writeFileSync(
    join(homeDir, "cobun.config.yaml"),
    JSON.stringify({
      agent: { maxIterations: 2 },
      agents: { enabled: false, maxProfiles: 1, directories: [".agents/agents", "../external"] },
      tools: {
        bash: { enabled: false, sandbox: "required", network: "deny", timeoutMs: 10000 },
        webSearch: { enabled: false },
      },
      permissions: { mode: "strict", allowRead: false, protectedPaths: ["private"] },
      skills: { enabled: false, activation: "explicit", maxActive: 1 },
    }),
  );
  const config = load();
  equal(config.agent.maxIterations, 2);
  equal(config.agents.enabled, false);
  deepEqual(config.agents.directories, [".agents/agents"]);
  equal(config.tools.bash.enabled, false);
  equal(config.tools.bash.network, "deny");
  equal(config.tools.webSearch.enabled, false);
  equal(config.permissions.mode, "strict");
  equal(config.permissions.allowRead, false);
  equal(config.permissions.protectedPaths.includes("private"), true);
  equal(config.skills.enabled, false);
});
