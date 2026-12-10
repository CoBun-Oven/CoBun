// This standalone entry point owns the POSIX process group until cancellation finishes.
// IPC connects it directly to the process that commissioned the work.
import { execFile, spawn } from "node:child_process";
import { join } from "node:path";

const [file, ...args] = process.argv.slice(2);
let worker;
let stopping = false;
let graceMs = 250;
function stop() {
  if (stopping) return;
  stopping = true;
  if (!worker?.pid) process.exit(1);
  if (process.platform === "win32") {
    execFile(
      join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"),
      ["/pid", String(worker.pid), "/t", "/f"],
      { windowsHide: true },
      error => {
        if (error)
          worker.kill();
      },
    );
    return;
  }
  // Our own group ID cannot be reused while this host is alive. Keep the grace timer
  // alive even if the direct worker exits and its descendants have closed their pipes.
  // Also signal the worker directly in case a sandbox wrapper (e.g. bwrap --new-session)
  // placed itself in a new session outside our process group.
  try {
    worker.kill("SIGTERM");
  } catch { /* already exited */ }
  try {
    process.kill(-process.pid, "SIGTERM");
  } catch { /* already exited */ }
  setTimeout(() => {
    try {
      worker.kill("SIGKILL");
    } catch { /* already exited */ }
    try {
      process.kill(-process.pid, "SIGKILL");
    } catch { /* already exited */ }
    process.exit(1);
  }, graceMs);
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
  worker = spawn(file, args, { stdio: "inherit", env: message.env, windowsHide: true });
  worker.once("error", error => {
    process.stderr.write(error.message + "\n");
  });
  worker.once("close", (code, signal) => {
    if (stopping && process.platform !== "win32") return;
    if (signal && !stopping && process.platform !== "win32") {
      process.off("SIGTERM", stop);
      process.kill(process.pid, signal);
      return;
    }
    process.exit(code !== null && code >= 0 ? code : 1);
  });
});

process.on("message", message => {
  if (message === "stop") stop();
});
