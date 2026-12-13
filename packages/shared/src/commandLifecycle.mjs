import { execFile } from "node:child_process";
import { join } from "node:path";
import { readdir, readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function processGroupExists(pid) {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    const code = error.code;
    if (code === "ESRCH") return false;
    // Darwin can report EPERM for a group whose last members are exiting.
    // Inspect the group rather than discarding the command result.
    if (code === "EPERM") return true;
    throw error;
  }
}

/** Support minimal Linux images that have procfs but no ps binary. */
async function linuxGroupHasOnlyZombies(pid) {
  const entries = await readdir("/proc").catch(() => []);
  let found = false;
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    const stat = await readFile("/proc/" + entry + "/stat", "utf8").catch(() => "");
    const [state, , group] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    if (group !== String(pid)) continue;
    if (state !== "Z") return false;
    found = true;
  }
  return found;
}

/** SIGKILL delivery and kernel resource release may finish after the group leader exits. */
export async function waitForGroupRetirement(pid) {
  if (!processGroupExists(pid)) return;
  await delay(10);
  while (processGroupExists(pid)) {
    // An orphan zombie has released all resources but can remain in the table
    // until PID 1 reaps it. Query only group and status, never command lines.
    const listing = await execFileAsync("/bin/ps", ["-A", "-o", "pgid=,stat="], {
      env: { LC_ALL: "C", PATH: "/usr/bin:/bin" },
      timeout: 1000,
      maxBuffer: 4 * 1024 * 1024,
    }).catch(() => undefined);
    if (!listing && process.platform === "linux" && await linuxGroupHasOnlyZombies(pid)) return;
    const members = (listing?.stdout ?? "").trim().split("\n").map(row => row.trim().split(/\s+/))
      .filter(([pgid]) => pgid === String(pid));
    if (listing && members.every(([, state]) => state?.startsWith("Z"))) return;
    await delay(50);
  }
}

/** Called by the owner outside the process group it retires. */
export function observeCommand(child) {
  let failure;
  let workerExit;
  let stopRequested = false;
  let windowsTermination;

  function stopWindowsTree() {
    if (windowsTermination || !child.pid || child.exitCode !== null || child.signalCode !== null)
      return;
    const taskkill = join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
    windowsTermination = execFileAsync(taskkill, ["/pid", String(child.pid), "/t", "/f"], {
      windowsHide: true,
    }).catch(() => {
      failure = new Error("Windows could not confirm command tree termination.");
      if (child.connected) child.send("stop", () => {});
    });
  }
  function stop() {
    stopRequested = true;
    if (process.platform === "win32") stopWindowsTree();
    else if (child.connected) child.send("stop", () => {});
  }
  child.on("message", message => {
    if (
      message?.type === "worker_exit"
      && (message.code === null || (Number.isSafeInteger(message.code) && message.code >= 0))
      && (message.signal === null || typeof message.signal === "string")
    ) {
      workerExit = message;
      if (process.platform === "win32") stopWindowsTree();
    }
  });
  child.on("error", error => {
    failure = error;
  });
  const hostClosed = new Promise(resolve => child.once("close", (_code, signal) => {
    resolve({
      exitCode: workerExit?.code ?? null,
      signal: workerExit ? workerExit.signal : signal,
      error: failure,
    });
  }));
  const closed = hostClosed.then(async outcome => {
    if (process.platform !== "win32" && child.pid) await waitForGroupRetirement(child.pid);
    if (process.platform === "win32") {
      if (windowsTermination) await windowsTermination;
      else failure ??= new Error("The command host exited before Windows confirmed cleanup.");
    }
    const outcomeUnknown = Boolean(child.pid && (failure || (!workerExit && !stopRequested)));
    if (outcomeUnknown) failure ??= new Error("The command host exited without a worker result.");
    return { ...outcome, error: failure, outcomeUnknown };
  });
  return { child, stop, closed };
}
