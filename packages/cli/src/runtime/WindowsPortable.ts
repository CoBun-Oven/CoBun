import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { tryAcquireLocalWriterLock } from "@cobun-oven/shared";
import { z } from "zod";
import { launchCoBunProject } from "./ProjectLauncher.js";
import type { WebUiOptions } from "./webui/WebUiContracts.js";

const updates = ".cobun-updates";
const cli = "runtime/node_modules/@cobun-oven/cobun";
const desktopFiles = [
  "CoBun.exe",
  "CoBun.exe.config",
  "launch.mjs",
  "Microsoft.Web.WebView2.Core.dll",
  "Microsoft.Web.WebView2.WinForms.dll",
  "WebView2Loader.dll",
];
const manifest = z.object({ name: z.literal("@cobun-oven/cobun"), version: z.string() });

function regular(path: string): boolean {
  const info = lstatSync(path, { throwIfNoEntry: false });
  return !!info?.isFile() && info.nlink === 1;
}

function marker(path: string): string {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return "";
  if (!regular(path) || info.size > 32) throw Error("Invalid update marker.");
  return readFileSync(path, "utf8").trim();
}

function replaceMarker(path: string, value: string): void {
  const temp = path + "." + randomUUID();
  writeFileSync(temp, value + "\r\n", { flag: "wx", flush: true });
  try {
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

/** Resolve from the running package, never from a workspace or HTTP parameter. */
export function currentWindowsPortable(desktopEntry?: string): WindowsPortable | undefined {
  if (
    process.platform !== "win32" || process.arch !== "x64"
    || process.env.COBUN_WINDOWS_PORTABLE !== "1" || !process.env.COBUN_DESKTOP_CHAT_DIRECTORY
    || (!desktopEntry && (process.argv[2] !== "webui" || !process.argv[1]))
  ) return;
  try {
    const executable = realpathSync.native(process.execPath);
    const home = dirname(dirname(executable));
    if (
      executable !== join(home, "runtime/node.exe")
      || realpathSync.native(desktopEntry ?? process.argv[1])
        !== join(home, cli, desktopEntry ? "dist/desktop.js" : "dist/index.js")
    ) return;
    const slot = basename(dirname(home)) === updates ? basename(home) : "";
    if (slot !== "" && slot !== "a" && slot !== "b") return;
    const root = slot ? dirname(dirname(home)) : home;
    if (!regular(join(root, "Start-CoBun.cmd")) || !regular(join(root, "cobun.cmd"))) return;
    return new WindowsPortable(root, slot);
  } catch {
    return;
  }
}

// Windows locks running executables. Only change the launcher pointer after the new
// process reports an authenticated workspace URL, leaving the running slot intact.
export class WindowsPortable {
  public constructor(
    private readonly root: string,
    private readonly slot: "" | "a" | "b",
    private readonly unpack = extractRuntime,
    private readonly launch = launchCoBunProject,
  ) {}

  private directory(create: boolean): string {
    const path = join(this.root, updates);
    if (create) mkdirSync(path, { recursive: true });
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (info && !info.isDirectory()) throw Error("Invalid update directory.");
    return path;
  }

  public automatic(): boolean {
    return marker(join(this.directory(false), "automatic")) === "on";
  }

  public setAutomatic(enabled: boolean): void {
    replaceMarker(join(this.directory(true), "automatic"), enabled ? "on" : "off");
  }

  public async install(
    bytes: Buffer,
    version: string,
    workspace: Pick<WebUiOptions, "cwd" | "config" | "workspaceMode">,
    canActivate: () => boolean,
  ): Promise<string> {
    const directory = this.directory(true);
    const active = join(directory, "active");
    const lock = join(directory, "install.sqlite");
    if (lstatSync(lock, { throwIfNoEntry: false }) && !regular(lock)) throw Error("Invalid lock.");
    const release = tryAcquireLocalWriterLock(lock);
    if (!release) throw Error("Another installation is in progress.");
    let staging: string | undefined;
    try {
      const guard = () => {
        if (!canActivate() || marker(active) !== this.slot)
          throw Error("Workspace or version changed.");
      };
      guard();
      const next = this.slot === "a" ? "b" : "a";
      const destination = join(directory, next);
      staging = mkdtempSync(join(directory, "stage-"));
      await this.unpack(bytes, staging);
      const pkg = join(staging, cli, "package.json");
      const desktop = join(staging, "runtime/desktop");
      if (
        !regular(join(staging, "runtime/node.exe")) || !regular(join(staging, cli, "dist/index.js"))
        || desktopFiles.some(file => !regular(join(desktop, file)))
        || !regular(pkg)
        || manifest.parse(JSON.parse(readFileSync(pkg, "utf8"))).version !== version
      )
        throw Error("Unexpected portable package.");
      guard();
      writeFileSync(join(staging, ".managed"), "CoBun", { flag: "wx" });
      const prior = lstatSync(destination, { throwIfNoEntry: false });
      if (prior) {
        if (!prior.isDirectory() || marker(join(destination, ".managed")) !== "CoBun")
          throw Error("Unrecognized update folder.");
        rmSync(destination, { recursive: true });
      }
      renameSync(staging, destination);
      staging = undefined;
      const result = await this.launch(
        { action: "open", path: workspace.cwd },
        {
          entryPoint: join(destination, cli, "dist/index.js"),
          executable: join(destination, "runtime/node.exe"),
          language: workspace.config.language,
          restartMode: workspace.workspaceMode ?? "task",
          startupTimeoutMs: 45000,
          onReady: () => {
            guard();
            replaceMarker(active, next);
          },
        },
      );
      return result.url;
    } finally {
      release();
      if (staging) rmSync(staging, { recursive: true, force: true });
    }
  }
}

// Pass verified bytes through stdin. No downloaded shell code or interpolated paths.
function extractRuntime(bytes: Buffer, directory: string): Promise<void> {
  const root = process.env.SystemRoot;
  if (!root) throw Error("Windows system directory unavailable.");
  const command = join(root, "System32/WindowsPowerShell/v1.0/powershell.exe");
  return new Promise((resolve, reject) => {
    const child = execFile(command, ["-NoProfile", "-NonInteractive", "-Command", extractScript], {
      cwd: directory,
      windowsHide: true,
      timeout: 120000,
      env: {
        SystemRoot: root,
        WINDIR: root,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
        COBUN_STAGE: directory,
      },
    }, error => error ? reject(error) : resolve());
    child.stdin?.on("error", () => child.kill());
    child.stdin?.end(bytes);
  });
}

const extractScript = String.raw`
$ErrorActionPreference = 'Stop'
[void][Reflection.Assembly]::LoadWithPartialName('System.IO.Compression')
[void][Reflection.Assembly]::LoadWithPartialName('System.IO.Compression.FileSystem')
$stream = [IO.MemoryStream]::new()
[Console]::OpenStandardInput().CopyTo($stream)
$stream.Position = 0
$zip = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Read)
$size = 0L
if ($zip.Entries.Count -gt 30000) { throw 'Too many files' }
foreach ($entry in $zip.Entries) {
  $name = $entry.FullName.Replace('\','/')
  if ($name -cin @('CoBun/', 'CoBun/cobun.cmd', 'CoBun/Start-CoBun.cmd')) { continue }
  if (!$name.StartsWith('CoBun/runtime/', [StringComparison]::Ordinal)) { throw 'Unexpected path' }
  $relative = $name.Substring(6).TrimEnd('/')
  foreach ($part in $relative.Split('/')) {
    if (!$part -or $part -match '[. ]$|[:*?"<>|\x00-\x1f]|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)') { throw 'Invalid path' }
  }
  if ($name.EndsWith('/')) { continue }
  $size += $entry.Length
  if ($size -gt 536870912) { throw 'Archive too large' }
  $file = [IO.Path]::Combine($env:COBUN_STAGE, $relative)
  [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($file))
  [IO.Compression.ZipFileExtensions]::ExtractToFile($entry,$file,$false)
}
$zip.Dispose()
`;
