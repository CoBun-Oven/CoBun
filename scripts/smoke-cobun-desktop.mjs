import {
  desktopReply,
  hasOfflineConversation,
  saveOfflineConversation,
} from "./testing/desktop-conversation.mjs";
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { testEnvironment } from "./testing/environment.mjs";

const [app, version] = process.argv.slice(2);
if (!app || !version)
  throw new Error("Usage: node scripts/smoke-cobun-desktop.mjs <CoBun.app> <version>");
const resources = resolve(app, "Contents/Resources");
const runtime = JSON.parse(readFileSync(join(resources, "runtime.json"), "utf8"));
const workspace = mkdtempSync(join(tmpdir(), "cobun-desktop-smoke-"));
const env = testEnvironment();
const fixture = join(env.TMPDIR, "offline-model.mjs");
writeFileSync(
  fixture,
  `
  const request = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    if (new URL(String(input)).hostname === "api.deepseek.com") return (${desktopReply.toString()})();
    return request(input, init);
  };
`,
);
env.DEEPSEEK_API_KEY = "disposable-offline-fixture";
env.NODE_OPTIONS = "--import=" + pathToFileURL(fixture).href;
const launcher = spawn(resolve(resources, runtime.node), [
  join(resources, "launch.mjs"),
  resolve(resources, runtime.cli),
], { cwd: workspace, env, stdio: ["ignore", "pipe", "ignore"] });
const output = createInterface({ input: launcher.stdout });
const signal = AbortSignal.timeout(30_000);

try {
  const [line] = await Promise.race([
    once(output, "line", { signal }),
    once(launcher, "exit", { signal }).then(([code]) => {
      throw new Error(`Desktop runtime exited before startup (code ${code}).`);
    }),
  ]);
  const url = new URL(JSON.parse(line));
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.hash.startsWith("#token=")) {
    throw new Error("Desktop runtime did not report an authenticated loopback URL.");
  }
  const statusUrl = new URL("/api/status", url);
  const token = new URLSearchParams(url.hash.slice(1)).get("token");
  const [html, css, status] = await Promise.all([
    fetch(url, { headers: { "user-agent": "CoBunDesktop/1" }, signal }),
    fetch(new URL("/assets/cobun.css", url), { signal }),
    fetch(statusUrl, { headers: { Authorization: `Bearer ${token}` }, signal }),
  ]);
  if (!html.ok || !css.ok) throw new Error("Desktop runtime could not serve its installed assets.");
  const initial = await status.json();
  if (!status.ok || initial.workspace !== realpathSync(workspace))
    throw new Error(
      "Desktop runtime could not authenticate against the bundled workspace service.",
    );
  const page = await html.text();
  if (
    !page.includes(`name="application-version" content="${version}"`)
    || !page.includes('data-desktop="true"') || !page.includes('data-mode="chat"')
    || !page.includes('id="settingsModels"')
    || !(await css.text()).includes(".settings-sheet")
  ) {
    throw new Error("Desktop runtime served unexpected layout or version information.");
  }
  const navigate = async (view, request) => fetch(new URL("/api/project", url), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "X-CoBun-Workspace-Scope": view.workspaceScope,
    },
    body: JSON.stringify(request),
    signal,
  });
  const read = async () => {
    const response = await fetch(statusUrl, {
      headers: { Authorization: `Bearer ${token}` },
      signal,
    });
    if (!response.ok) throw Error("Desktop workspace status failed.");
    return response.json();
  };
  const chat = await saveOfflineConversation(url, token, initial);
  const entered = await navigate(chat, { action: "create", path: chat.defaultTaskPath });
  if (entered.status !== 202 || !(await entered.json()).inPlace)
    throw Error("Task worker could not start in place.");
  const task = await read();
  if (
    task.workspaceMode !== "task" || task.workspace !== chat.defaultTaskPath
    || task.workspaceScope === chat.workspaceScope
  ) throw Error("Unexpected task identity.");
  if ((await fetch(statusUrl, { signal })).status !== 401)
    throw Error("Unauthenticated task status.");
  const back = { action: "open", path: chat.workspace, sessionId: chat.session.activeId };
  if ((await navigate(chat, back)).status !== 409)
    throw Error("Stale chat command reached the task.");
  if ((await navigate(task, back)).status !== 202) throw Error("Saved chat could not be reopened.");
  const restored = await read();
  if (
    restored.workspace !== chat.workspace || restored.workspaceMode !== "chat"
    || restored.session.activeId !== chat.session.activeId || restored.session.draft
    || restored.session.count !== 1 || !await hasOfflineConversation(url, token)
  ) throw Error("Original chat was not restored.");
  console.log(
    `Verified CoBun ${version} desktop runtime, Chat and Task navigation, authentication, stale request rejection, layout, and CSS.`,
  );
} finally {
  output.close();
  if (launcher.exitCode === null && launcher.signalCode === null) {
    const exited = once(launcher, "exit");
    launcher.kill("SIGTERM");
    await exited;
  }
  rmSync(workspace, { force: true, recursive: true });
}
