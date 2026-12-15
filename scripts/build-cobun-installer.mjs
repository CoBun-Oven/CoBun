import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildDesktopApp } from "./build-cobun-desktop.mjs";
import { resolveNpmInvocation } from "./npm-runner.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const version = JSON.parse(readFileSync(join(root, "packages/cli/package.json"), "utf8")).version;
const [archive, destination = "output/desktop"] = process.argv.slice(2);
if (process.platform !== "darwin" || !archive) {
  throw new Error(
    "Usage on macOS with an official Node.js build: node scripts/build-cobun-installer.mjs <cobun.tgz> [output directory]",
  );
}

const node = resolve(process.env.COBUN_INSTALLER_NODE || process.execPath);
const nodeDependencies = execFileSync("otool", ["-L", node], { encoding: "utf8" })
  .trimEnd().split("\n").slice(1).map(line => line.trim().split(" ")[0]);
if (
  nodeDependencies.some(path =>
    !path.startsWith("/usr/lib/") && !path.startsWith("/System/Library/")
  )
) {
  throw new Error("Use the standalone Node.js distribution from nodejs.org for the installer.");
}

const nodeArch = execFileSync(node, ["-p", "process.arch"], { encoding: "utf8" }).trim();
if (!["arm64", "x64"].includes(nodeArch) || nodeArch !== process.arch)
  throw new Error("Use the same native architecture for Node and Swift.");
const packagePath = resolve(destination, `CoBun-${version}-macOS-${nodeArch}.pkg`);
const work = mkdtempSync(join(tmpdir(), "cobun-install-"));
try {
  const payload = join(work, "payload");
  const app = join(payload, "Applications", "CoBun.app");
  const nodePath = join(app, "Contents", "MacOS", "node");
  const resources = join(app, "Contents", "Resources");
  const runtime = join(resources, "runtime");
  mkdirSync(runtime, { recursive: true });

  const npm = resolveNpmInvocation([
    "install",
    "--prefix",
    runtime,
    "--omit=dev",
    "--ignore-scripts",
    "--no-fund",
    "--no-audit",
    resolve(archive),
  ]);
  execFileSync(npm.command, npm.args, { stdio: "inherit" });
  // npm's bookkeeping includes the temporary tarball path. The installed CLI
  // and its production dependencies are all that the application needs.
  for (const name of [
    "package.json",
    "package-lock.json",
    "node_modules/.package-lock.json",
    "node_modules/.bin",
  ]) {
    rmSync(join(runtime, name), { force: true, recursive: true });
  }
  buildDesktopApp(app, {
    node: "../MacOS/node",
    cli: "runtime/node_modules/@cobun-oven/cobun/dist/index.js",
  });
  copyFileSync(node, nodePath);
  chmodSync(nodePath, 0o755);
  copyFileSync(join(dirname(node), "..", "LICENSE"), join(resources, "Node-LICENSE.txt"));

  const bin = join(payload, "usr", "local", "bin");
  mkdirSync(bin, { recursive: true });
  const cli = join(bin, "cobun");
  copyFileSync(join(root, "native", "cobun-desktop", "cobun"), cli);
  chmodSync(cli, 0o755);
  const installedVersion = execFileSync(cli, ["--version"], { encoding: "utf8" }).trim();
  if (installedVersion !== version)
    throw new Error("Installer payload and GitHub CLI archive have different versions.");

  execFileSync("codesign", ["--force", "--sign", "-", app], { stdio: "inherit" });
  execFileSync("codesign", ["--verify", "--deep", "--strict", app], { stdio: "inherit" });

  const scripts = join(work, "scripts");
  cpSync(join(root, "native/cobun-desktop/installer"), scripts, { recursive: true });
  const checksums = [
    "Applications/CoBun.app/Contents/Info.plist",
    "Applications/CoBun.app/Contents/_CodeSignature/CodeResources",
    "Applications/CoBun.app/Contents/MacOS/CoBun",
    "Applications/CoBun.app/Contents/MacOS/cobun-updater",
    "Applications/CoBun.app/Contents/MacOS/node",
    "usr/local/bin/cobun",
  ].map(path =>
    createHash("sha256").update(readFileSync(join(payload, path))).digest("hex") + "  " + path
  );
  writeFileSync(join(scripts, "manifest.sha256"), checksums.join("\n") + "\n");

  // Replace the app bundle on upgrades so a stale dependency cannot survive.
  const components = join(root, "native", "cobun-desktop", "Components.plist");
  mkdirSync(dirname(packagePath), { recursive: true });
  execFileSync("pkgbuild", [
    "--root",
    payload,
    "--scripts",
    scripts,
    "--component-plist",
    components,
    "--identifier",
    "com.cobun-oven.desktop.installer",
    "--version",
    version,
    "--install-location",
    "/",
    packagePath,
  ], { stdio: "inherit" });
  console.log(packagePath);
} finally {
  rmSync(work, { force: true, recursive: true });
}
