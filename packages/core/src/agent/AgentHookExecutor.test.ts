import {
  mockModule,
  beforeEach,
  describe,
  expect,
  it,
  mockTools as vi,
} from "../../../../scripts/testing/support.mjs";

import type { AgentHookExecutionContext } from "./AgentHookExecutor.js";

await mockModule(import.meta.resolve("./ManagedHookProcess.js"), () => ({
  executeManagedHookProcess: vi.fn(),
}));

const { ConfigSchema } = await import("@cobun-oven/config");
const { executeAgentHook } = await import("./AgentHookExecutor.js");
const { executeManagedHookProcess } = await import("./ManagedHookProcess.js");
function context(action: "deny" | "ask" | "allow"): AgentHookExecutionContext {
  return {
    cwd: process.cwd(),
    config: ConfigSchema.parse({ tools: { bash: { sandbox: "off" } } }),
    sessionId: "fixture-session",
    permissionEngine: {
      evaluate: () => ({ action, risk: "execute", reason: "fixture policy" }),
    },
    interaction: { askApproval: vi.fn(async () => false) },
    buildChildEnvironment: (extra) => ({ PATH: process.env.PATH, ...extra }),
  };
}
beforeEach(() => {
  vi.clearAllMocks();
});
describe("Agent hook executor", () => {
  it.each(["deny", "ask"] as const)(
    "never starts an unapproved %s hook",
    async (action) => {
      await expect(
        executeAgentHook(context(action), "echo hello", {}, 1000),
      ).resolves.toMatchObject({ ok: false });
      expect(executeManagedHookProcess).not.toHaveBeenCalled();
    },
  );
  it("rejects interpolation before policy or process execution", async () => {
    const port = context("allow");
    const policy = vi.spyOn(port.permissionEngine, "evaluate");
    await expect(
      executeAgentHook(port, "echo {file}", {}, 1000),
    ).resolves.toMatchObject({ ok: false });
    expect(policy).not.toHaveBeenCalled();
    expect(executeManagedHookProcess).not.toHaveBeenCalled();
  });
  it("passes cancellation and a bounded timeout to its owned process", async () => {
    const port = context("allow");
    port.signal = new AbortController().signal;
    vi.mocked(executeManagedHookProcess).mockResolvedValueOnce({
      stdout: "ok",
      stderr: "",
      exitCode: 0,
    });
    await expect(
      executeAgentHook(port, "echo hello", {}, 1_000_000),
    ).resolves.toEqual({ ok: true, output: "ok" });
    expect(executeManagedHookProcess).toHaveBeenCalledWith(
      expect.objectContaining({
        timeoutMs: port.config.tools.bash.timeoutMs,
        sessionId: port.sessionId,
      }),
      port.signal,
    );
  });

  it("delivers JSON payload on stdin, parses structured block/context JSON, and preserves exitCode 2", async () => {
    const port = context("allow");
    vi.mocked(executeManagedHookProcess).mockResolvedValueOnce({
      stdout: JSON.stringify({
        decision: "allow",
        additionalContext: "Follow strict ESM rules",
      }),
      stderr: "",
      exitCode: 0,
    });
    const okResult = await executeAgentHook(
      port,
      "node hook.mjs",
      { COBUN_HOOK_PAYLOAD: '{"toolName":"apply_patch"}' },
      5_000,
    );
    expect(okResult).toMatchObject({
      ok: true,
      additionalContext: "Follow strict ESM rules",
    });
    expect(executeManagedHookProcess).toHaveBeenCalledWith(
      expect.objectContaining({ stdin: '{"toolName":"apply_patch"}\n' }),
      undefined,
    );

    vi.mocked(executeManagedHookProcess).mockResolvedValueOnce({
      stdout: JSON.stringify({
        decision: "block",
        reason: "Protected secret touched",
      }),
      stderr: "",
      exitCode: 0,
    });
    await expect(executeAgentHook(port, "node hook.mjs", {}, 5_000)).resolves.toMatchObject({
      ok: false,
      exitCode: 2,
      decision: "block",
      output: "Protected secret touched",
    });

    vi.mocked(executeManagedHookProcess).mockRejectedValueOnce(
      Object.assign(new Error("Hook process failed (exit 2)."), {
        exitCode: 2,
        stdout: "",
        stderr: "Blocked by exit 2",
      }),
    );
    await expect(executeAgentHook(port, "node hook.mjs", {}, 5_000)).resolves.toMatchObject({
      ok: false,
      exitCode: 2,
    });
  });
});
