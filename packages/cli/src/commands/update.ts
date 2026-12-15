import readline from "readline";
import picocolors from "picocolors";
import { z } from "zod";
import { redactSecrets } from "@cobun-oven/shared";
import {
  defaultUpdateChannel,
  UpdateChannelSchema,
  UpdateManager,
  type PreparedCliUpdate,
  type UpdateChannel,
  type UpdateCheck,
} from "../runtime/UpdateManager.js";
import { releasePage } from "../runtime/GitHubReleases.js";

const UpdateCommandOptionsSchema = z
  .object({
    check: z.boolean().prefault(false),
    yes: z.boolean().prefault(false),
    json: z.boolean().prefault(false),
    channel: UpdateChannelSchema.optional(),
  })
  .strict();

export interface UpdateCommandOptions {
  check?: boolean;
  yes?: boolean;
  json?: boolean;
  channel?: UpdateChannel;
}

export interface UpdateCommandDependencies {
  manager?: Pick<UpdateManager, "check" | "prepareInstall" | "readInstalledVersion">;
  interactive?: boolean;
  confirm?: (prompt: string) => Promise<boolean>;
  write?: (text: string) => void;
  beforeInstall?: () => void;
  afterInstall?: () => void;
}

export interface UpdateCommandResult {
  check: UpdateCheck;
  installed: boolean;
  /** The package on disk is newer than this still-running process. */
  restartRequired: boolean;
  channel: UpdateChannel;
  rollback?: "not-needed" | "succeeded" | "failed";
}

/** Check GitHub Releases and update the running CLI installation after confirmation. */
export async function runUpdate(
  currentVersion: string,
  rawOptions: UpdateCommandOptions,
  dependencies: UpdateCommandDependencies = {},
): Promise<UpdateCommandResult> {
  const input = UpdateCommandOptionsSchema.parse(rawOptions);
  const options = { ...input, channel: input.channel ?? defaultUpdateChannel(currentVersion) };
  const manager = dependencies.manager ?? new UpdateManager();
  const write = dependencies.write ?? ((text: string) => console.log(text));
  const check = await withMirrorHint(() => manager.check(currentVersion, options.channel));

  if (!check.updateAvailable) {
    const result = {
      check,
      installed: false,
      restartRequired: false,
      channel: options.channel,
    };
    write(
      options.json
        ? JSON.stringify({ schemaVersion: 1, ...result })
        : picocolors.green(
          `✔ CoBun ${check.currentVersion} is already up to date.`,
        ),
    );
    return result;
  }

  // A previous /update may already have replaced the global package while this
  // process is still executing its old in-memory code. Do not reinstall it or
  // claim that the live TUI/Web UI has hot-updated.
  let latestAlreadyInstalled = false;
  try {
    latestAlreadyInstalled = manager.readInstalledVersion() === check.latestVersion;
  } catch {
    // npx and project-local invocations might not have a global package yet.
    // Installation will verify the running executable before replacing anything.
  }
  if (latestAlreadyInstalled) {
    const result = {
      check,
      installed: false,
      restartRequired: true,
      channel: options.channel,
    };
    write(
      options.json
        ? JSON.stringify({ schemaVersion: 1, ...result })
        : picocolors.yellow(
          `● CoBun ${check.latestVersion} is installed, but this process is still ${check.currentVersion}. Exit and relaunch CoBun, then reopen /webui.`,
        ),
    );
    return result;
  }

  if (check.installation === "desktop" || options.check || (options.json && !options.yes)) {
    const result = {
      check,
      installed: false,
      restartRequired: false,
      channel: options.channel,
    };
    write(
      options.json
        ? JSON.stringify({ schemaVersion: 1, ...result })
        : availableMessage(check),
    );
    return result;
  }

  let confirmed = options.yes;
  if (!confirmed) {
    const interactive = dependencies.interactive ?? Boolean(process.stdin.isTTY);
    if (!interactive) {
      throw new Error(
        "Updating requires an interactive confirmation or the explicit --yes flag.",
      );
    }
    const confirm = dependencies.confirm ?? confirmUpdate;
    confirmed = await confirm(
      `Update CoBun ${check.currentVersion} → ${check.latestVersion}? [y/N] `,
    );
  }

  if (!confirmed) {
    write(picocolors.yellow("⚠ Update cancelled."));
    return {
      check,
      installed: false,
      restartRequired: false,
      channel: options.channel,
    };
  }

  const prepared = await withMirrorHint(() => manager.prepareInstall(check));
  try {
    dependencies.beforeInstall?.();
    installAndVerify(prepared, check, !options.json);
  } finally {
    try {
      prepared.dispose();
    } finally {
      dependencies.afterInstall?.();
    }
  }
  const result = {
    check,
    installed: true,
    restartRequired: true,
    channel: options.channel,
    rollback: "not-needed" as const,
  };
  write(
    options.json
      ? JSON.stringify({ schemaVersion: 1, ...result })
      : picocolors.green(
        `✔ CoBun ${check.latestVersion} was installed and verified. This process is still ${check.currentVersion}; exit and relaunch CoBun, then reopen /webui.`,
      ),
  );
  return result;
}

function installAndVerify(
  prepared: PreparedCliUpdate,
  check: UpdateCheck,
  inheritOutput: boolean,
): void {
  try {
    prepared.install(inheritOutput);
    const installedVersion = prepared.readInstalledVersion();
    if (installedVersion !== check.latestVersion) {
      throw new Error(
        `The local CLI reported CoBun ${installedVersion} after installing ${check.latestVersion}.`,
      );
    }
  } catch (error: unknown) {
    let restored = false;
    try {
      prepared.restore(inheritOutput);
      restored = prepared.readInstalledVersion() === check.currentVersion;
    } catch {
      // The release URL below gives the user a manual recovery path.
    }
    const detail = redactSecrets(error instanceof Error ? error.message : String(error))
      .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 2_000);
    const recovery = restored
      ? `CoBun ${check.currentVersion} was restored.`
      : `Automatic rollback failed. Reinstall the CLI archive from ${
        releasePage(check.currentVersion)
      }.`;
    throw new Error(`CoBun update did not complete: ${detail} ${recovery}`, { cause: error });
  }
}

function availableMessage(check: UpdateCheck): string {
  const heading = picocolors.yellow("● Update available:")
    + ` ${check.currentVersion} → ${check.latestVersion}`;
  const next = check.installation === "desktop"
    ? `Choose CoBun → Check for Updates… in the Mac app. It updates both CoBun.app and cobun.
  Manual download: ${check.downloadUrl ?? check.releaseUrl}`
    : `Run ${picocolors.cyan("cobun update")} in a terminal, then restart CoBun and reopen ${
      picocolors.cyan("/webui")
    }.`;
  return heading + "\n  " + next;
}

async function confirmUpdate(prompt: string): Promise<boolean> {
  const interfaceInstance = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    const answer = await new Promise<string>((resolve) =>
      interfaceInstance.question(prompt, resolve)
    );
    return /^(?:y|yes)$/i.test(answer.trim());
  } finally {
    interfaceInstance.close();
  }
}

const GITHUB_NETWORK_ERROR =
  /fetch failed|timeout|timed out|abort|econn|enotfound|ehostunreach|network|socket|could not read the cobun github release/i;

async function withMirrorHint<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    if (!GITHUB_NETWORK_ERROR.test(detail)) throw error;
    throw new Error(
      `${detail} If GitHub is slow or unreachable, update the CLI via an npm mirror: npm install --global @cobun-oven/cobun@latest --registry=https://registry.npmmirror.com`,
      { cause: error },
    );
  }
}
