import { spawn } from "node:child_process";
import {
  HIDDEN_CHILD_PROCESS_OPTIONS,
  buildInheritedChildEnvironment,
  redactSecrets,
} from "@cobun-oven/shared";
import { z } from "zod";
import { DaemonMetadataSchema } from "./LocalDaemonState.js";

const ROOT_ENV = "COBUN_DAEMON_STARTUP_ROOT";
const STARTUP_TIMEOUT_MS = 10_000;
const StartupResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), metadata: DaemonMetadataSchema }).strict(),
  z.object({ ok: z.literal(false), error: z.string().min(1).max(2000) }).strict(),
]);
type StartupResult = z.infer<typeof StartupResultSchema>;

export function daemonStartupFailure(error: unknown): StartupResult & { ok: false } {
  const message = error instanceof Error ? error.message : String(error);
  return { ok: false, error: redactSecrets(message).slice(0, 2000) || "Daemon startup failed." };
}

/** Wait for the detached child to bind its listener and publish its discovery record. */
export async function launchBackgroundDaemon(
  entry: string,
  args: string[],
  directory: string,
): Promise<StartupResult> {
  const child = spawn(process.execPath, [entry, ...args], {
    ...HIDDEN_CHILD_PROCESS_OPTIONS,
    detached: true,
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    env: buildInheritedChildEnvironment({ extra: { [ROOT_ENV]: directory } }),
  });
  return new Promise(resolve => {
    const finish = (result: StartupResult) => {
      clearTimeout(timer);
      child.off("exit", onExit);
      child.off("message", onMessage);
      child.unref();
      resolve(result);
    };
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      finish(daemonStartupFailure(`Daemon exited before reporting readiness (${signal ?? code}).`));
    };
    const onMessage = (message: unknown) => {
      const result = StartupResultSchema.safeParse(message);
      if (result.success && (!result.data.ok || result.data.metadata.pid === child.pid)) {
        finish(result.data);
      } else {
        stopWaiting("Daemon returned an invalid startup receipt.");
      }
    };
    const stopWaiting = (message: string) => {
      if (child.connected) child.disconnect();
      child.kill();
      finish(daemonStartupFailure(message));
    };
    const timer = setTimeout(
      () => stopWaiting("Daemon did not report readiness within 10 seconds."),
      STARTUP_TIMEOUT_MS,
    );
    child.once("error", error => finish(daemonStartupFailure(error)));
    child.once("exit", onExit);
    child.once("message", onMessage);
  });
}

/** Use the private IPC channel only in the child created by the launcher. */
export function takeBackgroundDaemonChannel() {
  const directory = process.env[ROOT_ENV];
  delete process.env[ROOT_ENV];
  if (!directory || !process.send) return undefined;
  return {
    directory,
    async reply(result: StartupResult) {
      if (!process.connected) throw new Error("Daemon startup launcher disconnected.");
      await new Promise<void>((resolve, reject) => {
        process.send!(result, error => error ? reject(error) : resolve());
      });
      if (process.connected) process.disconnect?.();
    },
  };
}
