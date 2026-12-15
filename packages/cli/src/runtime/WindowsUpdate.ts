import { z } from "zod";
import { readCliVersion } from "./CliVersion.js";
import {
  compareSemanticVersions,
  findWindowsReleaseAsset,
  GitHubReleases,
  matchesReleaseAsset,
  releaseVersion,
  type ReleaseAsset,
} from "./GitHubReleases.js";
import type { WindowsInstallation } from "./WindowsInstallation.js";
import type { WebUiOptions } from "./webui/WebUiContracts.js";

export const WindowsUpdateRequest = z.discriminatedUnion("action", [
  z.object({ action: z.literal("read") }).strict(),
  z.object({ action: z.literal("check") }).strict(),
  z.object({ action: z.literal("setAutomatic"), enabled: z.boolean() }).strict(),
  z.object({ action: z.literal("download"), revision: z.number().int() }).strict(),
  z.object({ action: z.literal("install"), revision: z.number().int() }).strict(),
]);

type Phase =
  | "idle"
  | "checking"
  | "current"
  | "available"
  | "downloading"
  | "ready"
  | "opening"
  | "failed";
interface State {
  phase: Phase;
  revision: number;
  automatic: boolean;
  version: string;
  busy?: boolean;
  url?: string;
}

/** Single-flight checks and downloads. Activation always requires a separate user action. */
export class WindowsUpdate {
  private state: State = { phase: "idle", revision: 0, automatic: false, version: "" };
  private asset?: ReleaseAsset;
  private bytes?: Buffer;
  private timer?: NodeJS.Timeout;
  private pending?: AbortController;
  private stopped = false;

  public constructor(
    private readonly installation: Pick<
      WindowsInstallation,
      "automatic" | "setAutomatic" | "install"
    >,
    private readonly request: typeof fetch = fetch,
    private readonly current = readCliVersion(),
    private readonly arch: string = process.arch,
  ) {}

  public start(): void {
    try {
      if (this.installation.automatic()) this.schedule(true);
    } catch {
      this.change("failed");
    }
  }

  public stop(): void {
    this.stopped = true;
    clearInterval(this.timer);
    this.pending?.abort();
    this.bytes = undefined;
  }

  public get installing(): boolean {
    return this.state.phase === "opening";
  }

  private change(
    phase: Phase,
    version = this.state.version,
    automatic = this.state.automatic,
  ): void {
    this.state = { phase, revision: this.state.revision + 1, version, automatic };
  }

  private schedule(enabled: boolean): void {
    clearInterval(this.timer);
    this.change(this.state.phase, this.state.version, enabled);
    if (!enabled) {
      if (this.pending) {
        this.pending.abort();
        this.pending = undefined;
        this.change(this.asset ? "available" : "idle");
      }
      return;
    }
    const check = () => {
      if (!this.stopped && !this.pending && !this.installing && this.installation.automatic())
        void this.prepare(true);
    };
    this.timer = setInterval(() => {
      try {
        check();
      } catch {
        this.change("failed");
      }
    }, 86400000);
    this.timer.unref();
    if (!this.bytes) check();
  }

  private async prepare(download: boolean, existing = false): Promise<void> {
    const controller = new AbortController();
    this.pending = controller;
    const releases = new GitHubReleases((url, options) => this.request(url, {
      ...options,
      signal: AbortSignal.any([controller.signal, ...(options?.signal ? [options.signal] : [])]),
    }), 15000);
    try {
      if (!existing) {
        this.change("checking", "");
        const latest = await releases.latest();
        controller.signal.throwIfAborted();
        const version = releaseVersion(latest);
        if (!version || latest.prerelease || !/^\d+\.\d+\.\d+$/.test(version))
          throw Error("Invalid release.");
        if (compareSemanticVersions(version, this.current) <= 0) {
          this.asset = undefined;
          this.bytes = undefined;
          this.change("current");
          return;
        }
        const asset = findWindowsReleaseAsset(latest, this.arch);
        if (!asset) throw Error("Windows build unavailable.");
        if (this.bytes && matchesReleaseAsset(this.bytes, asset)) {
          this.change("ready", version);
          return;
        }
        this.bytes = undefined;
        this.asset = asset;
        this.change("available", version);
      }
      if (download && this.asset) {
        this.change("downloading");
        const bytes = await releases.download(this.asset);
        controller.signal.throwIfAborted();
        this.bytes = bytes;
        this.change("ready");
      }
    } catch {
      if (!controller.signal.aborted) this.change("failed", "");
    } finally {
      if (this.pending === controller) this.pending = undefined;
    }
  }

  public async perform(
    action: z.infer<typeof WindowsUpdateRequest>,
    workspace: Pick<WebUiOptions, "cwd" | "config" | "workspaceMode">,
    canActivate: () => boolean,
  ): Promise<State> {
    if (this.stopped || this.installing || action.action === "read") return this.state;
    if ("revision" in action && action.revision !== this.state.revision) return this.state;
    if (action.action === "setAutomatic") {
      this.installation.setAutomatic(action.enabled);
      this.schedule(action.enabled);
    } else if (!this.pending) {
      if (action.action === "check") void this.prepare(this.state.automatic);
      if (action.action === "download" && this.state.phase === "available")
        void this.prepare(true, true);
      if (action.action === "install" && this.state.phase === "ready" && this.bytes && this.asset) {
        if (!canActivate()) return { ...this.state, busy: true };
        this.change("opening");
        try {
          const latest = await new GitHubReleases(this.request, 15000).forVersion(
            this.state.version,
          );
          const asset = findWindowsReleaseAsset(latest, this.arch);
          if (!asset || !matchesReleaseAsset(this.bytes, asset) || !canActivate() || this.stopped)
            throw Error("Update changed.");
          const url = await this.installation.install(
            this.bytes,
            this.state.version,
            workspace,
            () => !this.stopped && canActivate(),
          );
          return { ...this.state, url };
        } catch {
          this.change("failed", "");
        }
      }
    }
    return this.state;
  }
}
