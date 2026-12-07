import { initializeHttpTransport } from "@cobun-oven/core";
import type { WebUiHandle, WebUiOptions } from "./WebUiContracts.js";
import { CoBunWebUiRuntime } from "./WebUiRuntime.js";

export { WEB_UI_PROJECT_ERROR_CODES } from "./WebUiContracts.js";

export type {
  WebUiHandle,
  WebUiOptions,
  WebUiProjectAction,
  WebUiProjectErrorCode,
  WebUiSettingsPatch,
} from "./WebUiContracts.js";

let activeRuntime: CoBunWebUiRuntime | undefined;
let lifecycle: Promise<void> = Promise.resolve();

function scheduleLifecycle<T>(action: () => Promise<T>): Promise<T> {
  const result = lifecycle.then(action);
  lifecycle = result.then(() => {}, () => {});
  return result;
}

/** Parse the local launch request, leaving SSH port forwarding to the client. */
export function parseWebUiArgs(rawArgs: string, environment: NodeJS.ProcessEnv = {}): {
  port?: number;
  open: boolean;
  browser?: true;
} {
  const args = rawArgs
    .split(/\s+/)
    .map((item) => item.trim())
    .filter(Boolean);
  let port: number | undefined;
  let open = true;
  let browser = false;

  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--open" || arg === "--no-open" || arg === "--browser") {
      open = arg !== "--no-open";
      browser = arg === "--browser";
      continue;
    }
    if (arg === "--port") {
      const next = args[index + 1];
      if (/^\d+$/.test(next || "")) {
        const parsed = Number(next);
        if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535) {
          port = parsed;
        }
        index++;
      }
      continue;
    }
    const match = arg.match(/^--port=(\d+)$/);
    const rawPort = match?.[1] || (/^\d+$/.test(arg) ? arg : undefined);
    if (rawPort) {
      const parsed = Number(rawPort);
      if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535) {
        port = parsed;
      }
    }
  }

  return {
    ...(browser ? { browser: true as const } : {}),
    port,
    open: open && !(environment.SSH_CONNECTION || environment.SSH_CLIENT || environment.SSH_TTY),
  };
}

/** Start or reuse the process-wide loopback Web UI runtime. */
export function startCoBunWebUi(
  options: WebUiOptions,
): Promise<WebUiHandle> {
  return scheduleLifecycle(async () => {
    initializeHttpTransport();
    const current = activeRuntime;
    if (current?.canReuse(options.port)) {
      current.updateOptions(options);
      return current.getHandle();
    }
    if (current?.hasActiveTurn) {
      throw new Error(
        "Wait for the active Web UI task to finish before restarting it.",
      );
    }
    activeRuntime = undefined;
    await current?.stop();

    const runtime = new CoBunWebUiRuntime(options);
    const handle = await runtime.start();
    activeRuntime = runtime;
    return handle;
  });
}

/** Replace active Web UI callbacks in-place without restarting the loopback server. */
export function updateCoBunWebUiOptions(options: WebUiOptions): boolean {
  if (!activeRuntime?.isRunning) return false;
  activeRuntime.updateOptions(options);
  return true;
}

/** Stop the active runtime without affecting a subsequently started instance. */
export function stopCoBunWebUi(): Promise<void> {
  return scheduleLifecycle(async () => {
    const runtime = activeRuntime;
    activeRuntime = undefined;
    await runtime?.stop();
  });
}
