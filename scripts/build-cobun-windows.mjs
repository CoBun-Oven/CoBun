import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { installDesktopRuntime } from "./desktop-runtime.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const [archive, destination = "output/windows", localNode, arch = process.arch] = process.argv
  .slice(2);
if (!archive)
  throw new Error("Expected a CoBun CLI tarball, output directory and optional Node ZIP.");
const { version } = JSON.parse(readFileSync(join(root, "packages/cli/package.json"), "utf8"));
if (!/^\d+\.\d+\.\d+(?:-preview\.[1-9]\d*)?$/.test(version))
  throw new Error("Invalid release version.");
const nodeVersion = "v26.15.0";
if (arch !== "arm64" && arch !== "x64") throw Error("Unsupported Windows architecture.");
const runtime = "node-" + nodeVersion + "-win-" + arch;
const digest = arch === "arm64"
  ? "bc314197252db356d936f0e3d9c5e6f7fe3440769d1e34360994dae99cbdf32b"
  : "879421a4c4fc4c77a55c8e12ac1e1dadb3c4d4a52292d89d86a853468ba97f53";
const tar = process.platform === "win32" ? join(process.env.SystemRoot, "System32/tar.exe") : "tar";
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

async function downloadRuntime() {
  const response = await fetch(`https://nodejs.org/dist/${nodeVersion}/${runtime}.zip`, {
    signal: AbortSignal.timeout(120000),
  });
  if (!response.ok) throw new Error("Windows Node download failed: " + response.status);
  return Buffer.from(await response.arrayBuffer());
}

const bytes = localNode ? readFileSync(localNode) : await downloadRuntime();
if (sha256(bytes) !== digest) throw new Error("Windows Node ZIP checksum mismatch.");
const output = resolve(destination);
mkdirSync(output, { recursive: true });
const work = mkdtempSync(join(output, "build-"));
try {
  const app = join(work, "CoBun");
  const bin = join(app, "runtime");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(work, "node.zip"), bytes);
  // The Windows and macOS system tar commands both use libarchive.
  execFileSync(tar, ["-xf", "node.zip", runtime + "/node.exe", runtime + "/LICENSE"], {
    cwd: work,
  });
  copyFileSync(join(work, runtime, "node.exe"), join(bin, "node.exe"));
  copyFileSync(join(work, runtime, "LICENSE"), join(bin, "Node-LICENSE.txt"));
  installDesktopRuntime(resolve(archive), bin);
  const modules = join(bin, "node_modules");
  const cli = join(modules, "@cobun-oven/cobun");
  for (const name of ["CoBun Browser.app", "safari-extension"]) {
    rmSync(join(cli, "dist", name), { recursive: true, force: true });
  }
  for (const path of readdirSync(modules, { recursive: true })) {
    if (
      /(^|[\\/])(tests?|__tests__|fixtures|\.cobun|\.git|\.npmrc|\.env(?:\..*)?)$|\.(map|pem|key|pfx)$/i
        .test(path)
    ) throw new Error("Unexpected development or private file in Windows runtime: " + path);
  }
  for (const name of ["cobun.cmd", "Start-CoBun.cmd"]) {
    const body = readFileSync(join(root, "native/windows", name), "utf8");
    writeFileSync(join(app, name), body.replace(/\r?\n/g, "\r\n"));
  }
  // Keep the native host inside runtime so the existing A/B updater can install it too.
  const project = join(root, "native/windows/desktop");
  const desktop = join(bin, "desktop");
  execFileSync("dotnet", ["restore", project, "--locked-mode"], { stdio: "inherit" });
  execFileSync("dotnet", [
    "build",
    project,
    "--no-restore",
    "--no-incremental",
    "-c",
    "Release",
    "-p:Version=" + version,
    "-p:CoBunArch=" + arch,
    "--output",
    join(work, "host"),
  ], { stdio: "inherit" });
  mkdirSync(desktop);
  for (const file of [
    "CoBun.exe",
    "CoBun.exe.config",
    "Microsoft.Web.WebView2.Core.dll",
    "Microsoft.Web.WebView2.WinForms.dll",
    "WebView2Loader.dll",
    "WebView2-LICENSE.txt",
  ]) copyFileSync(join(work, "host", file), join(desktop, file));
  copyFileSync(join(root, "native/cobun-desktop/launch.mjs"), join(desktop, "launch.mjs"));
  for (const path of [
    join(bin, "node.exe"),
    join(desktop, "CoBun.exe"),
    join(desktop, "WebView2Loader.dll"),
  ]) {
    const pe = readFileSync(path);
    const header = pe.readUInt32LE(60);
    if (
      pe.readUInt32LE(header) !== 0x4550
      || pe.readUInt16LE(header + 4) !== (arch === "arm64" ? 0xaa64 : 0x8664)
    )
      throw Error("Wrong architecture in " + path);
  }
  if (process.platform === "win32") {
    execFileSync("pwsh.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-File",
      join(root, "native/windows/build-setup.ps1"),
      "-SourceRoot",
      work,
      "-Destination",
      output,
      "-Version",
      version,
      "-Architecture",
      arch,
    ], { stdio: "inherit" });
    const setup = "CoBun-" + version + "-Windows-" + arch + "-Setup.exe";
    const path = join(output, setup);
    writeFileSync(path + ".sha256", sha256(readFileSync(path)) + "  " + setup + "\n");
    console.log(path);
  } else {
    console.log("Verified Windows " + arch + " payload. Setup production requires Windows.");
  }
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 4 });
}
