import { execFile, execFileSync } from "node:child_process";
import { lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { tryAcquireLocalWriterLock } from "@cobun-oven/session";
import { HIDDEN_CHILD_PROCESS_OPTIONS } from "@cobun-oven/shared";
import { cnbAsset, downloadMacInstaller, macUpdateFeed } from "./MacUpdateFeed.js";
import { cleanupStaleDesktopUpdateCache, stageDesktopArchive } from "./DesktopUpdateArchive.js";
import {
  compareSemanticVersions,
  findReleaseAsset,
  GitHubReleases,
  releasePage,
  releaseVersion,
  SemanticVersionSchema,
  type Release,
  type ReleaseAsset,
} from "./GitHubReleases.js";

export const UpdateChannelSchema = z.enum(["stable", "beta", "preview"]);
export type UpdateChannel = z.infer<typeof UpdateChannelSchema>;

const previewVersion = /^(\d+\.\d+\.\d+)-preview\.([1-9]\d*)$/;

/** Previews follow their own release line. A stable installation never opts in implicitly. */
export function defaultUpdateChannel(currentVersion: string): UpdateChannel {
  return previewVersion.test(currentVersion) ? "preview" : "stable";
}

export const UpdateCheckSchema = z.object({
  currentVersion: SemanticVersionSchema,
  latestVersion: SemanticVersionSchema,
  updateAvailable: z.boolean(),
  installation: z.enum(["cli", "desktop"]),
  releaseUrl: z.url(),
  downloadUrl: z.url().optional(),
  downloadSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
});
export type UpdateCheck = z.infer<typeof UpdateCheckSchema>;

export interface NpmCommandOptions {
  timeoutMs: number;
  inheritOutput: boolean;
  cwd?: string;
  npmPrefix?: string;
}

export type NpmCommandRunner = (
  executable: string,
  args: string[],
  options: NpmCommandOptions,
) => string;

export interface UpdateManagerOptions {
  platform?: NodeJS.Platform;
  run?: NpmCommandRunner;
  request?: typeof fetch;
  timeoutMs?: number;
  windowsCommandShell?: string;
  desktopArch?: "arm64" | "x64";
  entryFile?: string;
}

export interface PreparedCliUpdate {
  install(inheritOutput: boolean): void;
  restore(inheritOutput: boolean): void;
  readInstalledVersion(): string;
  dispose(): void;
}

/** Discover releases and update the installation that is currently running. */
export class UpdateManager {
  private readonly executable: string;
  private readonly argumentPrefix: string[];
  private readonly run: NpmCommandRunner;
  private readonly request: typeof fetch;
  private readonly releases: GitHubReleases;
  private readonly timeoutMs: number;
  private readonly platform: NodeJS.Platform;
  private readonly desktopArch: "arm64" | "x64" | undefined;
  private readonly entryFile: string | undefined;

  constructor(options: UpdateManagerOptions = {}) {
    this.platform = options.platform ?? process.platform;
    this.executable = this.platform === "win32"
      ? (options.windowsCommandShell ?? process.env.ComSpec ?? "cmd.exe")
      : "npm";
    this.argumentPrefix = this.platform === "win32" ? ["/d", "/s", "/c", "npm.cmd"] : [];
    this.run = options.run ?? runNpmCommand;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.request = options.request ?? fetch;
    this.releases = new GitHubReleases(this.request, this.timeoutMs);
    this.desktopArch = options.desktopArch ?? desktopArchitecture(this.platform);
    this.entryFile = options.entryFile ?? process.argv[1];
  }

  public async check(
    currentVersion: string,
    channel: UpdateChannel = defaultUpdateChannel(currentVersion),
  ): Promise<UpdateCheck> {
    if (packagedMac(this.platform) && channel !== "beta") {
      return (await this.nativeUpdate("check", currentVersion, channel)).check;
    }
    return (await this.resolveUpdate(currentVersion, channel)).check;
  }

  /** The installed terminal entry point shares the app's trust policy, cache and writer lock. */
  private async nativeUpdate(
    action: "check" | "stage",
    version: string,
    channel: UpdateChannel,
    directory = join(homedir(), "Library", "Caches", "CoBunDesktopUpdates"),
  ): Promise<{ check: UpdateCheck; installerPath?: string }> {
    const current = SemanticVersionSchema.parse(version);
    if (channel !== "stable" && (channel !== "preview" || !previewVersion.test(current))) {
      throw new Error("Use a stable or matching preview channel for Mac updates.");
    }
    const args = [action, current, directory];
    if (channel === "stable") args.push("--stable");
    const { stdout } = await promisify(execFile)(
      join(dirname(process.execPath), "cobun-updater"),
      args,
      {
        env: { PATH: "/usr/bin:/bin", HOME: homedir() },
        maxBuffer: 16 * 1024,
        timeout: action === "check" ? 20_000 : 680_000,
      },
    );
    const { check, installerPath } = z.strictObject({
      schemaVersion: z.literal(1),
      check: UpdateCheckSchema.extend({
        currentVersion: z.literal(current),
        installation: z.literal("desktop"),
        downloadSha256: z.string().regex(/^[a-f0-9]{64}$/),
      }),
      installerPath: z.literal(join(directory, "CoBun.dmg")).nullable(),
    }).parse(JSON.parse(stdout));
    if (Boolean(installerPath) !== (action === "stage" && check.updateAvailable))
      throw new Error("Inconsistent Mac update result.");
    return installerPath ? { check, installerPath } : { check };
  }

  private async resolveUpdate(
    currentVersion: string,
    channel: UpdateChannel,
  ): Promise<{ check: UpdateCheck; asset: ReleaseAsset | undefined; preferCNB: boolean }> {
    const current = SemanticVersionSchema.parse(currentVersion);
    UpdateChannelSchema.parse(channel);
    const feed = this.desktopArch && channel !== "beta"
      ? await macUpdateFeed(this.request, this.timeoutMs)
      : undefined;
    const preferCNB = feed?.preferCNB ?? false;
    const release = channel === "stable"
      ? feed?.stable ?? await this.releases.latest()
      : await this.latestIncludingBeta(channel === "preview" ? current : undefined, feed?.releases);
    const latest = releaseVersion(release);
    if (
      !latest
      || (channel === "stable" && (release.prerelease || latest.split("+")[0].includes("-")))
    ) {
      throw new Error("GitHub did not return a published CoBun release for this channel.");
    }

    const updateAvailable = compareSemanticVersions(latest, current) > 0;
    const asset = findReleaseAsset(release, this.desktopArch);
    const releaseUrl = releasePage(latest);
    if (updateAvailable && !asset) {
      throw new Error(
        `CoBun ${latest} has no verified archive for this installation. See ${releaseUrl}.`,
      );
    }
    const check: UpdateCheck = {
      currentVersion: current,
      latestVersion: latest,
      updateAvailable,
      installation: this.desktopArch ? "desktop" : "cli",
      releaseUrl,
      downloadUrl: preferCNB && asset ? cnbAsset(asset).url : asset?.url,
      downloadSha256: asset?.digest,
    };
    return { check, asset, preferCNB };
  }

  private async latestIncludingBeta(preview?: string, catalog?: Release[]): Promise<Release> {
    const line = preview && previewVersion.exec(preview)?.[1];
    if (preview && !line) throw new Error("The preview channel requires a preview build.");
    const releases = catalog ?? await this.releases.recent();
    const versions = releases.flatMap(release => {
      const version = releaseVersion(release);
      if (!version || !findReleaseAsset(release, this.desktopArch)) return [];
      if (line) {
        const candidate = previewVersion.exec(version);
        if (candidate ? candidate[1] !== line : release.prerelease || version.includes("-"))
          return [];
      }
      return [{ version, release }];
    });
    versions.sort((left, right) => compareSemanticVersions(right.version, left.version));
    const release = versions[0]?.release;
    if (!release)
      throw new Error("GitHub did not return a published CoBun archive for this installation.");
    return release;
  }

  /** Prepare the verified installer for a later, explicit user action. */
  public async stageDesktopInstaller(
    currentVersion: string,
    cacheDirectory = join(homedir(), "Library", "Caches", "CoBunDesktopUpdates"),
    channel: UpdateChannel = defaultUpdateChannel(currentVersion),
  ): Promise<{ check: UpdateCheck; installerPath?: string }> {
    if (!this.desktopArch) throw new Error("Open CoBun Desktop to download a macOS update.");
    if (packagedMac(this.platform))
      return this.nativeUpdate("stage", currentVersion, channel, cacheDirectory);
    const { check, asset, preferCNB } = await this.resolveUpdate(currentVersion, channel);
    if (!check.updateAvailable || !asset) {
      await cleanupStaleDesktopUpdateCache(cacheDirectory, { removeInstaller: true });
      return { check };
    }
    const installerPath = await stageDesktopArchive(
      cacheDirectory,
      asset,
      () => downloadMacInstaller(this.request, asset, preferCNB, this.timeoutMs),
    );
    return { check, installerPath };
  }

  /** Read the version on disk behind this executable, even if the live process is older. */
  public readInstalledVersion(): string {
    if (!this.entryFile) throw new Error("The running CoBun installation could not be located.");
    return readPackageVersion(dirname(dirname(realpathSync.native(this.entryFile))));
  }

  /** Verify both archives before allowing any changes to the global install. */
  public async prepareInstall(check: UpdateCheck): Promise<PreparedCliUpdate> {
    if (this.desktopArch)
      throw new Error(
        "Update the desktop app and its CLI together using Check for Updates in CoBun.",
      );
    const installation = this.globalInstall();
    this.verifyEntry(installation.entry, this.entryFile);
    const [target, previous] = await Promise.all([
      this.releases.forVersion(check.latestVersion),
      this.releases.forVersion(check.currentVersion),
    ]);
    const archive = findReleaseAsset(target);
    const backup = findReleaseAsset(previous);
    if (
      !archive || !backup || archive.url !== check.downloadUrl
      || archive.digest !== check.downloadSha256
    ) {
      throw new Error(
        "A verified update and rollback archive are required. See " + check.releaseUrl + ".",
      );
    }

    const [upgradeBytes, rollbackBytes] = await Promise.all([
      this.releases.download(archive),
      this.releases.download(backup),
    ]);
    const directory = mkdtempSync(join(tmpdir(), "cobun-update-"));
    let unlock: (() => void) | undefined;
    const dispose = () => {
      try {
        unlock?.();
      } finally {
        rmSync(directory, { force: true, recursive: true });
      }
    };
    try {
      writeFileSync(join(directory, archive.name), upgradeBytes, { mode: 0o600 });
      writeFileSync(join(directory, backup.name), rollbackBytes, { mode: 0o600 });
      unlock = tryAcquireLocalWriterLock(
        join(dirname(installation.directory), ".cobun-update.lock"),
      );
      if (!unlock) throw new Error("Another CoBun update is already in progress.");
      this.verifyEntry(installation.entry, this.entryFile);
      if (readPackageVersion(installation.directory) !== check.currentVersion) {
        throw new Error("CoBun changed on disk during the update check. Restart it and try again.");
      }
      const apply = (name: string, inheritOutput: boolean) =>
        this.run(this.executable, [
          ...this.argumentPrefix,
          "install",
          "--global",
          "--ignore-scripts",
          "--no-audit",
          "--no-fund",
          "./" + name,
        ], {
          cwd: directory,
          npmPrefix: installation.prefix,
          timeoutMs: Math.max(this.timeoutMs, 120_000),
          inheritOutput,
        });
      return {
        install: inheritOutput => {
          apply(archive.name, inheritOutput);
        },
        restore: inheritOutput => {
          apply(backup.name, inheritOutput);
        },
        readInstalledVersion: () => {
          const version = readPackageVersion(installation.directory);
          const reportedVersion = this.run(process.execPath, [installation.entry, "--version"], {
            timeoutMs: this.timeoutMs,
            inheritOutput: false,
          }).trim();
          if (version !== reportedVersion)
            throw new Error("The installed CoBun CLI reported a different version.");
          return version;
        },
        dispose,
      };
    } catch (error) {
      dispose();
      throw error;
    }
  }

  /** Select the global install containing this executable and pin npm to its prefix. */
  public prepareUninstall(entryFile: string): { directory: string; remove: () => void } {
    const { prefix, directory, entry } = this.globalInstall();
    this.verifyEntry(entry, entryFile);
    return {
      directory,
      remove: () => {
        this.verifyEntry(entry, entryFile);
        this.run(this.executable, [
          ...this.argumentPrefix,
          "uninstall",
          "--global",
          "--ignore-scripts",
          "--no-audit",
          "--no-fund",
          "@cobun-oven/cobun",
        ], {
          cwd: dirname(process.execPath),
          npmPrefix: prefix,
          timeoutMs: Math.max(this.timeoutMs, 120_000),
          inheritOutput: false,
        });
        if (lstatSync(directory, { throwIfNoEntry: false })) {
          throw new Error("npm left the CoBun installation in place.");
        }
      },
    };
  }

  private globalInstall() {
    const prefix = z.string().trim().refine(isAbsolute, "expected an absolute npm prefix").parse(
      this.run(this.executable, [...this.argumentPrefix, "prefix", "--global"], {
        cwd: dirname(process.execPath),
        timeoutMs: this.timeoutMs,
        inheritOutput: false,
      }),
    );
    const directory = join(
      prefix,
      this.platform === "win32" ? "" : "lib",
      "node_modules",
      "@cobun-oven",
      "cobun",
    );
    return { prefix, directory, entry: join(directory, "dist", "index.js") };
  }

  private verifyEntry(expected: string, running: string | undefined): void {
    if (
      !running || !lstatSync(running, { throwIfNoEntry: false })
      || !lstatSync(expected, { throwIfNoEntry: false })
      || relative(realpathSync.native(running), realpathSync.native(expected)) !== ""
    ) {
      throw new Error(
        "Run the cobun executable from the npm global installation you want to manage. "
          + "For other installations, use your package manager or download from the CoBun GitHub release.",
      );
    }
  }
}

function packagedMac(platform: NodeJS.Platform): boolean {
  if (platform !== "darwin") return false;
  const macOS = dirname(process.execPath);
  const contents = dirname(macOS);
  return basename(macOS) === "MacOS" && basename(contents) === "Contents"
    && basename(dirname(contents)) === "CoBun.app";
}

function desktopArchitecture(platform: NodeJS.Platform): "arm64" | "x64" | undefined {
  if (platform !== "darwin" || (process.arch !== "arm64" && process.arch !== "x64")) return;
  if (packagedMac(platform) || process.env.COBUN_DESKTOP_RUNTIME === "1") return process.arch;
}

function readPackageVersion(directory: string): string {
  const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8")) as unknown;
  return z.object({ name: z.literal("@cobun-oven/cobun"), version: SemanticVersionSchema }).parse(
    manifest,
  )
    .version;
}

function runNpmCommand(
  executable: string,
  args: string[],
  options: NpmCommandOptions,
): string {
  return execFileSync(executable, args, {
    ...HIDDEN_CHILD_PROCESS_OPTIONS,
    encoding: "utf8",
    timeout: options.timeoutMs,
    cwd: options.cwd,
    env: options.npmPrefix ? { ...process.env, npm_config_prefix: options.npmPrefix } : process.env,
    stdio: options.inheritOutput
      ? ["ignore", "inherit", "inherit"]
      : ["ignore", "pipe", "pipe"],
  });
}
