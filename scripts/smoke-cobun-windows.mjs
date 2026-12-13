import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { testEnvironment } from "./testing/environment.mjs";

const [folder = "output/windows"] = process.argv.slice(2);
const { version } = JSON.parse(
  readFileSync(new URL("../packages/cli/package.json", import.meta.url)),
);
const zip = resolve(folder, "CoBun-" + version + "-Windows-x64-preview.zip");
const digest = createHash("sha256").update(readFileSync(zip)).digest("hex");
if (digest !== readFileSync(zip + ".sha256", "utf8").split(" ")[0]) throw Error("Bad ZIP digest.");
const env = testEnvironment();
const native = process.platform === "win32";
const directory = join(env.TMPDIR, "CoBun 测试");
mkdirSync(directory);
if (native) {
  execFileSync("pwsh.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    "[IO.Compression.ZipFile]::ExtractToDirectory($env:COBUN_ZIP, $env:COBUN_DEST)",
  ], { env: { ...process.env, COBUN_ZIP: zip, COBUN_DEST: directory } });
} else {
  execFileSync("tar", ["-xf", zip], { cwd: directory });
}
const cwd = join(directory, "CoBun");
const cli = join(cwd, "runtime/node_modules/@cobun-oven/cobun/dist");
if (existsSync(join(cli, "CoBun Browser.app")) || existsSync(join(cli, "safari-extension")))
  throw Error("Unexpected macOS assets.");
const entry = join(cli, "index.js");
const executable = native ? join(process.env.SystemRoot, "System32/cmd.exe") : process.execPath;
const cliArgs = native ? ["/d", "/c", "cobun.cmd", "--version"] : [entry, "--version"];
const reported = execFileSync(executable, cliArgs, { env, cwd, encoding: "utf8", timeout: 15000 });
if (reported.trim() !== version) throw Error("Unexpected CLI version.");
const chat = join(env.HOME, ".cobun", "chats");
if (!native) env.COBUN_DESKTOP_CHAT_DIRECTORY = chat;
const start = native
  ? ["/d", "/c", "Start-CoBun.cmd", "--no-open"]
  : [entry, "webui", "--chat", "--no-open"];
const child = spawn(executable, start, { env, cwd, stdio: ["ignore", "pipe", "ignore"] });
const signal = AbortSignal.timeout(30000);
const lines = createInterface({ input: child.stdout });
try {
  // The terminal hyperlink carries a credential. Never echo the raw startup line.
  const address = await Promise.race([
    (async () => {
      for await (const line of lines) {
        const match = line.match(/http:\/\/127\.0\.0\.1:\d+\/#token=[\w-]{32,128}/);
        if (match) return new URL(match[0]);
      }
      throw Error("Missing authenticated local workspace link.");
    })(),
    once(child, "exit", { signal }).then(([code]) => {
      throw Error("Windows workspace exited during launch: " + code);
    }),
  ]);
  const statusUrl = new URL("/api/status", address);
  const token = new URLSearchParams(address.hash.slice(1)).get("token");
  const [html, css, anonymous, status] = await Promise.all([
    fetch(address, { signal }),
    fetch(new URL("/assets/cobun.css", address), { signal }),
    fetch(statusUrl, { signal }),
    fetch(statusUrl, { signal, headers: { Authorization: "Bearer " + token } }),
  ]);
  if (
    !html.ok || !css.ok || !(await html.text()).includes('data-mode="chat"')
    || !(await css.text()).includes(".settings-sheet")
  ) throw Error("Missing Chat layout or styles.");
  if (
    ![401, 403].includes(anonymous.status) || !status.ok
    || realpathSync((await status.json()).workspace) !== realpathSync(chat)
  )
    throw Error("Expected an authenticated private Chat workspace.");
  console.log(
    "Verified Windows ZIP, CLI and authenticated Chat via "
      + (native ? "Windows launchers" : "host Node only") + ".",
  );
} finally {
  lines.close();
  if (child.pid && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, "exit");
    if (native)
      execFileSync(join(process.env.SystemRoot, "System32/taskkill.exe"), [
        "/PID",
        String(child.pid),
        "/T",
        "/F",
      ], { stdio: "ignore" });
    else child.kill("SIGTERM");
    await exited;
  }
}
