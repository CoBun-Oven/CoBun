import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { webkit } from "@playwright/test";
import { testEnvironment } from "../testing/environment.mjs";

const local = process.argv.includes("--local");
const suite = resolve(local ? "output/local-review" : "output/captures");
mkdirSync(join(suite, "motion"), { recursive: true });

// Only one request in flight. The launch URL stays on a private pipe.
async function driver() {
  if (local) {
    const browser = await webkit.launch({ headless: true });
    const page = await browser.newPage({
      viewport: { width: 1200, height: 780 },
      userAgent: "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 CoBunDesktop/1",
    });
    return {
      open: url => page.goto(url),
      js: code => page.evaluate(code),
      shot: path => page.screenshot({ path }),
      close: () => browser.close(),
    };
  }
  if (process.env.GITHUB_ACTIONS !== "true") throw Error("Use --local for headless checks");
  const linux = process.platform === "linux";
  const child = spawn(
    linux
      ? "/usr/bin/cobun-desktop"
      : resolve(process.platform === "win32" ? "output/review.exe" : "output/review"),
    [],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function ask(action, value) {
    if (/[\n\r]/.test(value)) throw Error("Unexpected line break");
    child.stdin.write(action + " " + value + "\n");
    const timeout = setTimeout(() => child.kill(), 30000);
    try {
      for (;;) {
        const { value: answer, done } = await lines.next();
        if (done) throw Error("Capture host stopped at " + action);
        if (answer === "review:1") return true;
        if (answer === "review:0" && action === "js") return false;
        if (answer === "review:0") throw Error("Failed to " + action);
      }
    } finally {
      clearTimeout(timeout);
    }
  }
  return {
    open: url => ask("open", url),
    js: code => ask("js", code),
    shot: path => ask("shot", path),
    close: () => child.stdin.end(),
  };
}

const host = await driver();
Object.assign(process.env, testEnvironment());
const { DEFAULT_CONFIG } = await import("../../packages/config/src/defaults.js");
const { startCoBunWebUi } = await import("../../packages/cli/src/runtime/webui/WebUiServer.js");
const cwd = join(tmpdir(), "Fieldnotes");
mkdirSync(join(cwd, "src"), { recursive: true });
writeFileSync(join(cwd, "README.md"), "# Fieldnotes\n\n本地笔记工作区。\n");
writeFileSync(join(cwd, "src", "draft.ts"), "export const autosave = true;\n");
const config = structuredClone(DEFAULT_CONFIG);
config.language = "zh";
config.providers = {
  deepseek: {
    ...config.providers.deepseek,
    apiKey: "demo-only",
    baseUrl: "https://demo.invalid/v1",
  },
  openai: {
    ...config.providers.openai,
    apiKey: "demo-only",
    baseUrl: "https://demo.invalid/v1",
    models: [
      "gpt-6.3-astra",
      "gpt-6.2-astra",
      "gpt-6.2-sol",
      "gpt-6.1-terra",
      "gpt-6.1-sol",
      "gpt-6-astra",
    ],
  },
  "google-ai-studio": {
    ...config.providers["google-ai-studio"],
    apiKey: "demo-only",
    baseUrl: "https://demo.invalid/v1",
    models: ["gemini-3.1-pro", "gemini-3.1-flash-image"],
  },
};
config.provider.default = "openai";
config.models.default = "gpt-6.3-astra";
const updatedAt = new Date().toISOString();
const messages = [
  "切换项目时，我写到一半的笔记还能找回来吗？",
  "可以。草稿会按项目分别保存，回来时会恢复上次编辑的位置。\n\n我检查了三个场景。\n\n| 操作 | 结果 |\n| --- | --- |\n| 切换项目 | 各自保留草稿 |\n| 重新打开窗口 | 恢复编辑位置 |\n| 发送成功 | 清空当前草稿 |",
  "对应的逻辑放在哪？",
  "在 `src/draft.ts`。保存和恢复都使用同一个项目标识。",
];
const sessions = ["草稿恢复机制", "整理阅读清单", "深色模式配色"].map((title, i) => ({
  id: "demo-" + i,
  title,
  updatedAt,
}));
async function serve(mode) {
  return startCoBunWebUi({
    cwd,
    workspaceMode: mode,
    config,
    port: 0,
    open: false,
    updateSettings: async () => ({ ok: true }),
    loop: {
      getSessionId: () => "demo-0",
      getSessions: () => sessions,
      getHistory: () =>
        mode === "chat"
          ? []
          : messages.map((text, i) => ({
            id: "m" + i,
            role: i % 2 ? "assistant" : "user",
            createdAt: updatedAt,
            content: [{ type: "text", text }],
          })),
      getRelevantFiles: () => [
        { path: "README.md", readOnly: true },
        { path: "src/draft.ts", readOnly: false },
      ],
    },
  });
}
async function until(code) {
  for (let i = 0; i < 120; i++) {
    if (await host.js("!!(" + code + ")")) return;
    await wait(100);
  }
  throw Error("View not ready: " + code);
}
const find = selector => "document.querySelector(" + JSON.stringify(selector) + ")";
const visible = selector => until(find(selector) + "?.getClientRects().length");
async function click(selector) {
  if (!await host.js("(" + find(selector) + ".click(),true)"))
    throw Error("Cannot click " + selector);
}
async function capture(theme, view, selector) {
  await visible(selector);
  if (view === "task" || view === "tools") {
    // The composer can be ready before session history has finished painting.
    await until(
      "document.querySelectorAll('#messages .message-content').length === " + messages.length
        + " && document.querySelector('#messages').textContent.includes('src/draft.ts')",
    );
    await until(
      "Array.from(document.querySelectorAll('#messages .message')).every(m => getComputedStyle(m).opacity === '1')",
    );
  }
  await wait(780);
  await visible(selector);
  await until(
    "document.fonts.status==='loaded' && document.documentElement.dataset.theme==='" + theme
      + "' && document.body.dataset.desktop==='true'",
  );
  await until("window.innerWidth === 1200 && window.innerHeight === 780");
  await host.shot(join(suite, view + "-" + theme + ".png"));
  console.log(theme, view);
}
async function record() {
  const times = [];
  const started = performance.now();
  let opened = false;
  while (performance.now() - started < 2200 && times.length < 65) {
    const time = performance.now() - started;
    if (!opened && time > 400) {
      await click("#modelSelectTrigger");
      opened = true;
    }
    await host.shot(join(suite, "motion", times.length + ".png"));
    times.push(Math.round(time));
    await wait(Math.max(0, 58 - (performance.now() - started - time)));
  }
  if (!opened || times.length < 4) throw Error("Insufficient frames");
  writeFileSync(join(suite, "motion", "times.json"), JSON.stringify(times));
}
try {
  for (const theme of ["light", "dark"]) {
    for (const mode of ["chat", "task"]) {
      const handle = await serve(mode);
      try {
        await host.open(handle.url);
        await until(
          "location.origin === " + JSON.stringify(new URL(handle.url).origin)
            + " && document.querySelector('#connectionState.is-connected') && document.readyState==='complete'",
        );
        await click("[data-theme-value=" + theme + "]");
        await capture(theme, mode, "#modelSelectTrigger");
        if (mode === "chat") {
          if (theme === "light") await record();
          else await click("#modelSelectTrigger");
          await capture(theme, "models", "#mp-cards .tile");
        } else {
          await click("#tasksButton");
          await capture(theme, "tools", "#runPanel");
          await click("#tasksButton");
          await wait(400);
          await click("#inspectorButton");
          await capture(theme, "settings", "#settingsGeneralTab");
        }
      } finally {
        await handle.close();
      }
    }
  }
} finally {
  await host.close();
}
