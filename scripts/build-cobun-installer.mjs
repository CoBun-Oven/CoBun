import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { macDistribution } from "./mac-distribution.mjs";
import { buildDesktopApp } from "./build-cobun-desktop.mjs";
import { installDesktopRuntime } from "./desktop-runtime.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const version = JSON.parse(readFileSync(join(root, "packages/cli/package.json"), "utf8")).version;
const args = process.argv.slice(2);
const distribution = args.includes("--notarize") ? macDistribution(process.env) : undefined;
const positional = args.filter(arg => arg !== "--notarize");
if (positional.length > 2 || positional.some(arg => arg.startsWith("--")))
  throw Error("Unexpected installer argument.");
const [archive, destination = "output/desktop"] = positional;
if (process.platform !== "darwin" || !archive) {
  throw new Error(
    "Usage on macOS with an official Node.js build: node scripts/build-cobun-installer.mjs <cobun.tgz> [output directory]",
  );
}

const node = resolve(process.env.COBUN_INSTALLER_NODE || process.execPath);
const nodeHash = "01664f317e265db40aafb46abcc7c3800fda6f315a07349219d9041da0722e8b";
if (createHash("sha256").update(readFileSync(node)).digest("hex") !== nodeHash)
  throw Error("Use official Node.js v26.15.0 for the Mac runtime.");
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
if (nodeArch !== "arm64" || nodeArch !== process.arch)
  throw new Error("Use native Apple silicon Node and Swift on macOS 26 or newer.");
const packagePath = resolve(destination, `CoBun-${version}-macOS-${nodeArch}.dmg`);
const work = mkdtempSync(join(tmpdir(), "cobun-install-"));
try {
  const app = join(work, "CoBun.app");
  const nodePath = join(app, "Contents", "MacOS", "node");
  const resources = join(app, "Contents", "Resources");
  const runtime = join(resources, "runtime");
  mkdirSync(runtime, { recursive: true });

  installDesktopRuntime(resolve(archive), runtime);
  buildDesktopApp(app, {
    node: "../MacOS/node",
    cli: "runtime/node_modules/@cobun-oven/cobun/dist/index.js",
  });
  copyFileSync(node, nodePath);
  chmodSync(nodePath, 0o755);
  copyFileSync(join(dirname(node), "..", "LICENSE"), join(resources, "Node-LICENSE.txt"));

  const cli = join(resources, "cobun");
  copyFileSync(join(root, "native", "cobun-desktop", "cli.sh"), cli);
  chmodSync(cli, 0o755);
  const installedVersion = execFileSync(cli, ["--version"], { encoding: "utf8" }).trim();
  if (installedVersion !== version)
    throw new Error("Installer payload and GitHub CLI archive have different versions.");

  if (distribution) distribution.app(app, work);
  else execFileSync("codesign", ["--force", "--sign", "-", app], { stdio: "inherit" });
  execFileSync("codesign", ["--verify", "--deep", "--strict", app], { stdio: "inherit" });

  mkdirSync(dirname(packagePath), { recursive: true });
  execFileSync("dmgbuild", [
    "-s",
    join(root, "native/cobun-desktop/dmg-settings.py"),
    "-D",
    "app=" + app,
    "-D",
    "renderer=" + join(root, "native/cobun-desktop/InstallerArtwork.swift"),
    "-D",
    "work=" + work,
    "CoBun",
    packagePath,
  ], { stdio: "inherit" });
  distribution?.image(packagePath);
  execFileSync("hdiutil", ["verify", packagePath], { stdio: "inherit" });
  console.log(packagePath);
} finally {
  rmSync(work, { force: true, recursive: true });
}
