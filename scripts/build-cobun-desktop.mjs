import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const source = resolve(root, "native/cobun-desktop");
const { version } = JSON.parse(readFileSync(resolve(root, "packages/cli/package.json"), "utf8"));

/** Build the same native shell for development and for the relocatable installer. */
export function buildDesktopApp(app, runtime) {
  if (process.platform !== "darwin" || process.arch !== "arm64")
    throw Error("Build on Apple silicon.");
  const info = resolve(app, "Contents/Info.plist");
  const resources = resolve(app, "Contents/Resources");
  const binaries = resolve(app, "Contents/MacOS");
  mkdirSync(resources, { recursive: true });
  mkdirSync(binaries, { recursive: true });
  copyFileSync(resolve(source, "Info.plist"), info);
  copyFileSync(resolve(source, "CoBun.icns"), resolve(resources, "CoBun.icns"));
  const preview = /^(\d+\.\d+\.\d+)-preview\.([1-9]\d*)$/.exec(version);
  if (preview && Number(preview[2]) > 255)
    throw Error("Mac preview build must be between 1 and 255.");
  const bundle = {
    CFBundleShortVersionString: preview?.[1] ?? version,
    CFBundleVersion: preview ? preview[1] + "b" + preview[2] : version,
  };
  for (const [key, value] of Object.entries(bundle)) {
    execFileSync("/usr/libexec/PlistBuddy", ["-c", `Set :${key} ${value}`, info]);
  }
  execFileSync("/usr/libexec/PlistBuddy", [
    "-c",
    `Add :CoBunSemanticVersion string ${version}`,
    info,
  ]);
  writeFileSync(resolve(resources, "runtime.json"), JSON.stringify(runtime));
  copyFileSync(resolve(source, "launch.mjs"), resolve(resources, "launch.mjs"));
  copyFileSync(
    resolve(root, "native/cobun-browser/Targets.js"),
    resolve(resources, "Targets.js"),
  );
  copyFileSync(
    resolve(root, "native/cobun-browser/Diagnostics.js"),
    resolve(resources, "Diagnostics.js"),
  );
  const target = "aarch64-apple-darwin";
  const targetDir = resolve(root, "output/mac-updater");
  // Rust embeds dependency source paths in panic locations. Encode each flag
  // separately so a checkout or Cargo home containing spaces works as well.
  const flags = process.env.CARGO_ENCODED_RUSTFLAGS?.split("\x1f")
    ?? process.env.RUSTFLAGS?.trim().split(/\s+/) ?? [];
  const prefixes = [
    [homedir(), "/build/home"],
    [root, "/build/cobun"],
    [process.env.CARGO_HOME, "/build/cargo"],
    [process.env.RUSTUP_HOME, "/build/rustup"],
  ];
  for (const [path, replacement] of prefixes) {
    if (path) flags.push(`--remap-path-prefix=${resolve(path)}=${replacement}`);
  }
  execFileSync("cargo", [
    "+1.100.1",
    "build",
    "--locked",
    "--release",
    "--target",
    target,
    "--manifest-path",
    resolve(root, "native/mac-updater/Cargo.toml"),
    "--target-dir",
    targetDir,
  ], {
    stdio: "inherit",
    env: {
      ...process.env,
      MACOSX_DEPLOYMENT_TARGET: "26.0",
      CARGO_ENCODED_RUSTFLAGS: flags.filter(Boolean).join("\x1f"),
    },
  });
  const helper = resolve(binaries, "cobun-updater");
  copyFileSync(resolve(targetDir, target, "release/cobun-updater"), helper);
  const bytes = readFileSync(helper);
  if (prefixes.some(([path]) => path && bytes.includes(resolve(path) + "/"))) {
    throw Error("Mac updater still contains a local build path.");
  }
  execFileSync("codesign", ["--force", "--sign", "-", helper], { stdio: "inherit" });
  const pty = resolve(targetDir, "TerminalPTY-arm64.o");
  execFileSync("xcrun", [
    "clang",
    "-O2",
    "-target",
    "arm64-apple-macos26.0",
    "-c",
    resolve(source, "TerminalPTY.c"),
    "-o",
    pty,
  ], { stdio: "inherit" });
  execFileSync("xcrun", [
    "swiftc",
    "-import-objc-header",
    resolve(source, "TerminalPTY.h"),
    resolve(source, "DesktopTerminal.swift"),
    pty,
    "-parse-as-library",
    "-O",
    "-target",
    "arm64-apple-macos26.0",
    resolve(source, "CoBun.swift"),
    resolve(source, "WorkspaceWebView.swift"),
    resolve(source, "DesktopTitlebarDragView.swift"),
    resolve(source, "SidebarMaterial.swift"),
    resolve(source, "SidebarDragOverlay.swift"),
    resolve(source, "DeskRail.swift"),
    resolve(source, "DeskRailLayout.swift"),
    resolve(source, "ImageInstaller.swift"),
    resolve(source, "WorkspaceRecovery.swift"),
    resolve(source, "DesktopUpdater.swift"),
    resolve(source, "DesktopBackgroundStatus.swift"),
    resolve(source, "../browser-common/BrowserNavigationTracker.swift"),
    resolve(source, "../browser-common/BrowserPageMetadata.swift"),
    resolve(source, "../browser-common/BrowserSnapshot.swift"),
    resolve(source, "DesktopBrowserHost.swift"),
    "-o",
    resolve(binaries, "CoBun"),
  ], { stdio: "inherit" });
}

if (import.meta.main) {
  const app = resolve(root, "output/desktop/CoBun.app");
  buildDesktopApp(app, {
    node: process.execPath,
    cli: resolve(root, "packages/cli/dist/index.js"),
  });
  execFileSync("codesign", ["--force", "--sign", "-", app], { stdio: "inherit" });
  console.log(app);
}
