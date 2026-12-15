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
export function currentWindowsInstallation(desktopEntry?: string): WindowsInstallation | undefined {
  if (
    process.platform !== "win32" || (process.arch !== "x64" && process.arch !== "arm64")
    || process.env.COBUN_WINDOWS_DESKTOP !== "1" || !process.env.COBUN_DESKTOP_CHAT_DIRECTORY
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
    return new WindowsInstallation(root, slot);
  } catch {
    return;
  }
}

// Windows locks running executables. Only change the launcher pointer after the new
// process reports an authenticated workspace URL, leaving the running slot intact.
export class WindowsInstallation {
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
        throw Error("Unexpected installation package.");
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

// Only run the validated Setup after explicit confirmation. Setup stages the runtime
// without registering a second app, touching shortcuts or changing the active slot.
async function extractRuntime(bytes: Buffer, directory: string): Promise<void> {
  const setup = join(directory, "CoBun-Setup.exe");
  writeFileSync(setup, bytes, { flag: "wx", flush: true });
  try {
    await new Promise<void>((resolve, reject) => {
      execFile(
        setup,
        [
          "/VERYSILENT",
          "/SUPPRESSMSGBOXES",
          "/NORESTART",
          "/SP-",
          "/COBUNSTAGE=1",
          "/DIR=" + directory,
        ],
        { cwd: directory, windowsHide: true, timeout: 120000 },
        error => error ? reject(error) : resolve(),
      );
    });
  } finally {
    rmSync(setup, { force: true, maxRetries: 3 });
  }
}
