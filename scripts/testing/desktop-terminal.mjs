import { execFile, execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { testEnvironment } from "./environment.mjs";
import "./register.mjs";

const environment = testEnvironment();
const root = environment.TMPDIR;
const src = "native/cobun-desktop/";
const object = join(root, "pty.o");
const compile = args => execFileSync("xcrun", args, { stdio: "inherit" });
compile(["clang", "-Wall", "-Werror", "-c", src + "TerminalPTY.c", "-o", object]);
for (const name of ["Terminal", "TerminalWebView"]) {
  compile([
    "swiftc",
    "-parse-as-library",
    "-import-objc-header",
    src + "TerminalPTY.h",
    src + "DesktopTerminal.swift",
    src + "tests/" + name + ".swift",
    object,
    "-o",
    join(root, name),
  ]);
}
Object.assign(process.env, environment);
execFileSync(join(root, "Terminal"), [], { stdio: "inherit", timeout: 15000 });
const { startCoBunWebUi, stopCoBunWebUi } = await import(
  "../../packages/cli/src/runtime/webui/WebUiServer.js"
);
const { DEFAULT_CONFIG } = await import("../../packages/config/src/defaults.js");
const cwd = join(root, "desktop");
mkdirSync(cwd);
try {
  const { url } = await startCoBunWebUi({
    cwd,
    workspaceMode: "task",
    config: { ...DEFAULT_CONFIG, language: "en" },
    open: false,
    port: 0,
    loop: { getHistory: () => [], getSessionId: () => "shell" },
  });
  const run = promisify(execFile)(join(root, "TerminalWebView"), [cwd], { timeout: 45000 });
  run.child.stdin.end(url + "\n");
  const { stdout } = await run;
  process.stdout.write(stdout);
} finally {
  await stopCoBunWebUi();
}
