import { fork } from "node:child_process";

// Deliver the authenticated URL on a private pipe, independent of terminal output.
const child = fork(process.argv[2], ["webui", "--no-open", "--port", "0", "--cwd", process.cwd()], {
  stdio: ["ignore", "ignore", "ignore", "ipc"],
  env: { ...process.env, COBUN_DESKTOP_CHAT_DIRECTORY: process.cwd() },
});
child.on("message", message => {
  if (message?.type === "cobun-webui-ready") process.stdout.write(JSON.stringify(message.url) + "\n");
});
process.on("SIGTERM", () => child.kill("SIGTERM"));
child.on("exit", code => { process.exitCode = code ?? 1; });
