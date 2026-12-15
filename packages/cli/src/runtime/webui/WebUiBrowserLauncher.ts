import { execFile } from "node:child_process";
import { windowsBrowserCommand } from "../SystemBrowser.js";
import { release } from "node:os";
import { promisify } from "node:util";
import { z } from "zod";
import { HIDDEN_CHILD_PROCESS_OPTIONS } from "@cobun-oven/shared";
import { sanitizeLocalWebUiUrl } from "../../workspace-protocol/ProjectHandoff.js";

const execFileAsync = promisify(execFile);
const LaunchUrlSchema = z
  .string()
  .max(2048)
  .transform(sanitizeLocalWebUiUrl)
  .pipe(z.string());

export interface WebUiBrowserLauncherOptions {
  platform?: NodeJS.Platform;
  execute?: (
    executable: string,
    args: string[],
  ) => Promise<void>;
}

/** A local Aqua session on Apple silicon with macOS 26+ can run the packaged WebKit host. */
export function supportsCoBunBrowser(
  platform = process.platform,
  kernel = release(),
  env = process.env,
  arch = process.arch,
): boolean {
  return platform === "darwin" && arch === "arm64" && Number.parseInt(kernel, 10) >= 25
    && !(env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY);
}

/** Request a browser launch for an authenticated loopback URL, without a shell or credential logs. */
export async function openAuthenticatedWebUi(
  value: string,
  options: WebUiBrowserLauncherOptions = {},
): Promise<boolean> {
  const parsed = LaunchUrlSchema.safeParse(value);
  if (!parsed.success) return false;
  const platform = options.platform ?? process.platform;
  if (platform !== "darwin" && platform !== "win32") return false;
  const execute = options.execute
    ?? (async (executable, args) => {
      await execFileAsync(executable, args, {
        ...HIDDEN_CHILD_PROCESS_OPTIONS,
        timeout: 5000,
        maxBuffer: 16 * 1024,
      });
    });
  try {
    if (platform === "win32") await execute(...windowsBrowserCommand(parsed.data));
    else await execute("/usr/bin/open", ["-b", "com.apple.Safari", parsed.data]);
    return true;
  } catch {
    // Optional desktop launchers may be unavailable. Never surface their
    // error text: native process errors can include the authentication URL.
    return false;
  }
}
