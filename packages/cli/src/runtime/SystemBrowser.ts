import { execFile } from "node:child_process";
import { win32 } from "node:path";
import { promisify } from "node:util";
import { HIDDEN_CHILD_PROCESS_OPTIONS } from "@cobun-oven/shared";

/** Use system binaries even when the current project contains similarly named files. */
export function windowsBrowserCommand(url: string): [string, string[]] {
  const system = win32.join(process.env.SystemRoot || "C:\\Windows", "System32");
  return [win32.join(system, "rundll32.exe"), [
    win32.join(system, "url.dll") + ",FileProtocolHandler",
    url,
  ]];
}

/** Launch a previously validated authorization URL in the default browser. */
export async function openBrowser(url: string) {
  const [command, args] = process.platform === "win32"
    ? windowsBrowserCommand(url)
    : [process.platform === "darwin" ? "/usr/bin/open" : "xdg-open", [url]] as const;
  await promisify(execFile)(command, args, {
    ...HIDDEN_CHILD_PROCESS_OPTIONS,
    timeout: 10000,
    maxBuffer: 16384,
  });
}
