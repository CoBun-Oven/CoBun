import { fork } from "node:child_process";

// Deliver the authenticated URL on a private pipe, independent of terminal output.
const child = fork(process.argv[2], ["webui", "--chat", "--no-open", "--port", "0"], {
  stdio: ["ignore", "ignore", "inherit", "ipc"],
  windowsHide: true,
  env: {
    ...process.env,
    COBUN_DESKTOP_CHAT_DIRECTORY: process.cwd(),
    COBUN_DESKTOP_RUNTIME: process.platform === "darwin" ? "1" : undefined,
  },
});
process.stdout.on("error", error => {
  if (error?.code !== "EPIPE") throw error;
});
child.on("message", message => {
  if (message?.type === "cobun-webui-ready" && process.stdout.writable) {
    process.stdout.write(JSON.stringify(message.url) + "\n");
  }
});
process.on("SIGTERM", () => child.kill("SIGTERM"));
child.on("exit", code => { process.exitCode = code ?? 1; });
