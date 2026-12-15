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

if (process.platform !== "win32" || process.env.GITHUB_ACTIONS !== "true")
  throw Error("Run this test on a hosted Windows runner.");
const { version } = JSON.parse(readFileSync("packages/cli/package.json", "utf8"));
const setup = resolve(
  "output/windows/CoBun-" + version + "-Windows-" + process.arch + "-Setup.exe",
);
const digest = createHash("sha256").update(readFileSync(setup)).digest("hex");
if (digest !== readFileSync(setup + ".sha256", "utf8").split(" ")[0])
  throw Error("Bad installer digest.");
const env = testEnvironment();
env.DEEPSEEK_API_KEY = "disposable-offline-fixture";
const directory = join(env.TMPDIR, "CoBun 测试");
mkdirSync(directory);
const cwd = join(directory, "CoBun");
execFileSync(setup, ["/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/DIR=" + cwd], {
  timeout: 180000,
});
const cli = join(cwd, "runtime/node_modules/@cobun-oven/cobun/dist");
if (existsSync(join(cli, "CoBun Browser.app")) || existsSync(join(cli, "safari-extension")))
  throw Error("Unexpected macOS assets.");
const executable = join(process.env.SystemRoot, "System32/cmd.exe");
const cliArgs = ["/d", "/c", "cobun.cmd", "--version"];
const reported = execFileSync(executable, cliArgs, { env, cwd, encoding: "utf8", timeout: 15000 });
if (reported.trim() !== version) throw Error("Unexpected CLI version.");
const chat = join(env.HOME, ".cobun", "chats");
const start = ["/d", "/c", "Start-CoBun.cmd", "--no-open"];
// Simulate an older installation, serving the actual Setup through the fixture.
const failedStart = join(directory, "failed-start");
const pidFile = join(directory, "candidate.pid");
const fixture = join(directory, "release.mjs");
{
  const pkg = join(cli, "../package.json");
  const manifest = JSON.parse(readFileSync(pkg, "utf8"));
  writeFileSync(pkg, JSON.stringify({ ...manifest, version: "0.0.1" }));
  const name = basename(setup);
  const release = {
    tag_name: "cobun-v" + version,
    draft: false,
    prerelease: false,
    assets: [{ name, digest: "sha256:" + digest, size: readFileSync(setup).length }],
  };
  const tracker = `
    import {existsSync,readFileSync,writeFileSync} from 'node:fs';
    if (process.execPath.includes(".cobun-updates")) {
      const failedStart = ${JSON.stringify(failedStart)};
      if (!existsSync(failedStart)) {
        writeFileSync(failedStart, "simulated startup failure");
        process.exit(47);
      }
      writeFileSync(${JSON.stringify(pidFile)},String(process.pid));
    }
  `;
  writeFileSync(
    fixture,
    tracker + `
    const release = ${JSON.stringify(release)};
    const request = globalThis.fetch;
    globalThis.fetch = async (input,init) => {
      const url = String(input);
      if (new URL(url).hostname === "api.deepseek.com") {
        const chunk = {id:"local",object:"chat.completion.chunk",created:1,model:"deepseek-flash",
          choices:[{index:0,delta:{role:"assistant",content:"restart-answer"},finish_reason:"stop"}],
          usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}};
        return new Response("data: " + JSON.stringify(chunk) + "\\n\\ndata: [DONE]\\n\\n",
          {headers:{"Content-Type":"text/event-stream"}});
      }
      const api = 'https://api.github.com/repos/CoBun-Oven/CoBun/releases';
      if (url === api+'/latest' || url === api+'/tags/'+release.tag_name) return Response.json(release);
      if (url === 'https://github.com/CoBun-Oven/CoBun/releases/download/'+release.tag_name+'/'+release.assets[0].name)
        return new Response(readFileSync(${JSON.stringify(setup)}));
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
  const initial = await status.json();
  if (
    ![401, 403].includes(anonymous.status) || !status.ok
    || realpathSync(initial.workspace) !== realpathSync(chat)
  )
    throw Error("Expected an authenticated private Chat workspace.");
  {
    // Draft IDs are process-local. Exercise the durable handoff with an actual saved exchange.
    if (!initial.session.draft || initial.session.count !== 0)
      throw Error("Expected a private draft.");
    const headers = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
    const sent = await fetch(new URL("/api/chat", address), {
      method: "POST",
      headers,
      body: JSON.stringify({ prompt: "restart-question", sessionId: initial.session.activeId }),
      signal: AbortSignal.timeout(10000),
    });
    if (!sent.ok) throw Error("Failed to submit the offline conversation: " + sent.status);
    const readHistory = async (base, credential) => {
      const res = await fetch(new URL("/api/messages", base), {
        headers: { Authorization: "Bearer " + credential },
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) throw Error("History unavailable: " + res.status);
      const page = await res.json();
      const content = JSON.stringify(page.messages);
      return page.messages.length === 2 && content.includes("restart-question")
        && content.includes("restart-answer");
    };
    for (let attempt = 0; !await readHistory(address, token); attempt++) {
      if (attempt >= 60) throw Error("Offline conversation was not saved.");
      await delay(250);
    }
    const before = await (await fetch(statusUrl, { headers })).json();
    if (before.session.draft || before.session.count !== 1)
      throw Error("Expected a saved conversation.");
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
      for (let n = 0; n < 300; n++) {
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
    const failure = await update("install", (await waitFor("ready")).revision);
    if (
      failure.phase !== "failed" || !existsSync(failedStart)
      || existsSync(join(cwd, ".cobun-updates/active"))
    )
      throw Error("Candidate startup failure did not preserve the original installation.");
    const prior = execFileSync(executable, cliArgs, { env, cwd, encoding: "utf8", timeout: 15000 });
    if (prior.trim() !== "0.0.1") throw Error("The original launcher did not recover.");
    console.log("Verified failed candidate startup leaves the original launcher active.");
    // A fresh check revalidates the cached installer and goes directly to ready.
    await update("check");
    const retry = await waitFor("ready");
    if (retry.version !== version) throw Error("Unexpected cached update version");
    const result = await update("install", retry.revision);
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
      || after.session.draft || after.session.count !== 1 || !await readHistory(next, nextToken)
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
    if (existsSync(join(cwd, ".cobun-updates/a/unins000.exe")))
      throw Error("Registered a second installation.");
    console.log(
      "Verified Windows installer, authenticated Chat, workspace handoff and launcher restart.",
    );
  }
} finally {
  lines.close();
  if (existsSync(pidFile)) {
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
    execFileSync(join(process.env.SystemRoot, "System32/taskkill.exe"), [
      "/PID",
      String(child.pid),
      "/T",
      "/F",
    ], { stdio: "ignore" });

    await exited;
  }
  execFileSync(join(cwd, "unins000.exe"), ["/VERYSILENT", "/NORESTART"], { timeout: 60000 });
}
