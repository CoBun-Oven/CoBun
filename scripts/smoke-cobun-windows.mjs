import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { testEnvironment } from "./testing/environment.mjs";

const [folder = "output/windows", baseline] = process.argv.slice(2);
const live = process.argv[4] === "--live";
if (live && (!baseline || process.platform !== "win32" || process.env.GITHUB_ACTIONS !== "true"))
  throw Error("Live updates require the original ZIP on a hosted Windows runner.");
const { version } = JSON.parse(
  readFileSync(new URL("../packages/cli/package.json", import.meta.url)),
);
const zip = resolve(
  folder,
  "CoBun-" + version + "-Windows-x64" + (version.includes("-") ? "-preview" : "") + ".zip",
);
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
  ], {
    env: { ...process.env, COBUN_ZIP: baseline ? resolve(baseline) : zip, COBUN_DEST: directory },
  });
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
if (reported.trim() !== (baseline ? "1.0.0" : version)) throw Error("Unexpected CLI version.");
const chat = join(env.HOME, ".cobun", "chats");
if (!native) env.COBUN_DESKTOP_CHAT_DIRECTORY = chat;
const start = native
  ? ["/d", "/c", "Start-CoBun.cmd", "--no-open"]
  : [entry, "webui", "--chat", "--no-open"];
// Exercise the original portable installation when supplied, or simulate an older version.
// In live mode only record the candidate process for cleanup. Leave fetch untouched.
const pidFile = join(directory, "candidate.pid");
const fixture = join(directory, "release.mjs");
if (native) {
  const pkg = join(cli, "../package.json");
  const manifest = JSON.parse(readFileSync(pkg, "utf8"));
  if (!baseline) writeFileSync(pkg, JSON.stringify({ ...manifest, version: "0.0.1" }));
  const name = basename(zip);
  const release = {
    tag_name: "cobun-v" + version,
    draft: false,
    prerelease: false,
    assets: [{ name, digest: "sha256:" + digest, size: readFileSync(zip).length }],
  };
  const tracker = `
    import {readFileSync,writeFileSync} from 'node:fs';
    if (process.execPath.includes(".cobun-updates")) writeFileSync(${
      JSON.stringify(pidFile)
    },String(process.pid));
  `;
  writeFileSync(
    fixture,
    live ? tracker : tracker + `
    const release = ${JSON.stringify(release)};
    const request = globalThis.fetch;
    globalThis.fetch = async (input,init) => {
      const url = String(input);
      const api = 'https://api.github.com/repos/CoBun-Oven/CoBun/releases';
      if (url === api+'/latest' || url === api+'/tags/'+release.tag_name) return Response.json(release);
      if (url === 'https://github.com/CoBun-Oven/CoBun/releases/download/'+release.tag_name+'/'+release.assets[0].name)
        return new Response(readFileSync(${JSON.stringify(zip)}));
      return request(input,init);
    };
  `,
  );
  env.NODE_OPTIONS = "--import=" + pathToFileURL(fixture).href;
}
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
  const before = await status.json();
  if (
    ![401, 403].includes(anonymous.status) || !status.ok
    || realpathSync(before.workspace) !== realpathSync(chat)
  )
    throw Error("Expected an authenticated private Chat workspace.");
  if (native) {
    const endpoint = new URL("/api/windows-update", address);
    const update = async (action, revision) => {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ action, revision }),
        signal: AbortSignal.timeout(150000),
      });
      if (!res.ok) throw Error("Update request rejected: " + res.status);
      return res.json();
    };
    const anonymousUpdate = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"action":"read"}',
    });
    if (anonymousUpdate.status !== 401 || (await update("read")).automatic)
      throw Error("Unexpected update defaults.");
    const waitFor = async phase => {
      for (let n = 0; n < (live ? 1300 : 100); n++) {
        const state = await update("read");
        if (state.phase === phase) return state;
        if (state.phase === "failed") break;
        await delay(100);
      }
      throw Error("Did not reach " + phase);
    };
    const sentinel = join(chat, "retained.txt");
    writeFileSync(sentinel, "preserve");
    await update("check");
    const available = await waitFor("available");
    if (available.version !== version) throw Error("Unexpected update version");
    await update("download", available.revision);
    const result = await update("install", (await waitFor("ready")).revision);
    if (!result.url) throw Error("Upgrade failed: " + result.phase);
    const next = new URL(result.url);
    const nextToken = new URLSearchParams(next.hash.slice(1)).get("token");
    const updated = await fetch(new URL("/api/status", next), {
      headers: { Authorization: "Bearer " + nextToken },
    });
    if (!updated.ok) throw Error("Updated workspace HTTP " + updated.status);
    const after = await updated.json();
    if (
      !before.session.activeId || before.session.activeId !== after.session.activeId
      || before.language !== after.language || before.provider.id !== after.provider.id
    )
      throw Error("Changed conversation or preferences during restart.");
    if (
      realpathSync.native(after.workspace).toLowerCase() !== realpathSync.native(chat).toLowerCase()
    )
      throw Error("Chat workspace changed.");
    if (next.port === address.port) throw Error("Workspace port reused.");
    if (readFileSync(sentinel, "utf8") !== "preserve") throw Error("Chat data changed.");
    delete env.NODE_OPTIONS;
    const active = execFileSync(executable, cliArgs, {
      env,
      cwd,
      encoding: "utf8",
      timeout: 15000,
    });
    if (active.trim() !== version) throw Error("Launcher did not select the updated version.");
    if (live) console.log("Verified public Windows update from 1.0.0 to " + version);
    console.log("Verified Windows in-app update, workspace handoff and launcher restart.");
  }
  console.log(
    "Verified Windows ZIP, CLI and authenticated Chat via "
      + (native ? "Windows launchers" : "host Node only") + ".",
  );
} finally {
  lines.close();
  if (native && existsSync(pidFile)) {
    const pid = Number(readFileSync(pidFile, "utf8"));
    if (Number.isSafeInteger(pid) && pid > 0) {
      try {
        process.kill(pid);
      } catch { /* Candidate may already have exited. */ }
      await delay(500);
    }
  }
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
