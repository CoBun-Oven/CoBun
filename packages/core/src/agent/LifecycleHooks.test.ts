import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { DEFAULT_CONFIG, ConfigSchema, applyPermissionModePreset } from "@cobun-oven/config";
import {
  buildLifecycleHookEnvironment,
  executeLifecycleHooks,
  matchesLifecycleHook,
  resolveLifecycleHookSandboxMode,
  selectLifecycleHooks,
} from "./LifecycleHooks.js";

describe("LifecycleHooks", () => {
  it("keeps extension isolation independent from unrestricted Full Access", () => {
    const config = ConfigSchema.parse({});
    applyPermissionModePreset(config, "auto");

    expect(resolveLifecycleHookSandboxMode(undefined, config)).toBe("off");
    expect(
      resolveLifecycleHookSandboxMode(
        { id: "trusted-extension", root: process.cwd() },
        config,
      ),
    ).toBe("required");
  });

  it("selects typed hooks by a safe glob matcher", () => {
    const config = ConfigSchema.parse({
      ...DEFAULT_CONFIG,
      hooks: {
        lifecycle: {
          preToolUse: [
            { command: "node validate.mjs", matcher: "write_*" },
            { command: "node ignore.mjs", matcher: "bash" },
          ],
        },
      },
    });
    const selected = selectLifecycleHooks(config.hooks, "preToolUse", {
      sessionId: "session-1",
      toolName: "write_file",
    });
    expect(selected.map((hook) => hook.command)).toEqual(["node validate.mjs"]);
    expect(
      matchesLifecycleHook("write_?ile", "preToolUse", {
        sessionId: "session-1",
        toolName: "write_file",
      }),
    ).toBe(true);
  });

  it("keeps legacy edit hooks blocking and scoped to write tools", () => {
    const hooks = {
      preEdit: "node legacy-pre.mjs",
      postEdit: "node legacy-post.mjs",
    };
    expect(
      selectLifecycleHooks(hooks, "preToolUse", {
        sessionId: "session-1",
        toolName: "edit_file",
        filePath: "src/index.ts",
      }),
    ).toMatchObject([
      { command: "node legacy-pre.mjs", onFailure: "block", legacy: true },
    ]);
    expect(
      selectLifecycleHooks(hooks, "preToolUse", {
        sessionId: "session-1",
        toolName: "bash",
      }),
    ).toEqual([]);
  });

  it("exports bounded redacted metadata without raw prompts or arguments", () => {
    const environment = buildLifecycleHookEnvironment("promptSubmit", {
      sessionId: "session-1",
      promptLength: 42,
      status: "API_KEY=secret-value",
    });
    expect(environment.COBUN_HOOK_EVENT).toBe("promptSubmit");
    expect(environment.COBUN_HOOK_PAYLOAD).toContain("promptLength");
    expect(environment.COBUN_HOOK_PAYLOAD).not.toContain("secret-value");
  });

  it("enforces deterministic exitCode 2 / JSON decision blocking even when onFailure is warn and includes apply_patch", async () => {
    const config = ConfigSchema.parse({
      ...DEFAULT_CONFIG,
      hooks: {
        preEdit: "node pre.mjs",
        lifecycle: {
          preToolUse: [{ command: "node guard.mjs", onFailure: "warn" }],
        },
      },
    });
    expect(
      selectLifecycleHooks(config.hooks, "preToolUse", {
        sessionId: "s1",
        toolName: "apply_patch",
        filePath: "src/app.ts",
      }).some((hook) => hook.legacy),
    ).toBe(true);

    const reports: string[] = [];
    const blocked = await executeLifecycleHooks({
      hooks: config.hooks,
      event: "preToolUse",
      context: { sessionId: "s1", toolName: "bash" },
      execute: async () => ({
        ok: false,
        exitCode: 2,
        output: "Denied by deterministic policy hook",
      }),
      report: (msg) => reports.push(msg),
    });
    expect(blocked).toEqual({
      ok: false,
      output: "Denied by deterministic policy hook",
    });
  });
});
