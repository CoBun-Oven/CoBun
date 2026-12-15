import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as tick } from "node:timers/promises";
import { DEFAULT_CONFIG } from "@cobun-oven/config";
import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { WindowsUpdate, WindowsUpdateRequest } from "./WindowsUpdate.js";
import { WindowsInstallation } from "./WindowsInstallation.js";
import { findWindowsReleaseAsset } from "./GitHubReleases.js";

const bytes = Buffer.from("test package");
const digest = "sha256:" + createHash("sha256").update(bytes).digest("hex");
const asset = { name: "CoBun-5.1.0-Windows-x64-Setup.exe", digest, size: bytes.length };
const release = { tag_name: "cobun-v5.1.0", draft: false, prerelease: false, assets: [asset] };
const workspace = { cwd: tmpdir(), config: DEFAULT_CONFIG };
const idle = () => true;

function fixture(current = "5.0.0", bad = false) {
  let automatic = false;
  let installed = 0;
  let downloads = 0;
  let changed = false;
  const service = new WindowsUpdate(
    {
      automatic: () => automatic,
      setAutomatic: enabled => {
        automatic = enabled;
      },
      install: async data => {
        expect(data).toEqual(bytes);
        installed++;
        return "new-workspace";
      },
    },
    async url => {
      if (String(url).endsWith("-Setup.exe")) {
        downloads++;
        return new Response(bad ? "bad package!" : bytes.toString());
      }
      return Response.json(changed ? { ...release, assets: [] } : release);
    },
    current,
    "x64",
  );
  service.start();
  const send = (action: Parameters<WindowsUpdate["perform"]>[0], ready = true) =>
    service.perform(action, workspace, () => ready);
  const read = async () => {
    await tick();
    return send({ action: "read" });
  };
  return {
    service,
    send,
    read,
    counts: () => [downloads, installed],
    revoke: () => {
      changed = true;
    },
  };
}

