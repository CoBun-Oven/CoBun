import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, copyFileSync, mkdirSync, rmSync } from "node:fs";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Package an Apple silicon WebKit host. Linux publishing consumes the verified macOS CI bundle. */
export function buildCoBunBrowser(destination, prebuilt) {
  const source = fileURLToPath(new URL("../native/cobun-browser/", import.meta.url));
  const bundle = join(destination, "CoBun Browser.app");
  rmSync(bundle, { recursive: true, force: true });
  if (prebuilt) {
    for (const [installed, local] of [
      ["Info.plist", "Info.plist"],
      ["Resources/Targets.js", "Targets.js"],
      ["Resources/Diagnostics.js", "Diagnostics.js"],
    ]) {
      if (
        !readFileSync(join(prebuilt, "Contents", installed)).equals(
          readFileSync(join(source, local)),
        )
      )
        throw new Error("The supplied CoBun Browser bundle does not match this checkout.");
    }
    for (const name of ["MacOS/CoBunBrowser", "_CodeSignature/CodeResources"]) {
      if (!statSync(join(prebuilt, "Contents", name)).isFile())
        throw new Error("Incomplete CoBun Browser bundle.");
    }
    const header = readFileSync(join(prebuilt, "Contents/MacOS/CoBunBrowser"));
    if (header.readUInt32LE(0) !== 0xfeedfacf || header.readUInt32LE(4) !== 0x0100000c)
      throw Error("Expected an arm64 CoBun Browser executable.");
    cpSync(prebuilt, bundle, { recursive: true });
    return;
  }
  const contents = join(bundle, "Contents");
  mkdirSync(join(contents, "MacOS"), { recursive: true });
  mkdirSync(join(contents, "Resources"), { recursive: true });
  copyFileSync(join(source, "Info.plist"), join(contents, "Info.plist"));
  copyFileSync(join(source, "Targets.js"), join(contents, "Resources", "Targets.js"));
  copyFileSync(join(source, "Diagnostics.js"), join(contents, "Resources", "Diagnostics.js"));
  const executable = join(contents, "MacOS", "CoBunBrowser");
  if (process.platform !== "darwin" || process.arch !== "arm64")
    throw Error("Build on Apple silicon.");
  execFileSync("/usr/bin/xcrun", [
    "swiftc",
    "-O",
    "-target",
    "arm64-apple-macos26.0",
    join(source, "../browser-common/BrowserNavigationTracker.swift"),
    join(source, "../browser-common/BrowserPageMetadata.swift"),
    join(source, "../browser-common/BrowserSnapshot.swift"),
    join(source, "CoBunBrowser.swift"),
    join(source, "BrowserCommands.swift"),
    join(source, "BrowserChrome.swift"),
    join(source, "main.swift"),
    "-o",
    executable,
  ], { stdio: "inherit" });
  chmodSync(executable, 0o755);
  execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", bundle]);
  execFileSync("/usr/bin/codesign", ["--verify", "--strict", bundle]);
}
