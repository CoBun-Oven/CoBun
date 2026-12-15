import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveNpmInvocation } from "./npm-runner.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const [archive, destination = "output/windows", localNode] = process.argv.slice(2);
if (!archive)
  throw new Error("Expected a CoBun CLI tarball, output directory and optional Node ZIP.");
const { version } = JSON.parse(readFileSync(join(root, "packages/cli/package.json"), "utf8"));
if (!/^\d+\.\d+\.\d+(?:-preview\.[1-9]\d*)?$/.test(version))
  throw new Error("Invalid release version.");
const nodeVersion = "v24.24.0";
const runtime = `node-${nodeVersion}-win-x64`;
const digest = "97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc";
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
  renameSync(join(work, runtime, "node.exe"), join(bin, "node.exe"));
  renameSync(join(work, runtime, "LICENSE"), join(bin, "Node-LICENSE.txt"));
  const npm = resolveNpmInvocation([
    "install",
    "--prefix",
    bin,
    "--omit=dev",
    "--ignore-scripts",
    "--no-fund",
    "--no-audit",
    "--no-package-lock",
    "--no-save",
    resolve(archive),
  ]);
  execFileSync(npm.command, npm.args, { stdio: "inherit" });
  const modules = join(bin, "node_modules");
  const cli = join(modules, "@cobun-oven/cobun");
  const manifest = JSON.parse(readFileSync(join(cli, "package.json"), "utf8"));
  if (manifest.name !== "@cobun-oven/cobun" || manifest.version !== version)
    throw new Error("Expected the matching CoBun CLI package.");
  // Only remove known development trees. Keep dependency licenses and runtime exports.
  for (const name of [
    ".bin",
    ".package-lock.json",
    "zod/src",
    "@xterm/xterm/src",
    "@xterm/xterm/lib/xterm.js.map",
    "@xterm/xterm/lib/xterm.mjs.map",
  ]) {
    rmSync(join(modules, name), { recursive: true, force: true });
  }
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
    "-c",
    "Release",
    "-p:Version=" + version,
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
    ], { stdio: "inherit" });
    const setup = "CoBun-" + version + "-Windows-x64-Setup.exe";
    const path = join(output, setup);
    writeFileSync(path + ".sha256", sha256(readFileSync(path)) + "  " + setup + "\n");
    console.log(path);
  }
  const filename = "CoBun-" + version + "-Windows-x64" + (version.includes("-") ? "-preview" : "")
    + ".zip";
  if (process.platform === "win32") {
    // Windows tar can crash while writing ZIPs. Use the Windows ZIP implementation.
    execFileSync("pwsh.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "[IO.Compression.ZipFile]::CreateFromDirectory('CoBun', 'portable.zip', [IO.Compression.CompressionLevel]::Optimal, $true)",
    ], { cwd: work });
    renameSync(join(work, "portable.zip"), join(work, filename));
  } else {
    execFileSync(tar, ["-acf", filename, "CoBun"], { cwd: work });
  }
  const zip = join(output, filename);
  renameSync(join(work, filename), zip);
  writeFileSync(zip + ".sha256", sha256(readFileSync(zip)) + "  " + filename + "\n");
  console.log(zip);
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 4 });
}
