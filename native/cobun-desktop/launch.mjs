import { pathToFileURL } from "node:url";
import { realpathSync } from "node:fs";

process.env.COBUN_DESKTOP_CHAT_DIRECTORY = realpathSync.native(process.cwd());
if (process.platform === "darwin") process.env.COBUN_DESKTOP_RUNTIME = "1";
process.stdout.on("error", error => {
  if (error?.code !== "EPIPE") throw error;
});
const { runDesktop } = await import(new URL("./desktop.js", pathToFileURL(process.argv[2])).href);
await runDesktop(url => {
  if (process.stdout.writable) process.stdout.write(JSON.stringify(url) + "\n");
});
