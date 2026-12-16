import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { testEnvironment } from "./testing/environment.mjs";

// Use a disposable Windows runner. Never install over a developer's shortcuts or account.
if (process.platform !== "win32" || process.env.GITHUB_ACTIONS !== "true")
  throw Error("Run desktop installation checks on a hosted Windows runner.");
execFileSync("pwsh.exe", [
  "-NoProfile",
  "-NonInteractive",
  "-Command",
  "Add-Type -Path @('native/windows/desktop/ViewStartup.cs','native/windows/tests/ViewStartupTests.cs') -ErrorAction Stop; [ViewStartupTests]::RunAsync().GetAwaiter().GetResult()",
], { stdio: "inherit", timeout: 30000 });
const env = testEnvironment();
const root = join(env.TMPDIR, "CoBun 测试");
const app = join(root, "runtime", "desktop", "CoBun.exe");
const { version } = JSON.parse(readFileSync("packages/cli/package.json", "utf8"));
const setup = resolve(
  "output/windows/CoBun-" + version + "-Windows-" + process.arch + "-Setup.exe",
);
assert.equal(
  createHash("sha256").update(readFileSync(setup)).digest("hex"),
  readFileSync(setup + ".sha256", "utf8").split(" ")[0],
);
const install = (installer = setup) =>
  execFileSync(installer, [
    "/VERYSILENT",
    "/SUPPRESSMSGBOXES",
    "/NORESTART",
    "/DIR=" + root,
  ], { timeout: 180000 });
const baseline = process.argv[2];
const home = join(env.USERPROFILE, ".cobun", "chats");
mkdirSync(home, { recursive: true });
const sentinel = join(home, "retained.txt");
writeFileSync(sentinel, "keep");
if (baseline) {
  install(resolve(baseline));
  const manifest = join(root, "runtime/node_modules/@cobun-oven/cobun/package.json");
  assert.equal(JSON.parse(readFileSync(manifest, "utf8")).version, process.argv[3] ?? "1.0.0");
}
install();
assert.equal(readFileSync(sentinel, "utf8"), "keep");
if (process.env.COBUN_WINDOW_REVIEW === "1") {
  execFileSync("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-File",
    resolve("scripts/test-windows-placement.ps1"),
    app,
  ], { stdio: "inherit" });
}
for (const file of [
  app,
  join(root, "runtime/node.exe"),
  join(root, "runtime/desktop/WebView2Loader.dll"),
]) {
  const image = readFileSync(file);
  assert.equal(
    image.readUInt16LE(image.readUInt32LE(60) + 4),
    process.arch === "arm64" ? 0xaa64 : 0x8664,
  );
}
const exe = readFileSync(app);
assert.equal(exe.readUInt16LE(exe.readUInt32LE(60) + 24 + 68), 2, "Expected Windows GUI subsystem");

env.COBUN_DESKTOP_DIAGNOSTICS = "1";
env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--force-renderer-accessibility";
env.WEBVIEW2_USER_DATA_FOLDER = join(env.TMPDIR, "WebView2");

let origin;
async function waitFor(label, read) {
  for (let i = 0; i < 180; i++) {
    const value = await read();
    if (value) return value;
    await delay(250);
  }
  throw Error("Timed out waiting for " + label);
}

const child = spawn(app, [], { cwd: root, env, stdio: ["ignore", "ignore", "pipe"] });
createInterface({ input: child.stderr }).on("line", line => {
  const ready = /^CoBun startup: ready (\d+)$/.exec(line);
  if (ready) origin = "http://127.0.0.1:" + ready[1];
  else if (/^CoBun startup: [A-Za-z0-9_. ]+$/.test(line)) console.log(line);
});
const exited = once(child, "exit");
try {
  await waitFor("Chat", () => {
    assert.equal(child.exitCode, null, "Desktop exited before Chat loaded");
    return origin;
  });
  const page = await (await fetch(origin)).text();
  assert.ok(page.includes('data-mode="chat"'));
  assert.ok(page.includes('name="application-version" content="' + version + '"'));
  assert.ok(page.includes('id="desktopUpdateSettings" data-windows="true"'));
  const automation = spawn("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-File",
    resolve("scripts/test-windows-window.ps1"),
    String(child.pid),
  ], { stdio: "inherit", timeout: 65000 });
  assert.equal((await once(automation, "exit"))[0], 0, "Windows UI Automation");
  execFileSync(app, [], { cwd: root, env, timeout: 10000 });
  const close = "(Get-Process -Id " + child.pid + ").CloseMainWindow()";
  assert.equal(
    execFileSync("pwsh.exe", ["-NoProfile", "-Command", close], { encoding: "utf8" }).trim(),
    "True",
  );
  await waitFor("window close", () => child.exitCode !== null);
  assert.equal((await exited)[0], 0);
  await waitFor("workspace shutdown", async () => {
    try {
      await fetch(origin, { signal: AbortSignal.timeout(1000) });
      return false;
    } catch {
      return true;
    }
  });
  if (process.env.COBUN_WINDOW_REVIEW === "1") {
    execFileSync("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-File",
      resolve("scripts/test-windows-reopen.ps1"),
      app,
    ], { env, stdio: "inherit", timeout: 180000 });
  }
  install();
  execFileSync(join(root, "unins000.exe"), ["/VERYSILENT", "/NORESTART"], { timeout: 60000 });
  await waitFor("uninstall", () => !existsSync(app));
  assert.equal(readFileSync(sentinel, "utf8"), "keep");
  console.log(
    "Verified GUI host, Chat, Task, update controls, single instance, close, reinstall and uninstall.",
  );
} finally {
  if (child.exitCode === null) child.kill();
}
