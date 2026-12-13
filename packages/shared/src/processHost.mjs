// This standalone entry point owns the POSIX process group until cancellation finishes.
// IPC connects it directly to the process that commissioned the work.
import { execFile, spawn } from "node:child_process";
import { basename, isAbsolute, join, toNamespacedPath } from "node:path";
import { DatabaseSync } from "node:sqlite";

const [file, ...args] = process.argv.slice(2);
let worker;
let stopping = false;
let reportWorkerExit = false;
let workerExitCode;
let windowsTreeStopped = false;
let graceMs = 250;
function stop() {
  if (stopping) return;
  stopping = true;
  if (!worker?.pid) process.exit(1);
  if (process.platform === "win32") {
    execFile(
      join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"),
      ["/pid", String(reportWorkerExit ? process.pid : worker.pid), "/t", "/f"],
      { windowsHide: true },
      error => {
        if (error) worker.kill();
        windowsTreeStopped = true;
        if (workerExitCode !== undefined) process.exit(workerExitCode);
      },
    );
    return;
  }
  // Our own group ID cannot be reused while this host is alive. Keep the grace timer
  // alive even if the direct worker exits and its descendants have closed their pipes.
  process.kill(-process.pid, "SIGTERM");
  setTimeout(() => process.kill(-process.pid, "SIGKILL"), graceMs);
}

if (!file || !process.connected) process.exit(1);
process.on("SIGTERM", stop);
process.once("disconnect", stop);
process.once("message", message => {
  if (stopping || !process.connected || !message?.env || typeof message.env !== "object") {
    process.exit(1);
  }
  if (Number.isSafeInteger(message.graceMs))
    graceMs = Math.max(0, Math.min(30_000, message.graceMs));
  reportWorkerExit = message.reportWorkerExit === true;
  const env = { ...message.env };
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === "COBUN_MANAGED_EXECUTION") delete env[key];
  }
  if (message.ticket !== undefined) {
    // The host, rather than the command it runs, holds this reader through termination.
    // A delayed host may join only the generation it was commissioned to execute.
    try {
      const { file: guardFile, generation } = JSON.parse(message.ticket);
      if (
        !isAbsolute(guardFile)
        || !/^task_[a-f0-9]{24,64}\.execution\.sqlite$/.test(basename(guardFile))
        || typeof generation !== "string"
      ) throw Error("Invalid execution ticket.");
      const guard = new DatabaseSync(toNamespacedPath(guardFile), { readOnly: true });
      guard.exec("PRAGMA trusted_schema=OFF; BEGIN");
      if (
        guard.prepare("SELECT generation FROM execution WHERE id=1").get()?.generation
        !== generation
      ) {
        guard.close();
        throw Error("Execution generation changed.");
      }
      process.once("exit", () => guard.close());
      if (message.propagateTicket) env.COBUN_MANAGED_EXECUTION = message.ticket;
    } catch {
      process.stderr.write("The daemon execution is no longer available.\n");
      process.exit(1);
    }
  }
  worker = spawn(file, args, { stdio: "inherit", env, windowsHide: true });
  worker.once("error", error => {
    process.stderr.write(error.message + "\n");
  });
  worker.once("close", (code, signal) => {
    workerExitCode = code !== null && code >= 0 ? code : 1;
    if (stopping && !windowsTreeStopped) return;
    if (reportWorkerExit && !stopping && process.connected) {
      // The shell may have exited before a child with independent stdio. Keep the
      // group leader alive until the parent has the exit status and the tree retires.
      process.send({
        type: "worker_exit",
        code: code !== null && code >= 0 ? code : null,
        signal,
      }, error => {
        if (error || !process.connected) stop();
        else if (process.platform !== "win32") process.kill(-process.pid, "SIGKILL");
        // Windows taskkill runs from the parent, outside the tree being removed.
      });
      return;
    }
    if (signal && !stopping && process.platform !== "win32") {
      process.off("SIGTERM", stop);
      process.kill(process.pid, signal);
      return;
    }
    process.exit(workerExitCode);
  });
});

process.on("message", message => {
  if (message === "stop") stop();
});
