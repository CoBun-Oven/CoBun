import { DEFAULT_CONFIG, type CoBunConfig } from "@cobun-oven/config";
import { describe, expect, it, mockTools as vi } from "../../../../../scripts/testing/support.mjs";
import { handleShellCommand } from "./ShellCommandHandler.js";

function createConfig(mode: CoBunConfig["permissions"]["mode"]): CoBunConfig {
  const config = structuredClone(DEFAULT_CONFIG);
  config.permissions.mode = mode;
  return config;
}

function createTui() {
  return {
    isActive: true,
    stop: vi.fn(),
    start: vi.fn(),
    syncFromLoop: vi.fn(),
  };
}

describe("handleShellCommand", () => {
  it("returns null for non-shell input", async () => {
    const result = await handleShellCommand("/help", {
      cwd: process.cwd(),
      config: createConfig("normal"),
      loop: {},
      tui: createTui(),
      useFullscreenTui: true,
    });
    expect(result).toBeNull();
  });

  it("shows usage and restores an active TUI for an empty command", async () => {
    const tui = createTui();
    const writeLine = vi.fn();
    const result = await handleShellCommand("/run", {
      cwd: process.cwd(),
      config: createConfig("normal"),
      loop: {},
      tui,
      useFullscreenTui: true,
      writeLine,
    });

    expect(result?.processed).toBe(true);
    expect(writeLine).toHaveBeenCalledWith(expect.stringContaining("Usage:"));
    expect(tui.stop).toHaveBeenCalledOnce();
    expect(tui.start).toHaveBeenCalledOnce();
  });

  it("executes an approved command through the injected runner", async () => {
    const tui = createTui();
    const execute = vi.fn(async () => ({ status: 0 }));
    const prompt = {
      askApproval: vi.fn(async () => true),
      askText: vi.fn(async () => ""),
    };
    const result = await handleShellCommand("!echo cobun", {
      cwd: process.cwd(),
      config: createConfig("auto"),
      loop: {},
      tui,
      useFullscreenTui: true,
      execute,
      prompt,
      writeLine: vi.fn(),
    });

    expect(result?.processed).toBe(true);
    expect(execute).toHaveBeenCalledWith("echo cobun", process.cwd());
    expect(prompt.askText).toHaveBeenCalledOnce();
    expect(tui.syncFromLoop).toHaveBeenCalledOnce();
  });
});

it.each(["disabled", "revoked", "prompt error"] as const)(
  "restores the terminal without running a %s shell command",
  async scenario => {
    const config = createConfig("normal");
    const tui = createTui();
    const execute = vi.fn(async () => ({ status: 0 }));
    const askApproval = vi.fn(async () => {
      if (scenario === "prompt error") throw Error("closed");
      config.permissions.mode = "plan";
      return true;
    });
    config.tools.bash.enabled = scenario !== "disabled";
    await handleShellCommand("/run echo test", {
      config,
      cwd: process.cwd(),
      loop: {},
      tui,
      useFullscreenTui: true,
      execute,
      prompt: { askApproval, askText: async () => "" },
      writeLine: vi.fn(),
    });
    expect(askApproval).toHaveBeenCalledTimes(scenario === "disabled" ? 0 : 1);
    expect(execute).not.toHaveBeenCalled();
    expect(tui.start).toHaveBeenCalledOnce();
  },
);
