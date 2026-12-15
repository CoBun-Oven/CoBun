import { describe, expect, it, mockTools as vi } from "../../../../scripts/testing/support.mjs";
import type { UpdateCheck } from "../runtime/UpdateManager.js";
import { runUpdate } from "./update.js";

describe("runUpdate", () => {
  it("reports an available update without mutating in check mode", async () => {
    const manager = createManager(true);
    const output: string[] = [];

    const result = await runUpdate(
      "0.1.6",
      { check: true },
      { manager, write: (text) => output.push(text) },
    );

    expect(result.installed).toBe(false);
    expect(result.restartRequired).toBe(false);
    expect(manager.prepared.install).not.toHaveBeenCalled();
    expect(output.join("\n")).toContain("0.1.6");
    expect(output.join("\n")).toContain("0.2.0");
  });

  it("uses JSON as a non-destructive check unless --yes is explicit", async () => {
    const manager = createManager(true);
    const output: string[] = [];

    await runUpdate(
      "0.1.6",
      { json: true },
      { manager, interactive: false, write: (text) => output.push(text) },
    );

    expect(manager.prepared.install).not.toHaveBeenCalled();
    expect(JSON.parse(output[0])).toMatchObject({
      schemaVersion: 1,
      installed: false,
    });
  });

  it("installs the exact checked version after confirmation", async () => {
    const manager = createManager(true);
    const beforeInstall = vi.fn();
    const afterInstall = vi.fn();

    const result = await runUpdate(
      "0.1.6",
      {},
      {
        manager,
        interactive: true,
        confirm: async () => true,
        write: vi.fn(),
        beforeInstall,
        afterInstall,
      },
    );

    expect(result.installed).toBe(true);
    expect(result.restartRequired).toBe(true);
    expect(manager.prepareInstall).toHaveBeenCalledOnce();
    expect(manager.prepared.install).toHaveBeenCalledWith(true);
    expect(manager.readInstalledVersion).toHaveBeenCalledOnce();
    expect(manager.prepared.readInstalledVersion).toHaveBeenCalledOnce();
    expect(manager.prepared.dispose).toHaveBeenCalledOnce();
    expect(beforeInstall).toHaveBeenCalledOnce();
    expect(afterInstall).toHaveBeenCalledOnce();
  });

  it("does not reinstall a package that only needs the old process restarted", async () => {
    const manager = createManager(true);
    manager.readInstalledVersion.mockReturnValue("0.2.0");
    const output: string[] = [];

    const result = await runUpdate(
      "0.1.6",
      { yes: true },
      { manager, write: (text) => output.push(text) },
    );

    expect(result).toMatchObject({
      installed: false,
      restartRequired: true,
    });
    expect(manager.prepared.install).not.toHaveBeenCalled();
    expect(output.join("\n")).toContain("this process is still 0.1.6");
  });

  it("states that the verified package needs a process and Web UI restart", async () => {
    const manager = createManager(true);
    const output: string[] = [];

    await runUpdate(
      "0.1.6",
      { yes: true },
      { manager, write: (text) => output.push(text) },
    );

    expect(output.join("\n")).toContain("installed and verified");
    expect(output.join("\n")).toContain("This process is still 0.1.6");
    expect(output.join("\n")).toContain("reopen /webui");
  });

  it("rolls back when the installed version cannot be verified", async () => {
    const manager = createManager(true);
    manager.prepared.readInstalledVersion
      .mockReset()
      .mockReturnValueOnce("0.1.9")
      .mockReturnValueOnce("0.1.6");

    await expect(
      runUpdate("0.1.6", { yes: true }, { manager, write: vi.fn() }),
    ).rejects.toThrow("CoBun 0.1.6 was restored");
    expect(manager.prepared.install).toHaveBeenCalledWith(true);
    expect(manager.prepared.restore).toHaveBeenCalledWith(true);
  });

  it("redacts credentials from install failures", async () => {
    const manager = createManager(true);
    manager.prepared.install
      .mockImplementationOnce(() => {
        throw new Error("Authorization: Bearer private-npm-token");
      });

    const error = await runUpdate(
      "0.1.6",
      { yes: true },
      { manager, write: vi.fn() },
    ).catch((caught: unknown) => caught);

    expect(String(error)).not.toContain("private-npm-token");
    expect(String(error)).toContain("***REDACTED***");
  });

  it("directs the desktop CLI to in-app updates even with --yes", async () => {
    const manager = createManager(true, "desktop");
    const output: string[] = [];

    const result = await runUpdate(
      "0.1.6",
      { yes: true },
      { manager, write: text => output.push(text) },
    );

    expect(result.installed).toBe(false);
    expect(manager.prepareInstall).not.toHaveBeenCalled();
    expect(output.join("\n")).toContain("CoBun → Check for Updates");
    expect(output.join("\n")).toContain("updates both CoBun.app and cobun");
  });

  it("leaves the running CLI untouched if update preparation fails", async () => {
    const manager = createManager(true);
    manager.prepareInstall.mockRejectedValueOnce(new Error("SHA-256 mismatch"));
    const beforeInstall = vi.fn();
    await expect(runUpdate("0.1.6", { yes: true }, { manager, beforeInstall })).rejects.toThrow(
      "SHA-256",
    );
    expect(beforeInstall).not.toHaveBeenCalled();
    expect(manager.prepared.restore).not.toHaveBeenCalled();
  });

  it("does not install when already current", async () => {
    const manager = createManager(false);
    const result = await runUpdate(
      "0.1.6",
      { yes: true },
      { manager, write: vi.fn() },
    );

    expect(result.installed).toBe(false);
    expect(manager.prepared.install).not.toHaveBeenCalled();
  });

  it("suggests an npm mirror when GitHub release checks fail due to network errors", async () => {
    const manager = createManager(true);
    manager.check.mockRejectedValueOnce(new Error("fetch failed (ETIMEDOUT)"));

    await expect(
      runUpdate("0.1.6", { check: true }, { manager, write: vi.fn() }),
    ).rejects.toThrow("registry.npmmirror.com");
  });
});

function createManager(
  updateAvailable: boolean,
  installation: UpdateCheck["installation"] = "cli",
) {
  let installedVersion = "0.1.6";
  const prepared = {
    install: vi.fn(() => {
      installedVersion = "0.2.0";
    }),
    restore: vi.fn(() => {
      installedVersion = "0.1.6";
    }),
    readInstalledVersion: vi.fn(() => installedVersion),
    dispose: vi.fn(),
  };
  return {
    check: vi.fn(async (): Promise<UpdateCheck> => ({
      currentVersion: "0.1.6",
      latestVersion: updateAvailable ? "0.2.0" : "0.1.6",
      updateAvailable,
      installation,
      releaseUrl: "https://github.com/CoBun-Oven/CoBun/releases/tag/v0.2.0",
    })),
    prepareInstall: vi.fn(async () => prepared),
    readInstalledVersion: vi.fn(() => installedVersion),
    prepared,
  };
}
