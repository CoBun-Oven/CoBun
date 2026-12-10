import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildSanitizedChildEnvironment, HIDDEN_CHILD_PROCESS_OPTIONS } from "./childProcess.js";

/** Start a managed process group whose host observes owner exit over IPC. */
export function spawnTaskProcess(
  file: string,
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; terminateGraceMs?: number },
): ChildProcessWithoutNullStreams {
  const detached = process.platform !== "win32";
  const host = spawn(process.execPath, [
    fileURLToPath(new URL("./processHost.mjs", import.meta.url)),
    file,
    ...args,
  ], {
    ...HIDDEN_CHILD_PROCESS_OPTIONS,
    cwd: options.cwd,
    env: buildSanitizedChildEnvironment({ mode: "minimal" }),
    detached,
    stdio: ["pipe", "pipe", "pipe", "ipc"],
  });
  // Only the intended worker receives its supplied environment. The host loads only Node built-ins.
  host.send(
    { env: options.env, graceMs: options.terminateGraceMs },
    error => {
      if (error && host.connected) host.disconnect();
    },
  );
  // Node types lose the three pipe types when the fourth stdio descriptor is IPC.
  return host as ChildProcessWithoutNullStreams;
}