describe("Windows installation updates", () => {
  it("only offers the matching Setup, including mixed releases", () => {
    const arm = { ...asset, name: "CoBun-5.1.0-Windows-arm64-Setup.exe" };
    const both = { ...release, assets: [arm, asset] };
    expect(findWindowsReleaseAsset(both, "arm64")?.name).toBe(arm.name);
    expect(findWindowsReleaseAsset(both, "x64")?.name).toBe(asset.name);
    expect(findWindowsReleaseAsset(release, "arm64")).toBeUndefined();
    expect(findWindowsReleaseAsset(both, "ia32")).toBeUndefined();
    const zip = { ...asset, name: "CoBun-5.1.0-Windows-x64.zip" };
    expect(findWindowsReleaseAsset({ ...release, assets: [zip] }, "x64")).toBeUndefined();
  });
  it("rejects unrelated, unsigned, draft and pre-release files and client-supplied install paths", () => {
    for (const bad of [
      { draft: true },
      { tag_name: "v5.1.0" },
      { prerelease: true },
      { assets: [{ ...asset, digest: null }] },
      { assets: [{ ...asset, name: "CoBun-5.1.0-macOS-arm64.dmg" }] },
    ])
      expect(findWindowsReleaseAsset({ ...release, ...bad }, "x64")).toBeUndefined();
    expect(
      WindowsUpdateRequest.safeParse({ action: "install", revision: 0, path: "other" }).success,
    ).toBe(false);
    expect(WindowsUpdateRequest.safeParse({ action: "install" }).success).toBe(false);
  });
  it("separates check, download and explicit install and refuses stale or busy requests", async () => {
    const f = fixture();
    expect((await f.read()).automatic).toBe(false);
    await f.send({ action: "check" });
    const found = await f.read();
    expect(found.phase).toBe("available");
    expect(f.counts()).toEqual([0, 0]);
    await f.send({ action: "download", revision: found.revision });
    const ready = await f.read();
    expect(ready.phase).toBe("ready");
    await f.send({ action: "install", revision: found.revision });
    const action = { action: "install" as const, revision: ready.revision };
    expect((await f.send(action, false)).busy).toBe(true);
    expect(f.counts()).toEqual([1, 0]);
    const [first, duplicate] = await Promise.all([f.send(action), f.send(action)]);
    expect(first.url).toBe("new-workspace");
    expect(duplicate.url).toBeUndefined();
    expect((await f.read()).url).toBeUndefined();
    expect(f.counts()).toEqual([1, 1]);
    f.service.stop();
  });
  it("never downgrades or reinstalls the same release", async () => {
    for (const current of ["5.1.0", "5.2.0"]) {
      const f = fixture(current);
      await f.send({ action: "check" });
      expect((await f.read()).phase).toBe("current");
      expect(f.counts()).toEqual([0, 0]);
      f.service.stop();
    }
  });
  it("verifies automatic downloads and checks the asset again before activation", async () => {
    for (const bad of [true, false]) {
      const f = fixture("5.0.0", bad);
      await f.send({ action: "setAutomatic", enabled: true });
      const state = await f.read();
      expect(state.phase).toBe(bad ? "failed" : "ready");
      f.revoke();
      expect((await f.send({ action: "install", revision: state.revision })).phase).toBe("failed");
      expect(f.counts()).toEqual([1, 0]);
      f.service.stop();
    }
  });
  it("keeps the prior runtime selected through extraction failure, interruption and a failed startup", async () => {
    const root = mkdtempSync(join(tmpdir(), "cb-update-"));
    const active = join(root, ".cobun-updates", "active");
    const unpack = async (_: Buffer, stage: string) => {
      const pkg = join(stage, "runtime/node_modules/@cobun-oven/cobun");
      mkdirSync(join(pkg, "dist"), { recursive: true });
      writeFileSync(join(stage, "runtime/node.exe"), bytes);
      const desktop = join(stage, "runtime/desktop");
      mkdirSync(desktop);
      for (const file of [
        "CoBun.exe",
        "CoBun.exe.config",
        "launch.mjs",
        "Microsoft.Web.WebView2.Core.dll",
        "Microsoft.Web.WebView2.WinForms.dll",
        "WebView2Loader.dll",
      ]) writeFileSync(join(desktop, file), bytes);
      writeFileSync(join(pkg, "dist/index.js"), bytes);
      writeFileSync(
        join(pkg, "package.json"),
        JSON.stringify({ name: "@cobun-oven/cobun", version: "5.1.0" }),
      );
    };
    const next = { path: workspace.cwd, url: "new-workspace" };
    try {
      const base = new WindowsInstallation(root, "", unpack, async (_, options) => {
        expect(existsSync(active)).toBe(false);
        options?.onReady?.();
        return next;
      });
      const incomplete = new WindowsInstallation(root, "", async (data, stage) => {
        await unpack(data, stage);
        rmSync(join(stage, "runtime/desktop/CoBun.exe"));
      });
      await expect(incomplete.install(bytes, "5.1.0", workspace, idle)).rejects.toThrow("package");
      expect(existsSync(active)).toBe(false);
      base.setAutomatic(true);
      await base.install(bytes, "5.1.0", workspace, idle);
      const update = new WindowsInstallation(root, "a", unpack, async () => {
        throw Error("failed startup");
      });
      expect(update.automatic()).toBe(true);
      await expect(update.install(bytes, "5.1.1", workspace, idle)).rejects.toThrow("package");
      await expect(update.install(bytes, "5.1.0", workspace, idle)).rejects.toThrow(
        "failed startup",
      );
      await expect(base.install(bytes, "5.1.0", workspace, idle)).rejects.toThrow("changed");
      let valid = true;
      const interrupted = new WindowsInstallation(root, "a", unpack, async (_, options) => {
        valid = false;
        options?.onReady?.();
        return next;
      });
      await expect(interrupted.install(bytes, "5.1.0", workspace, () => valid)).rejects.toThrow(
        "changed",
      );
      expect(readFileSync(active, "utf8").trim()).toBe("a");
      const ok = new WindowsInstallation(root, "a", unpack, async (_, options) => {
        options?.onReady?.();
        return next;
      });
      await ok.install(bytes, "5.1.0", workspace, idle);
      expect(readFileSync(active, "utf8").trim()).toBe("b");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
