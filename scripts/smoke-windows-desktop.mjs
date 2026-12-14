import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { testEnvironment } from "./testing/environment.mjs";

// Use a disposable Windows runner. Never install over a developer's shortcuts or account.
if (process.platform !== "win32" || process.env.GITHUB_ACTIONS !== "true")
  throw Error("Run desktop installation checks on a hosted Windows runner.");
const env = testEnvironment();
const root = join(env.TMPDIR, "CoBun 测试");
const app = join(root, "runtime", "desktop", "CoBun.exe");
const { version } = JSON.parse(readFileSync("packages/cli/package.json", "utf8"));
const setup = resolve("output/windows/CoBun-" + version + "-Windows-x64-Setup.exe");
assert.equal(
  createHash("sha256").update(readFileSync(setup)).digest("hex"),
  readFileSync(setup + ".sha256", "utf8").split(" ")[0],
);
const install = () =>
  execFileSync(setup, [
    "/VERYSILENT",
    "/SUPPRESSMSGBOXES",
    "/NORESTART",
    "/DIR=" + root,
  ], { timeout: 180000 });
install();
const exe = readFileSync(app);
assert.equal(exe.readUInt16LE(exe.readUInt32LE(60) + 24 + 68), 2, "Expected Windows GUI subsystem");
const home = join(env.USERPROFILE, ".cobun", "chats");
mkdirSync(home, { recursive: true });
const sentinel = join(home, "retained.txt");
writeFileSync(sentinel, "keep");

const server = createServer().listen(0, "127.0.0.1");
await once(server, "listening");
const port = server.address().port;
server.close();
await once(server, "close");
env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=" + port;
env.WEBVIEW2_USER_DATA_FOLDER = join(env.TMPDIR, "WebView2");

async function waitFor(label, read) {
  for (let i = 0; i < 180; i++) {
    const value = await read();
    if (value) return value;
    await delay(250);
  }
  throw Error("Timed out waiting for " + label);
}

// Inspect only the isolated runner's WebView. Never log the workspace URL or credentials.
async function page(mode) {
  const targets = await fetch("http://127.0.0.1:" + port + "/json/list")
    .then(r => r.json()).catch(() => []);
  const target = targets.find(t => t.type === "page" && t.url.startsWith("http://127.0.0.1:"));
  if (!target) return;
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  try {
    await once(socket, "open", { signal: AbortSignal.timeout(3000) });
    const expression = `(() => {
      if (document.body?.dataset.mode !== ${JSON.stringify(mode)} ||
        document.querySelector('meta[name="application-version"]')?.content !== ${
          JSON.stringify(version)
        } ||
        !document.querySelector('#desktopUpdateSettings[data-windows="true"]') ||
        !document.querySelector('#prompt:enabled')) return false;
      if (document.body.dataset.mode === 'chat') document.querySelector('#taskMode').click();
      return true;
    })()`;
    socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression } }));
    const [reply] = await once(socket, "message", { signal: AbortSignal.timeout(3000) });
    return JSON.parse(reply.data).result?.result?.value && new URL(target.url).origin;
  } catch {
    return false;
  } finally {
    socket.close();
  }
}

const child = spawn(app, [], { cwd: root, env, stdio: "ignore" });
const exited = once(child, "exit");
try {
  await waitFor("Chat", () => page("chat"));
  const origin = await waitFor("Task handoff", async () => {
    const task = await page("task");
    if (!task) await page("chat");
    return task;
  });
  execFileSync(app, [], { cwd: root, env, timeout: 10000 });
  const close = "(Get-Process -Id " + child.pid + ").CloseMainWindow()";
  assert.equal(
    execFileSync("pwsh.exe", ["-NoProfile", "-Command", close], { encoding: "utf8" }).trim(),
    "True",
  );
  assert.equal((await exited)[0], 0);
  await waitFor("workspace shutdown", async () => {
    try {
      await fetch(origin, { signal: AbortSignal.timeout(1000) });
      return false;
    } catch {
      return true;
    }
  });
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
