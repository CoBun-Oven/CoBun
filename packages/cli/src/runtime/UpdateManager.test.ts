import { describe, expect, it, mockTools as vi } from "../../../../scripts/testing/support.mjs";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { UpdateManager, type NpmCommandRunner } from "./UpdateManager.js";

describe("UpdateManager", () => {
  it("offers the next stable build to 3.5.8 and ignores equal or older releases", async () => {
    for (const desktopArch of [undefined, "arm64"] as const) {
      for (const latest of ["3.5.7", "3.5.8", "3.6.0"]) {
        const release = fixtureRelease(latest);
        release.assets.push(metadata("CoBun-" + latest + "-macOS-arm64.dmg", latest));
        const manager = new UpdateManager({
          desktopArch,
          request: async () => Response.json(release),
        });
        expect(await manager.check("3.5.8")).toMatchObject({
          latestVersion: latest,
          updateAvailable: latest === "3.6.0",
          installation: desktopArch ? "desktop" : "cli",
        });
      }
    }
  });
  it("keeps desktop previews on their release line and graduates to stable using the same archive", async () => {
    const cache = mkdtempSync(join(tmpdir(), "cobun-preview-"));
    const item = (v: string) => ({
      ...fixtureRelease(v),
      prerelease: v.includes("-"),
      assets: [metadata("CoBun-" + v + "-macOS-arm64.dmg", v)],
    });
    const versions = [
      item("1.0.0"),
      item("1.1.0-preview.2"),
      item("1.1.0-preview.10"),
      item("1.2.0-preview.1"),
      item("1.1.0-beta.12"),
      { ...item("1.1.0-preview.11"), draft: true },
    ];
    const manager = new UpdateManager({
      desktopArch: "arm64",
      request: async url => {
        const path = String(url);
        if (path.endsWith("/latest")) return Response.json(versions[0]);
        if (path.endsWith(".dmg"))
          return new Response(path.split("/").at(-2)?.slice("cobun-v".length));
        return Response.json(versions);
      },
    });
    try {
      const current = "1.1.0-preview.1";
      expect((await manager.check("1.0.0")).updateAvailable).toBe(false);
      expect((await manager.check(current, "stable")).updateAvailable).toBe(false);
      for (const v of ["1.1.0-preview.10", "1.1.0"]) {
        if (v === "1.1.0") versions.unshift(item(v));
        const check = await manager.check(current);
        expect(check).toMatchObject({ latestVersion: v, updateAvailable: true });
        const staged = await manager.stageDesktopInstaller(current, cache);
        expect(staged.check).toEqual(check);
        expect(readFileSync(staged.installerPath!, "utf8")).toBe(v);
      }
      expect((await manager.check("1.1.0")).updateAvailable).toBe(false);
    } finally {
      rmSync(cache, { recursive: true, force: true });
    }
  });
  it("uninstalls only the running npm installation and verifies removal", () => {
    const prefix = mkdtempSync(join(tmpdir(), "cobun-npm-prefix-"));
    try {
      const entry = join(
        prefix,
        process.platform === "win32" ? "" : "lib",
        "node_modules",
        "@cobun-oven",
        "cobun",
        "dist",
        "index.js",
      );
      mkdirSync(dirname(entry), { recursive: true });
      writeFileSync(entry, "");
      const other = join(prefix, "other.js");
      writeFileSync(other, "");
      const run = vi.fn(() => prefix);
      const manager = new UpdateManager({ run });
      expect(() => manager.prepareUninstall(other)).toThrow("global installation");
      expect(run).toHaveBeenCalledTimes(1);
      expect(() => manager.prepareUninstall(entry).remove()).toThrow("left the CoBun installation");
      expect(run.mock.calls.at(-1)).toEqual([
        expect.any(String),
        expect.arrayContaining(["uninstall", "--global", "--ignore-scripts", "@cobun-oven/cobun"]),
        expect.objectContaining({ npmPrefix: prefix }),
      ]);
    } finally {
      rmSync(prefix, { recursive: true, force: true });
    }
  });

  it("checks GitHub's stable release without running npm", async () => {
    const release = fixtureRelease("4.0.2");
    const request = vi.fn(async () => Response.json(release));
    const run = vi.fn();
    const manager = new UpdateManager({ platform: "win32", request, run });

    await expect(manager.check("4.0.1")).resolves.toMatchObject({
      currentVersion: "4.0.1",
      latestVersion: "4.0.2",
      updateAvailable: true,
      installation: "cli",
      downloadUrl: releaseUrl + "/download/cobun-v4.0.2/cobun-4.0.2.tgz",
    });
    expect(request).toHaveBeenCalledWith(
      apiUrl + "/latest",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(run).not.toHaveBeenCalled();
  });

  it("isolates the new release line even when legacy versions sort higher", async () => {
    const legacy = { ...fixtureRelease("5.0.1"), tag_name: "v5.0.1" };
    const current = fixtureRelease("1.0.0");
    const manager = new UpdateManager({
      request: async url =>
        Response.json(
          String(url).endsWith("/latest") ? legacy : [legacy, current],
        ),
    });
    await expect(manager.check("1.0.0")).rejects.toThrow("published CoBun release");
    await expect(manager.check("1.0.0", "beta")).resolves.toMatchObject({
      releaseUrl: releaseUrl + "/tag/cobun-v1.0.0",
      updateAvailable: false,
    });
  });

  it("chooses the highest published prerelease or stable version for beta", async () => {
    const request = vi.fn(async () => Response.json([
      { ...fixtureRelease("5.0.0"), draft: true },
      { ...fixtureRelease("4.0.3-beta.12"), prerelease: true },
      fixtureRelease("4.0.2"),
      { ...fixtureRelease("4.0.3-beta.2"), prerelease: true },
    ]));
    const manager = new UpdateManager({ request });

    await expect(manager.check("4.0.2", "beta")).resolves.toMatchObject({
      latestVersion: "4.0.3-beta.12",
      updateAvailable: true,
    });
    expect(request).toHaveBeenCalledWith(apiUrl + "?per_page=30", expect.any(Object));
  });

  it("uses the package matching the desktop runtime architecture", async () => {
    const release = fixtureRelease("4.0.2");
    const manager = new UpdateManager({
      desktopArch: "arm64",
      request: async () => Response.json({
        ...release,
        assets: [
          ...release.assets,
          metadata("CoBun-4.0.2-macOS-arm64.dmg"),
          metadata("CoBun-4.0.2-macOS-x64.dmg"),
        ],
      }),
    });
    const check = await manager.check("4.0.1");
    expect(check).toMatchObject({
      installation: "desktop",
      downloadUrl: releaseUrl + "/download/cobun-v4.0.2/CoBun-4.0.2-macOS-arm64.dmg",
    });
    await expect(manager.prepareInstall(check)).rejects.toThrow("desktop app and its CLI together");
  });

  it("reuses a verified desktop installer and replaces an invalid cache without installing it", async () => {
    const directory = mkdtempSync(join(tmpdir(), "cobun-desktop-updates-"));
    try {
      const release = {
        ...fixtureRelease("4.0.2"),
        assets: [metadata("CoBun-4.0.2-macOS-arm64.pkg"), metadata("CoBun-4.0.2-macOS-arm64.dmg")],
      };
      const request = vi.fn(async (url: URL | RequestInfo) =>
        String(url).endsWith(".dmg") ? new Response("4.0.2") : Response.json(release)
      );
      const run = vi.fn();
      const manager = new UpdateManager({ request, run, desktopArch: "arm64" });
      const installer = join(directory, "CoBun.dmg");
      const result = await manager.stageDesktopInstaller("4.0.1", directory);
      expect(result.installerPath).toBe(installer);
      expect(readFileSync(installer, "utf8")).toBe("4.0.2");
      expect((await manager.stageDesktopInstaller("4.0.1", directory)).installerPath).toBe(
        installer,
      );
      expect(request.mock.calls.filter(call => String(call[0]).endsWith(".dmg"))).toHaveLength(1);
      writeFileSync(installer, "wrong");
      await manager.stageDesktopInstaller("4.0.1", directory);
      expect(readFileSync(installer, "utf8")).toBe("4.0.2");
      expect(request.mock.calls.filter(call => String(call[0]).endsWith(".dmg"))).toHaveLength(2);
      expect(run).not.toHaveBeenCalled();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("cleans stale temp downloads while staging and deletes cached installers once current", async () => {
    const directory = mkdtempSync(join(tmpdir(), "cobun-desktop-cleanup-"));
    try {
      const staleDir = join(directory, "download-abandoned");
      const strayPkg = join(directory, "CoBun-4.0.1-macOS-arm64.pkg");
      mkdirSync(staleDir, { recursive: true });
      writeFileSync(join(staleDir, "partial.pkg"), "partial");
      writeFileSync(strayPkg, "stray");

      let currentLatest = "4.2.1";
      const request = vi.fn(async (url: URL | RequestInfo) => {
        if (String(url).endsWith(".dmg")) return new Response(currentLatest);
        return Response.json({
          ...fixtureRelease(currentLatest),
          assets: [metadata(`CoBun-${currentLatest}-macOS-arm64.dmg`, currentLatest)],
        });
      });
      const manager = new UpdateManager({ request, run: vi.fn(), desktopArch: "arm64" });

      const staged = await manager.stageDesktopInstaller("4.2.0", directory);
      expect(staged.installerPath).toBe(join(directory, "CoBun.dmg"));
      expect(readFileSync(staged.installerPath!, "utf8")).toBe("4.2.1");
      expect(() => readFileSync(strayPkg)).toThrow();
      expect(() => readFileSync(join(staleDir, "partial.pkg"))).toThrow();

      currentLatest = "4.2.1";
      const upToDate = await manager.stageDesktopInstaller("4.2.1", directory);
      expect(upToDate.installerPath).toBeUndefined();
      expect(() => readFileSync(join(directory, "CoBun.dmg"))).toThrow();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("reports a missing platform archive and a rate limit as errors", async () => {
    await expect(new UpdateManager({
      desktopArch: "arm64",
      request: async () => Response.json(fixtureRelease("4.0.2")),
    }).check("4.0.1")).rejects.toThrow("no verified archive");
    await expect(new UpdateManager({
      request: async () => new Response(null, { status: 403 }),
    }).check("4.0.1")).rejects.toThrow("HTTP 403");
  });

  it("refuses to replace a different npm install or download a project-local update", async () => {
    const fixture = fakeGlobalInstall();
    try {
      const request = vi.fn(async () => Response.json(fixtureRelease("4.0.2")));
      const manager = new UpdateManager({
        entryFile: join(fixture.prefix, "source.js"),
        request,
        run: fixture.run,
      });
      const check = await manager.check("4.0.1");
      await expect(manager.prepareInstall(check)).rejects.toThrow("npm global installation");
      expect(request).toHaveBeenCalledTimes(1);
    } finally {
      fixture.dispose();
    }
  });

  it("prepares a byte-verified update and rollback, pins the prefix, and serializes installs", async () => {
    const fixture = fakeGlobalInstall();
    try {
      const manager = new UpdateManager({
        request: requestArchives,
        run: fixture.run,
        entryFile: fixture.entry,
      });
      const check = await manager.check("4.0.1");
      const prepared = await manager.prepareInstall(check);
      try {
        await expect(manager.prepareInstall(check)).rejects.toThrow("Another CoBun update");
        expect(fixture.installs).toEqual([]);
        prepared.install(false);
        expect(prepared.readInstalledVersion()).toBe("4.0.2");
        prepared.restore(false);
        expect(prepared.readInstalledVersion()).toBe("4.0.1");
        expect(fixture.installs).toEqual(["4.0.2", "4.0.1"]);
      } finally {
        prepared.dispose();
      }
    } finally {
      fixture.dispose();
    }
  });

  it("rejects a corrupted archive before running npm install", async () => {
    const fixture = fakeGlobalInstall();
    try {
      const manager = new UpdateManager({
        request: (url, options) =>
          String(url).endsWith("cobun-4.0.2.tgz")
            ? Promise.resolve(new Response("wrong"))
            : requestArchives(url, options),
        run: fixture.run,
        entryFile: fixture.entry,
      });
      const check = await manager.check("4.0.1");
      await expect(manager.prepareInstall(check)).rejects.toThrow("SHA-256");
      expect(fixture.installs).toEqual([]);
      expect(manager.readInstalledVersion()).toBe("4.0.1");
    } finally {
      fixture.dispose();
    }
  });

  it("stops an archive redirect before contacting a host outside GitHub", async () => {
    const fixture = fakeGlobalInstall();
    try {
      const request = vi.fn((url: URL | RequestInfo, options?: RequestInit) =>
        String(url).endsWith("cobun-4.0.2.tgz")
          ? Promise.resolve(Response.redirect("https://outside.example/archive.tgz"))
          : requestArchives(url, options)
      );
      const manager = new UpdateManager({ request, run: fixture.run, entryFile: fixture.entry });
      const check = await manager.check("4.0.1");
      await expect(manager.prepareInstall(check)).rejects.toThrow("unexpected host");
      expect(request.mock.calls.map(call => String(call[0]))).not.toContain(
        "https://outside.example/archive.tgz",
      );
      expect(fixture.installs).toEqual([]);
    } finally {
      fixture.dispose();
    }
  });
});

const apiUrl = "https://api.github.com/repos/CoBun-Oven/CoBun/releases";
const releaseUrl = "https://github.com/CoBun-Oven/CoBun/releases";

function metadata(name: string, bytes = "4.0.2") {
  return {
    name,
    size: Buffer.byteLength(bytes),
    digest: "sha256:" + createHash("sha256").update(bytes).digest("hex"),
  };
}

function fixtureRelease(version: string) {
  return {
    tag_name: "cobun-v" + version,
    draft: false,
    prerelease: false,
    assets: [metadata(`cobun-${version}.tgz`, version)],
  };
}

const requestArchives: typeof fetch = async url => {
  const value = String(url);
  if (value.endsWith("/latest")) return Response.json(fixtureRelease("4.0.2"));
  const version = value.match(/\/tags\/cobun-v(4\.0\.[12])$/)?.[1];
  if (version) return Response.json(fixtureRelease(version));
  const archive = value.match(/\/cobun-(4\.0\.[12])\.tgz$/)?.[1];
  return archive ? new Response(archive) : new Response(null, { status: 404 });
};

function fakeGlobalInstall() {
  const prefix = mkdtempSync(join(tmpdir(), "cobun-npm-prefix-"));
  const directory = join(
    prefix,
    process.platform === "win32" ? "" : "lib",
    "node_modules",
    "@cobun-oven",
    "cobun",
  );
  const entry = join(directory, "dist", "index.js");
  mkdirSync(dirname(entry), { recursive: true });
  writeFileSync(entry, "");
  const manifest = join(directory, "package.json");
  const setVersion = (version: string) =>
    writeFileSync(manifest, JSON.stringify({ name: "@cobun-oven/cobun", version }));
  setVersion("4.0.1");
  const installs: string[] = [];
  const run: NpmCommandRunner = (executable, args, options) => {
    if (args.includes("prefix")) return prefix;
    if (executable === process.execPath) {
      expect(args).toEqual([entry, "--version"]);
      return JSON.parse(readFileSync(manifest, "utf8")).version;
    }
    expect(args).toContain("--ignore-scripts");
    expect(options.npmPrefix).toBe(prefix);
    const version = readFileSync(join(options.cwd!, args.at(-1)!), "utf8");
    installs.push(version);
    setVersion(version);
    return "";
  };
  return {
    prefix,
    entry,
    installs,
    run,
    dispose: () => rmSync(prefix, { force: true, recursive: true }),
  };
}
