import { readFileSync } from "node:fs";
import { release, version } from "node:os";

/** Check the host before starting a desktop workspace, update or CLI session. */
export function platformError(
  platform: NodeJS.Platform,
  arch: string,
  kernel: string,
  system: string,
): string | undefined {
  if (platform === "darwin") {
    // macOS Tahoe 26 runs Darwin 25.
    if (arch !== "arm64" || !(Number(kernel.split(".")[0]) >= 25))
      return "CoBun requires Apple silicon and macOS 26 or newer.";
    return;
  }
  if (platform === "win32") {
    // Windows Server 2025 is the build and integration test host.
    const minimum = /Windows Server/i.test(system) ? 26100 : 26200;
    if ((arch !== "x64" && arch !== "arm64") || !(Number(kernel.split(".")[2]) >= minimum))
      return "CoBun requires Windows 11 25H2 or newer and x64 or ARM64 Node.js.";
    return;
  }
  if (platform === "linux") {
    // Only Ubuntu uses this release floor. Other distributions have their own version scheme.
    if (/^ID=["']?ubuntu["']?$/m.test(system)) {
      const match = /^VERSION_ID=["']?(\d+)\.(\d+)["']?$/m.exec(system);
      if (!match || Number(match[1]) * 100 + Number(match[2]) < 2404)
        return "CoBun requires Ubuntu 24.04 or newer.";
    }
    return;
  }
  return "CoBun supports macOS, Windows and Linux.";
}

/** Read OS metadata without invoking a shell or trusting environment variables. */
export function checkHost(): void {
  let system = "";
  if (process.platform === "linux") {
    try {
      system = readFileSync("/etc/os-release", "utf8");
    } catch {
      // Minimal containers may omit distribution metadata.
    }
  } else if (process.platform === "win32") system = version();
  const reason = platformError(process.platform, process.arch, release(), system);
  if (reason) throw Error(reason);
}
