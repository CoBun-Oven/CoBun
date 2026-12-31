import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { request } from "node:http";
import { CoBunWebUiRuntime } from "./WebUiRuntime.js";
import { PROVIDER_FORM_PRESETS } from "../providers/ProviderTemplates.js";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  mockTools as vi,
} from "../../../../../scripts/testing/support.mjs";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { eventBus } from "@cobun-oven/core";
import { ConfigSchema } from "@cobun-oven/config";
import {
  parseWebUiArgs,
  startCoBunWebUi,
  stopCoBunWebUi,
  updateCoBunWebUiOptions,
} from "./WebUiServer.js";
import { WEB_UI_CLIENT_SCRIPT } from "./WebUiShell.js";
import { renderWebUiPage } from "../../workspace-ui/WebUiPage.js";
import { sanitizeWebEventPayload } from "./WebUiSecurity.js";
import { WEB_UI_STYLES } from "../../workspace-ui/WebUiStyles.js";

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
}

function createDeferred<T>(): Deferred<T> {
  let resolvePromise: (value: T) => void = () => {
    throw new Error("Deferred promise was not initialized.");
  };
  const promise = new Promise<T>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: resolvePromise };
}

function collectSseEvents(response: Response): {
  events: Array<Record<string, unknown>>;
  close(): Promise<void>;
} {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("SSE response has no readable body.");
  const decoder = new TextDecoder();
  const events: Array<Record<string, unknown>> = [];
  let buffer = "";
  const reading = (async () => {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) return;
      buffer += decoder.decode(chunk.value, { stream: true });
      let boundary = buffer.indexOf("\n\n");
      while (boundary >= 0) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const data = frame
          .split("\n")
          .filter((line) => line.startsWith("data: "))
          .map((line) => line.slice(6))
          .join("\n");
        if (data) events.push(JSON.parse(data) as Record<string, unknown>);
        boundary = buffer.indexOf("\n\n");
      }
    }
  })().catch(() => undefined);

  return {
    events,
    close: async () => {
      await reader.cancel().catch(() => undefined);
      await reading;
    },
  };
}

async function readSseEvent(
  response: Response,
  expectedKind: string,
): Promise<Record<string, unknown>> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("SSE response has no readable body.");
  const decoder = new TextDecoder();
  let buffer = "";
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timeout = setTimeout(
      () => reject(new Error("Timed out waiting for SSE.")),
      2_000,
    );
  });

  try {
    while (true) {
      const chunk = await Promise.race([reader.read(), timedOut]);
      if (chunk.done) throw new Error("SSE stream ended unexpectedly.");
      buffer += decoder.decode(chunk.value, { stream: true });
      let boundary = buffer.indexOf("\n\n");
      while (boundary >= 0) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const data = frame
          .split("\n")
          .filter((line) => line.startsWith("data: "))
          .map((line) => line.slice(6))
          .join("\n");
        if (data) {
          const event = JSON.parse(data) as Record<string, unknown>;
          if (event.kind === expectedKind) return event;
        }
        boundary = buffer.indexOf("\n\n");
      }
    }
  } finally {
    if (timeout) clearTimeout(timeout);
    await reader.cancel().catch(() => undefined);
  }
}

describe("WebUiServer", () => {
  let workspaceRoot: string;
  beforeEach(() => {
    workspaceRoot = mkdtempSync(join(tmpdir(), "cobun-webui-workspace-"));
  });
  afterEach(async () => {
    await stopCoBunWebUi();
    rmSync(workspaceRoot, { recursive: true, force: true });
  });

  it("opens by default and respects explicit browser launch flags", () => {
    for (const key of ["SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"]) {
      expect(parseWebUiArgs("--open --port 6047", { [key]: "remote" })).toEqual({
        port: 6047,
        open: false,
      });
    }
    expect(parseWebUiArgs("--browser")).toEqual({ port: undefined, open: true, browser: true });
    expect(parseWebUiArgs("--browser --no-open")).toEqual({ port: undefined, open: false });
    expect(parseWebUiArgs("--browser", { SSH_TTY: "remote" }).open).toBe(false);
    expect(parseWebUiArgs("")).toEqual({ port: undefined, open: true });
    expect(parseWebUiArgs("6060")).toEqual({ port: 6060, open: true });
    expect(parseWebUiArgs("--port=0")).toEqual({ port: 0, open: true });
    expect(parseWebUiArgs("--port 6080")).toEqual({
      port: 6080,
      open: true,
    });
    expect(parseWebUiArgs("6060 --no-open")).toEqual({
      port: 6060,
      open: false,
    });
    expect(parseWebUiArgs("--open --port 6047")).toEqual({
      port: 6047,
      open: true,
    });
    expect(parseWebUiArgs("--open")).toEqual({
      port: undefined,
      open: true,
    });
    expect(parseWebUiArgs("--open --no-open").open).toBe(false);
    expect(parseWebUiArgs("--no-open --open").open).toBe(true);
  });

  it("leaves initial keyboard focus to the address bar in the native browser", () => {
    expect(
      renderWebUiPage({
        providerPresets: PROVIDER_FORM_PRESETS,
        language: "en",
        version: "4.0.1",
        nativeBrowserAvailable: true,
      }),
    ).toMatch(/<textarea id="prompt"[^>]* autofocus/);
    expect(
      renderWebUiPage({
        providerPresets: PROVIDER_FORM_PRESETS,
        language: "en",
        version: "4.0.1",
        nativeBrowserAvailable: true,
        autofocusComposer: false,
      }),
    ).not.toMatch(/<textarea id="prompt"[^>]* autofocus/);
  });

  it("ships valid standalone client assets and localized markup", () => {
    expect(() => new Function(WEB_UI_CLIENT_SCRIPT)).not.toThrow();
    expect(WEB_UI_STYLES).toContain("100dvh");
    expect(WEB_UI_STYLES).toContain("prefers-reduced-motion");
    const localizedPage = renderWebUiPage({
      providerPresets: PROVIDER_FORM_PRESETS,
      savedLayout: { sidebarWidth: 280 },
      language: "zh",
      version: "4.0.1",
      nativeBrowserAvailable: true,
    });
    expect(localizedPage).toContain('data-saved-sidebar-width="280"');
    expect(localizedPage).not.toMatch(/<[^>]+\sstyle=/i);
    expect(localizedPage).toContain('lang="zh-CN"');
    expect(localizedPage).toContain("准备从哪里开始");
    expect(localizedPage).toContain('id="fullAccessDialog"');
    expect(localizedPage).toContain("开启完整访问？");
    const traditionalPage = renderWebUiPage({
      providerPresets: PROVIDER_FORM_PRESETS,
      language: "zh-TW",
      version: "4.0.1",
      nativeBrowserAvailable: true,
    });
    expect(traditionalPage).toContain('lang="zh-TW"');
    expect(traditionalPage).toContain("準備從哪裡開始");
    expect(traditionalPage).toContain("開啟完整取用？");
    expect(traditionalPage).toContain('data-language-value="zh-TW"');
    expect(localizedPage).toContain('class="cobun-mark workspace-mark"');
    expect(localizedPage).toContain('class="cobun-bun-dome"');
    expect(localizedPage).not.toContain('id="cobunAvatarTemplate"');
    expect(localizedPage).not.toContain('class="cobun-mark message-mark"');
    expect(localizedPage).toContain(
      'id="sidebarCollapseButton" type="button" aria-label="收起导航"',
    );
    expect(localizedPage).toContain('id="projectToggle"');
    expect(localizedPage).toContain(
      'aria-expanded="true" aria-controls="projectChatBody"',
    );
    expect(localizedPage).not.toContain('id="projectChatCount"');
    expect(localizedPage).not.toContain('id="projectArchiveCount"');
    expect(localizedPage).toContain(
      'id="projectChatBody" role="region" aria-label="对话" tabindex="0"',
    );
    expect(localizedPage).toContain('id="newProjectButton"');
    expect(localizedPage).not.toContain('id="projectDialog"');
    expect(localizedPage).not.toContain('id="projectPathInput"');
    expect(localizedPage).toContain(
      'class="project-list" id="projectList" role="region" aria-label="最近项目" tabindex="0"',
    );
    expect(localizedPage).toContain('id="providerSelect"');
    expect(localizedPage).toContain('id="modelSelectTrigger"');
    expect(localizedPage).toContain('id="modelPicker"');
    expect(localizedPage).toContain('id="effortSelectTrigger"');
    expect(localizedPage).not.toContain('id="settingsModelSelect"');
    expect(localizedPage).toContain('id="imageModel"');
    expect(localizedPage).toContain('id="videoModel"');
    expect(localizedPage).toContain('id="settingsAgentProfileSelect"');
    expect(localizedPage).toContain(
      'id="buildPlanButton" type="button" data-task-action="plan"',
    );
    expect(localizedPage).toContain(
      'id="parallelImproveButton" type="button" data-task-action="parallel-improve"',
    );
    expect(localizedPage).toContain("在可用时通过 Git 工作树隔离改动");
    expect(localizedPage).toContain('id="recentSessions"');
    expect(localizedPage).toContain('aria-label="对话"');
    expect(localizedPage).not.toContain(">undefined</svg>");
    expect(localizedPage).not.toContain('id="activeTaskTitle"');
    expect(localizedPage).not.toContain('id="archivedSessions"');
    expect(localizedPage).not.toContain('id="archiveToggle"');
    expect(localizedPage).toContain('id="archivedChatRows"');
    expect(localizedPage).toContain('id="standaloneSessions"');
    expect(localizedPage).toContain('id="sessionDeleteDialog"');
    expect(localizedPage).toContain(
      'rel="icon" type="image/svg+xml" href="/assets/cobun-mark.svg"',
    );
    expect(localizedPage).toContain('id="emptyComposerSlot"');
    expect(localizedPage).toContain('id="contextPicker"');
    expect(localizedPage).toContain('id="contextSearch"');
    expect(localizedPage).toContain('id="contextShelf"');
    expect(localizedPage).toContain('id="contextFileList"');
    expect(localizedPage).toContain('id="clearContextButton"');
    expect(localizedPage).toContain('aria-controls="contextResults"');
    expect(localizedPage).toContain("搜索工作区文件…");
    expect(localizedPage).toContain('id="connectionHelp"');
    expect(localizedPage.indexOf('id="connectionHelp"')).toBeLessThan(
      localizedPage.indexOf('id="conversation"'),
    );
    expect(localizedPage).toContain("页面会自动重连");
    expect(localizedPage).toContain("autofocus");
    expect(localizedPage).not.toContain('class="orbit-companion"');
    expect(localizedPage).toContain('id="inspector"');
    expect(localizedPage).toContain('id="inspectorBackdrop"');
    expect(localizedPage).toContain('id="tasksButton"');
    expect(localizedPage).toContain('id="tasksPanel"');
    expect(localizedPage).toContain('id="taskOverview"');
    expect(localizedPage).toContain('aria-modal="true"');
    expect(localizedPage).toContain('id="commandPalette"');
    expect(localizedPage).toContain('id="slashCommandMenu"');
    expect(localizedPage).toContain('aria-controls="slashCommandResults"');
    expect(localizedPage).toContain(
      'aria-label="命令帮助" aria-haspopup="dialog"',
    );
    expect(localizedPage).toContain('aria-labelledby="commandPaletteTitle"');
    expect(localizedPage).toContain('aria-label="搜索操作…"');
    expect(localizedPage).toContain('aria-controls="commandResults"');
    expect(localizedPage).toContain('aria-autocomplete="list"');
    expect(localizedPage).toContain("需要时使用已配置的搜索工具</span>");
    expect(localizedPage).toContain('id="searchDependencies"');
    expect(localizedPage).toContain('class="switch-track" aria-hidden="true"');
    expect(localizedPage).toContain('aria-label="Agent 搜索"');
    expect(localizedPage).toContain(
      'id="searchToggle" type="button" aria-label="Agent 搜索"',
    );
    expect(localizedPage).toContain('data-mode="normal" aria-pressed="false"');
    expect(localizedPage).toContain(
      'data-theme-value="system" aria-pressed="false"',
    );
    expect(localizedPage).toContain('role="dialog" aria-modal="true" aria-label="设置"');
    expect(localizedPage).toContain('class="settings-about-brand"');
    expect(localizedPage).toContain('aria-label="设置分区"');
    expect(localizedPage).toContain(
      'data-settings-target="settingsCapabilities"',
    );
    expect(localizedPage).toContain('id="settingsGeneral"');
    expect(localizedPage).toContain('id="settingsCapabilities"');
    expect(localizedPage).toContain('id="settingsModels"');
    expect(localizedPage).toContain('id="settingsSecurity"');
    expect(localizedPage).toContain('id="settingsAbout"');
    expect(localizedPage).not.toContain('id="applyModel" type="button" disabled');
    expect(localizedPage).toContain(
      'id="clearActivity" type="button" disabled',
    );
    expect(localizedPage).toContain("当前对话还没有工具调用。");
    expect(localizedPage).toContain(
      '<option value="normal" selected aria-description="写入和执行前询问">标准</option>',
    );
    expect(localizedPage).toContain('aria-label="滚动到最新消息"');
    expect(localizedPage).toContain('class="ui-icon"');
    const englishPage = renderWebUiPage({
      providerPresets: PROVIDER_FORM_PRESETS,
      language: "en",
      version: "4.0.1",
      nativeBrowserAvailable: true,
    });
    const windowsPage = renderWebUiPage({
      providerPresets: PROVIDER_FORM_PRESETS,
      language: "en",
      version: "1.1.1",
      nativeBrowserAvailable: false,
      host: "Windows",
      generalChat: true,
    });
    const linuxPage = renderWebUiPage({
      providerPresets: PROVIDER_FORM_PRESETS,
      language: "en",
      version: "1.2.0",
      nativeBrowserAvailable: false,
      host: "Linux",
    });
    expect(linuxPage).toContain('data-desktop="true"');
    expect(linuxPage).toContain('data-linux-desktop="true"');
    expect(linuxPage).not.toContain("data-windows-desktop");
    expect(linuxPage).toContain("Apache-2.0 · Linux · Local loopback");
    expect(linuxPage).not.toContain('id="windowControls"');
    expect(linuxPage).not.toContain('id="desktopUpdateSettings"');
    expect(englishPage).not.toContain("data-windows-desktop");
    expect(windowsPage).toContain('data-windows-desktop="true"');
    expect(windowsPage).toContain('data-desktop="true"');
    expect(windowsPage).toContain("Apache-2.0 · Windows · Local loopback");
    expect(windowsPage).toContain('id="windowControls" hidden');
    expect(englishPage).not.toContain('id="windowControls"');
    expect(windowsPage).toContain("workspace-mark");
    expect(windowsPage).toContain("<strong>CoBun</strong>");
    expect(windowsPage).not.toContain("Uses the native macOS window controls");
    expect(englishPage).toContain(
      'role="alertdialog" aria-modal="true" aria-labelledby="fullAccessTitle"',
    );
    expect(englishPage).toContain(
      'aria-label="Commands" aria-haspopup="dialog"',
    );
    expect(englishPage).toContain('aria-label="Search actions…"');
    expect(localizedPage).toContain('id="contextMeter"');
    expect(localizedPage).toContain('aria-hidden="true"');
    expect(localizedPage).toContain('tabindex="-1" inert');
    expect(WEB_UI_CLIENT_SCRIPT).toContain("ensureStreamingTurn(event.turnId)");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("void reconcileStatus()");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("state.eventRetryAttempt");
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "elements.events.querySelector('.activity-row')",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "elements.sidebar.inert = sidebarHidden",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("elements.inspector.inert = !open");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("sidebarReturnFocus.focus()");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("elements.inspectorClose.focus()");
    expect(WEB_UI_CLIENT_SCRIPT).toContain("returnTarget.focus()");
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "elements.appShell.classList.toggle('is-busy', busy)",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "elements.composerAnchor.before(elements.composerDock)",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain(
      "aborted ? 'warning' : failed ? 'error' : 'success'",
    );
    expect(WEB_UI_CLIENT_SCRIPT).toContain("command === '/doctor'");
  });

  it("creates versioned Skills and local workflows through the authenticated API", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-webui-capability-"));
    try {
      const handle = await startCoBunWebUi({
        cwd,
        config: ConfigSchema.parse({
          skills: { directories: [".agents/skills"] },
        }),
        port: 0,
      });
      const handleUrl = new URL(handle.url);
      const token = new URLSearchParams(handleUrl.hash.slice(1)).get("token");
      const headers = {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      };
      const initialCompletions = await fetch(
        `${handleUrl.origin}/api/completions?query=`,
        { headers: { Authorization: `Bearer ${token}` } },
      ).then((response) => response.json());
      expect(initialCompletions.commands).not.toContain("/mcm-draft");
      const skillResponse = await fetch(`${handleUrl.origin}/api/capability`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          kind: "skill",
          name: "data-review",
          description: "Review structured data.",
          instructions: "Inspect the data and report evidence.",
          scope: "versioned",
        }),
      });
      const invalidScopeResponse = await fetch(
        `${handleUrl.origin}/api/capability`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            kind: "skill",
            name: "invalid-scope",
            description: "Must be rejected at the request boundary.",
            instructions: "Do not create this Skill.",
            scope: "shared",
          }),
        },
      );
      const undiscoverableScopeResponse = await fetch(
        `${handleUrl.origin}/api/capability`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            kind: "skill",
            name: "hidden-local",
            description: "Must not be written outside configured discovery.",
            instructions: "Reject this request before writing files.",
            scope: "local",
          }),
        },
      );
      const missingSkillWorkflowResponse = await fetch(
        `${handleUrl.origin}/api/capability`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            kind: "workflow",
            name: "broken-draft",
            description: "A workflow with an invalid dependency.",
            instructions: "This workflow must not be written.",
            skills: ["missing-skill"],
          }),
        },
      );
      const workflowResponse = await fetch(
        `${handleUrl.origin}/api/capability`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            kind: "workflow",
            name: "mcm-draft",
            description: "Draft a modeling paper.",
            instructions: "Analyze inputs and draft the paper.",
            skills: ["data-review"],
            argumentHint: "<problem.pdf> <data.csv>",
          }),
        },
      );
      const skillPath = join(
        cwd,
        ".agents",
        "skills",
        "data-review",
        "SKILL.md",
      );
      writeFileSync(
        skillPath,
        `${readFileSync(skillPath, "utf8")}\nRead [rules](references/missing.md).\n`,
      );
      const catalog = await fetch(`${handleUrl.origin}/api/skills`, {
        headers: { Authorization: `Bearer ${token}` },
      }).then((response) => response.json());
      const refreshedCompletions = await fetch(
        `${handleUrl.origin}/api/completions?query=mcm`,
        { headers: { Authorization: `Bearer ${token}` } },
      ).then((response) => response.json());

      expect(skillResponse.status).toBe(201);
      expect(invalidScopeResponse.status).toBe(400);
      expect(existsSync(join(cwd, ".agents", "skills", "invalid-scope"))).toBe(
        false,
      );
      expect(undiscoverableScopeResponse.status).toBe(400);
      expect(await undiscoverableScopeResponse.json()).toMatchObject({
        ok: false,
        message: expect.stringContaining(".cobun/skills"),
      });
      expect(existsSync(join(cwd, ".cobun", "skills", "hidden-local"))).toBe(
        false,
      );
      for (const directory of ["agents", "references", "scripts", "assets"]) {
        expect(
          existsSync(join(cwd, ".agents", "skills", "data-review", directory)),
        ).toBe(true);
      }
      expect(missingSkillWorkflowResponse.status).toBe(400);
      expect(await missingSkillWorkflowResponse.json()).toMatchObject({
        ok: false,
        message: expect.stringContaining("missing-skill"),
      });
      expect(
        existsSync(join(cwd, ".cobun", "commands", "broken-draft.md")),
      ).toBe(false);
      expect(workflowResponse.status).toBe(201);
      expect(catalog.skills).toEqual([
        expect.objectContaining({ name: "data-review" }),
      ]);
      expect(catalog.diagnostics).toContainEqual(
        expect.objectContaining({ code: "missing-resource" }),
      );
      expect(catalog.workflows).toEqual([
        expect.objectContaining({ name: "mcm-draft" }),
      ]);
      expect(refreshedCompletions.commands).toContain("/mcm-draft");
      expect(
        readFileSync(join(cwd, ".cobun", "commands", "mcm-draft.md"), "utf8"),
      ).toContain("Use $data-review.");
      expect(
        readFileSync(join(cwd, ".cobun", "commands", "mcm-draft.md"), "utf8"),
      ).toContain("argument-hint: <problem.pdf> <data.csv>");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("serves authenticated workspace file completions", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-webui-files-"));
    mkdirSync(join(cwd, "src", "runtime"), { recursive: true });
    mkdirSync(join(cwd, "node_modules", "private"), { recursive: true });
    mkdirSync(join(cwd, ".cobun", "commands"), { recursive: true });
    writeFileSync(join(cwd, "src", "index.ts"), "export {};\n");
    writeFileSync(join(cwd, "src", "runtime", "indexer.ts"), "export {};\n");
    writeFileSync(join(cwd, "node_modules", "private", "index.ts"), "hidden\n");
    writeFileSync(
      join(cwd, ".cobun", "commands", "release-review.md"),
      "---\ndescription: Review the pending release\nargument-hint: <scope>\n---\nReview this release: $ARGUMENTS\n",
    );

    try {
      const handle = await startCoBunWebUi({
        cwd,
        port: 0,
        open: true,
        config: ConfigSchema.parse({}),
      });
      expect(handle.browserOpened).toBe(false);
      const url = new URL(handle.url);
      const token = new URLSearchParams(url.hash.slice(1)).get("token");
      const endpoint = `${url.origin}/api/completions?query=index`;

      const unauthorized = await fetch(endpoint);
      expect(unauthorized.status).toBe(401);

      const response = await fetch(endpoint, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        files: ["src/index.ts", "src/runtime/indexer.ts"],
        commands: [],
        total: 2,
      });

      const commandResponse = await fetch(
        `${url.origin}/api/completions?query=`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      expect(commandResponse.status).toBe(200);
      expect(await commandResponse.json()).toMatchObject({
        commands: expect.arrayContaining(["/goal", "/help", "/release-review"]),
        commandDetails: expect.arrayContaining([
          {
            command: "/release-review",
            description: "Review the pending release",
            argumentHint: "<scope>",
            category: "workflow",
            source: "project",
          },
        ]),
      });

      const invalid = await fetch(
        `${url.origin}/api/completions?query=${"x".repeat(201)}`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      expect(invalid.status).toBe(400);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("refreshes cached file completions immediately after a checkout in a nested workspace", async () => {
    const repo = mkdtempSync(join(tmpdir(), "cobun-webui-checkout-"));
    const cwd = join(repo, "app");
    const git = (...args: string[]) =>
      execFileSync("git", [
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.test",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ], { cwd: repo, stdio: "ignore" });
    try {
      git("init", "-b", "main");
      mkdirSync(cwd);
      writeFileSync(join(cwd, "first.ts"), "export {}");
      git("add", "app");
      git("commit", "-m", "first");
      git("checkout", "-b", "second");
      git("mv", "app/first.ts", "app/second.ts");
      git("commit", "-m", "second");
      git("checkout", "main");
      const handle = await startCoBunWebUi({
        cwd,
        port: 0,
        open: false,
        config: ConfigSchema.parse({}),
      });
      const url = new URL(handle.url);
      const headers = {
        Authorization: "Bearer " + new URLSearchParams(url.hash.slice(1)).get("token"),
      };
      const candidates = async () =>
        (await fetch(url.origin + "/api/completions", { headers })).json();
      expect(await candidates()).toMatchObject({ files: ["first.ts"] });
      git("checkout", "second");
      expect(await candidates()).toMatchObject({ files: ["second.ts"] });
      git("checkout", "main");
      expect(await candidates()).toMatchObject({ files: ["first.ts"] });
    } finally {
      await stopCoBunWebUi();
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("enforces one consistent pending attachment capacity", async () => {
    const handle = await startCoBunWebUi({
      cwd: process.cwd(),
      config: ConfigSchema.parse({}),
      port: 0,
      submitPrompt: vi.fn(async () => ({ ok: true })),
    });
    const url = new URL(handle.url);
    const token = new URLSearchParams(url.hash.slice(1)).get("token");
    const malformedJson = await fetch(`${url.origin}/api/chat`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: '{"prompt":',
    });
    expect(malformedJson.status).toBe(400);
    const incompleteBrowserAttachment = await fetch(`${url.origin}/api/chat`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        prompt: "Inspect the page",
        browserTabId: "50c0a8f1-cf7a-41e3-9837-4fb399d7e5eb",
      }),
    });
    expect(incompleteBrowserAttachment.status).toBe(400);
    const oversized = await fetch(
      `${url.origin}/api/attachment?name=oversized.png`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "image/png",
        },
        body: new Uint8Array(5 * 1024 * 1024 + 1),
      },
    );
    expect(oversized.status).toBe(413);
    const statuses = await Promise.all(
      Array.from({ length: 17 }, async (_, index) => {
        const response = await fetch(
          `${url.origin}/api/attachment?name=image-${index}.png`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "image/png",
            },
            body: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
          },
        );
        return response.status;
      }),
    );

    expect(statuses.filter((status) => status === 201)).toHaveLength(16);
    expect(statuses.filter((status) => status === 429)).toHaveLength(1);
  });

  it("allowlists and redacts events before sending them to browsers", () => {
    expect(
      sanitizeWebEventPayload("tool_proposal", {
        toolCallId: "tool-1",
        toolName: "bash",
        arguments: { token: "sk-abcdefghijklmnopqrstuvwxyz1234567890" },
        explanation: "run a check",
      }),
    ).toEqual({
      toolCallId: "tool-1",
      toolName: "bash",
      explanation: "run a check",
    });
    expect(
      sanitizeWebEventPayload("error", {
        message: "Bearer sensitive-token-value",
        stack: "private stack",
      }),
    ).toEqual({ message: "Bearer ***REDACTED***" });
    expect(
      sanitizeWebEventPayload("agent_completed", {
        result: { private: true },
      }),
    ).toBeUndefined();
  });

  it("serves the CoBun graphical page and status API", async () => {
    const submitted: string[] = [];
    const patches: unknown[] = [];
    const sessionActions: unknown[] = [];
    const approvalDecisions: unknown[] = [];
    const handle = await startCoBunWebUi({
      cwd: workspaceRoot,
      port: 0,
      config: ConfigSchema.parse({
        provider: { default: "deepseek-openai" },
        providers: {
          "deepseek-openai": {
            type: "openai-compatible",
            models: ["deepseek-flash"],
            baseUrl:
              "https://api-user:api-password@api.deepseek.com/v1?api_key=query-secret#Bearer-sensitive-token",
          },
        },
        models: {
          default: "deepseek-flash",
          fast: "deepseek-flash",
          planner: "deepseek-v4-pro",
          coder: "deepseek-v4-pro",
        },
        permissions: {
          mode: "normal",
          protectedPaths: ["private-permission-marker"],
        },
        tools: {
          webSearch: {
            enabled: true,
            provider: "auto",
            maxResults: 8,
            searxngUrls: [
              "https://search-user:search-password@example.invalid/?token=search-secret",
            ],
            tavilyApiKeyEnv: "PRIVATE_TAVILY_KEY",
            tavilyBaseUrl: "https://tavily-user:tavily-password@example.invalid/?key=tavily-secret",
          },
          mcp: { enabled: false },
        },
        skills: {
          enabled: true,
          directories: ["https://skill-user:skill-password@example.invalid"],
        },
        context: { maxFilesToIndex: 5000, compactThreshold: 0.75 },
      }),
      loop: {
        getSessionId: () => "sess-test",
        getSessions: () => [{ id: "sess-test" }],
        getHistory: () => [
          {
            id: "msg-1",
            role: "user",
            content: [{ type: "text", text: "hello" }],
          },
          {
            id: "msg-internal",
            role: "user",
            metadata: { kind: "cobun_volatile_context" },
            content: [{ type: "text", text: "private RAG context" }],
          },
          {
            id: "msg-2",
            role: "assistant",
            content: [
              { type: "thinking", text: "checking" },
              { type: "text", text: "done" },
              {
                type: "tool_call",
                toolCall: { id: "tool-1", name: "read_file" },
              },
            ],
          },
          {
            id: "msg-3",
            role: "tool",
            content: [
              {
                type: "tool_result",
                toolResult: {
                  toolCallId: "tool-1",
                  name: "read_file",
                  content: "sensitive file contents are not serialized",
                  isError: false,
                },
              },
            ],
          },
        ],
        getRelevantFiles: () => [{ path: "src/index.ts" }],
      },
      submitPrompt: async (prompt) => {
        submitted.push(prompt);
        return { ok: true };
      },
      updateSettings: async (patch) => {
        patches.push(patch);
        return { ok: true };
      },
      updateSession: async (action) => {
        sessionActions.push(action);
        return { ok: true };
      },
      getPendingApproval: () => ({
        id: "approval-12345678",
        kind: "tool",
        title: "Allow bash?",
        reason: "Bearer private-approval-token",
        preview: "pnpm test",
        requestedAt: "2026-07-17T00:00:00.000Z",
      }),
      respondToApproval: async (decision) => {
        approvalDecisions.push(decision);
        return { ok: decision.id === "approval-12345678" };
      },
    });
    const handleUrl = new URL(handle.url);
    const token = new URLSearchParams(handleUrl.hash.slice(1)).get("token");
    const baseUrl = `${handleUrl.origin}/`;
    const authHeaders = { Authorization: `Bearer ${token}` };

    const htmlResponse = await fetch(handle.url);
    const html = await htmlResponse.text();
    const css = await fetch(`${baseUrl}assets/cobun.css`).then((response) => response.text());
    const script = await fetch(`${baseUrl}assets/cobun.js`).then((response) => response.text());
    const faviconResponse = await fetch(`${baseUrl}assets/cobun-mark.svg`);
    const favicon = await faviconResponse.text();
    const status = await fetch(`${baseUrl}api/status`, {
      headers: authHeaders,
    }).then((response) => response.json());
    const messages = await fetch(`${baseUrl}api/messages`, {
      headers: authHeaders,
    }).then((response) => response.json());
    const invalidMessagePage = await fetch(
      `${baseUrl}api/messages?limit=1000`,
      { headers: authHeaders },
    );
    const skillsCatalog = await fetch(`${baseUrl}api/skills`, {
      headers: authHeaders,
    }).then((response) => response.json());
    const approval = await fetch(`${baseUrl}api/approval`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ id: "approval-12345678", approved: true }),
    }).then((response) => response.json());
    const chat = await fetch(`${baseUrl}api/chat`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "hi from web" }),
    }).then((response) => response.json());
    const invalidProvider = await fetch(`${baseUrl}api/provider`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ action: "save", preset: "unknown", apiKey: "test-private-input" }),
    });
    expect(invalidProvider.status).toBe(400);
    expect(await invalidProvider.json()).toEqual({
      ok: false,
      message: "Invalid request parameters.",
    });
    const unconfirmedFullAccess = await fetch(`${baseUrl}api/settings`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ permissionMode: "auto" }),
    });
    const settings = await fetch(`${baseUrl}api/settings`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "deepseek-v4-pro",
        permissionMode: "auto",
        fullAccessConfirmed: true,
        agentMaxIterations: 500,
        webSearchEnabled: false,
        webSearchProvider: "deepseek",
        webSearchMaxResults: 12,
        skillsEnabled: true,
        skillsActivation: "explicit",
        skillsMaxActive: 2,
        skillsDisabled: ["security-review"],
      }),
    }).then((response) => response.json());
    const session = await fetch(`${baseUrl}api/session`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ action: "resume", sessionId: "sess-test" }),
    }).then((response) => response.json());
    const archivedSession = await fetch(`${baseUrl}api/session`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ action: "archive", sessionId: "sess-test" }),
    }).then((response) => response.json());
    const forkedSession = await fetch(`${baseUrl}api/session`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ action: "fork" }),
    }).then((response) => response.json());

    expect(html).toContain('class="app-workspace app-shell"');
    expect(html).toContain('class="titlebar topbar"');
    expect(html).toContain('class="main-surface conversation"');
    expect(html).not.toMatch(/{{[a-zA-Z]+}}/);
    expect(html).toContain('id="emptyState"');
    expect(html).toContain('id="projectList"');
    expect(html).toContain('id="recentProjectsShell"');
    expect(html).toContain('id="taskWorkspaceOpenFolder"');
    expect(html).toContain('data-testid="composer-input"');
    expect(html).toContain('data-testid="active-project"');
    expect(html).toContain('id="skillList"');
    expect(html).toContain('id="skillsEnabled"');
    expect(html).toContain('id="permissionSummary" role="status"');
    expect(html).toContain('id="agentMaxIterations"');
    expect(html).toContain('id="capabilityCreator"');
    expect(html).toContain('id="workflowList"');
    expect(html).toContain('id="capabilityTemplate"');
    expect(html).toContain('id="capabilityPreview"');
    expect(html).toContain('id="capabilityFormError" role="alert" hidden');
    expect(html).toContain('id="messages" role="log" aria-live="off"');
    expect(html).toContain('class="inspector-content settings-body" id="inspectorContent"');
    expect(html).toContain(
      'class="toast-region" id="toasts" aria-live="polite"',
    );
    expect(html).toContain('id="exportCapabilityCatalog"');
    expect(html).toContain('id="activityFilters"');
    expect(html).toContain('id="changeFilter"');
    expect(html).toContain("/assets/cobun.css");
    expect(html).toContain("/assets/cobun.js");
    expect(html).not.toContain("<style>");
    expect(html).not.toContain("<script>");
    expect(css).toContain(".composer-dock");
    expect(css).toContain("prefers-reduced-motion");
    expect(script).toContain("/api/chat");
    expect(script).toContain("/api/cancel");
    expect(script).toContain("/api/session");
    expect(script).toContain("/api/capability");
    expect(faviconResponse.headers.get("content-type")).toContain(
      "image/svg+xml",
    );
    expect(favicon).toContain("<svg");
    expect(favicon).toContain("#b87638");
    expect(script).toContain("/api/approval");
    expect(html).toContain('id="approvalPanel"');
    expect(script).toContain("history.replaceState");
    expect(htmlResponse.headers.get("content-security-policy")).toContain(
      "script-src 'self'",
    );
    expect(htmlResponse.headers.get("content-security-policy")).not.toContain(
      "unsafe-inline",
    );
    expect(htmlResponse.headers.get("content-security-policy")).toContain(
      "frame-src https: http://localhost:*;",
    );
    expect(htmlResponse.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(htmlResponse.headers.get("set-cookie")).toBeNull();
    expect(status.workspace).toBe(workspaceRoot);
    expect(status.provider.id).toBe("deepseek-openai");
    expect(status.provider.baseUrl).toBe("https://api.deepseek.com/v1");
    expect(status.permissions).toEqual({
      shellSandbox: "auto",
      mode: "normal",
      fullAccess: false,
      writeApproval: true,
      commandApproval: true,
      dangerousCommandsBlocked: true,
      secretsProtected: true,
      workspaceBoundary: true,
    });
    expect(status.approval).toMatchObject({
      id: "approval-12345678",
      kind: "tool",
      reason: "Bearer ***REDACTED***",
    });
    expect(status.tools.webSearch).toEqual({
      enabled: true,
      provider: "auto",
      maxResults: 8,
    });
    expect(status.skills).toEqual({
      enabled: true,
      activation: "auto",
      maxActive: 3,
    });
    expect(skillsCatalog).toMatchObject({
      enabled: true,
      activation: "auto",
      maxActive: 3,
    });
    expect(Array.isArray(skillsCatalog.skills)).toBe(true);
    expect(JSON.stringify(status)).not.toMatch(
      /api-password|query-secret|Bearer-sensitive-token|search-secret|tavily-secret|skill-password|private-permission-marker/,
    );
    expect(status.session.activeId).toBe("sess-test");
    expect(status.session.recent).toEqual([
      expect.objectContaining({ id: "sess-test", active: true }),
    ]);
    expect(status.session.historyMessages).toBe(2);
    expect(status.context.relevantFiles).toBe(1);
    expect(status.context.files).toEqual([
      { path: "src/index.ts", readOnly: false },
    ]);
    expect(status.context.filesTruncated).toBe(false);
    expect(approval).toEqual({ ok: true });
    expect(approvalDecisions).toEqual([
      { id: "approval-12345678", approved: true },
    ]);
    expect(
      status.modelOptions.map((item: { id: string }) => item.id),
    ).toContain("deepseek-flash");
    expect(messages.messages[0].text).toBe("hello");
    expect(
      messages.messages.some(
        (message: { text: string }) => message.text === "private RAG context",
      ),
    ).toBe(false);
    expect(messages.messages[1].blocks).toEqual([
      { type: "thinking", text: "checking" },
      { type: "text", text: "done" },
      {
        type: "tool",
        id: "tool-1",
        name: "read_file",
        status: "success",
      },
    ]);
    expect(messages.messages).toHaveLength(2);
    expect(
      messages.messages.map(
        (message: { position: number }) => message.position,
      ),
    ).toEqual([0, 1]);
    expect(messages.page).toMatchObject({
      total: 2,
      start: 0,
      end: 2,
      hasEarlier: false,
    });
    expect(invalidMessagePage.status).toBe(400);
    expect(chat.ok).toBe(true);
    expect(chat.turnId).toEqual(expect.any(String));
    expect(submitted).toEqual(["hi from web"]);
    expect(unconfirmedFullAccess.status).toBe(400);
    await expect(unconfirmedFullAccess.json()).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining("explicit confirmation"),
    });
    expect(settings.ok).toBe(true);
    expect(patches).toEqual([
      {
        model: "deepseek-v4-pro",
        permissionMode: "auto",
        agentMaxIterations: 500,
        webSearchEnabled: false,
        webSearchProvider: "deepseek",
        webSearchMaxResults: 12,
        skillsEnabled: true,
        skillsActivation: "explicit",
        skillsMaxActive: 2,
        skillsDisabled: ["security-review"],
      },
    ]);
    expect(session.ok).toBe(true);
    expect(archivedSession.ok).toBe(true);
    expect(forkedSession.ok).toBe(true);
    expect(sessionActions).toEqual([
      { action: "resume", sessionId: "sess-test" },
      { action: "archive", sessionId: "sess-test" },
      { action: "fork" },
    ]);

    const unauthorized = await fetch(`${baseUrl}api/status`);
    expect(unauthorized.status).toBe(401);
    for (const route of ["browser-preview", "browser-upload", "browser-download"]) {
      const retired = await fetch(baseUrl + "api/" + route, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: "{}",
      });
      expect(retired.status).toBe(404);
    }
    const unauthorizedBootstrap = await fetch(`${baseUrl}api/bootstrap`, {
      method: "POST",
    });
    expect(unauthorizedBootstrap.status).toBe(401);
    expect(unauthorizedBootstrap.headers.get("set-cookie")).toBeNull();

    const bootstrap = await fetch(`${baseUrl}api/bootstrap`, {
      method: "POST",
      headers: authHeaders,
    });
    const cookie = bootstrap.headers.get("set-cookie") || "";
    expect(bootstrap.status).toBe(200);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Strict");
    const cookieStatus = await fetch(`${baseUrl}api/status`, {
      headers: { Cookie: cookie.split(";", 1)[0] },
    });
    expect(cookieStatus.status).toBe(200);

    const crossOrigin = await fetch(`${baseUrl}api/chat`, {
      method: "POST",
      headers: {
        ...authHeaders,
        "Content-Type": "application/json",
        Origin: "https://attacker.invalid",
      },
      body: JSON.stringify({ prompt: "malicious" }),
    });
    expect(crossOrigin.status).toBe(401);

    const wrongContentType = await fetch(`${baseUrl}api/chat`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "text/plain" },
      body: JSON.stringify({ prompt: "malicious" }),
    });
    expect(wrongContentType.status).toBe(415);
  });

  it("rejects concurrent turns and supports cancellation", async () => {
    let finishTurn: (() => void) | undefined;
    const cancelled: string[] = [];
    const handle = await startCoBunWebUi({
      cwd: workspaceRoot,
      port: 0,
      config: ConfigSchema.parse({}),
      loop: { getSessionId: () => "sess-cancel" },
      submitPrompt: () =>
        new Promise((resolve) => {
          finishTurn = () => resolve({ ok: true });
        }),
      cancelPrompt: () => {
        cancelled.push("cancelled");
        finishTurn?.();
        return { ok: true };
      },
    });
    const handleUrl = new URL(handle.url);
    const token = new URLSearchParams(handleUrl.hash.slice(1)).get("token");
    const baseUrl = `${handleUrl.origin}/`;
    const headers = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    };

    const first = await fetch(`${baseUrl}api/chat`, {
      method: "POST",
      headers,
      body: JSON.stringify({ prompt: "long task", turnId: "turn_cancel_123" }),
    });
    expect(first.status).toBe(202);

    const second = await fetch(`${baseUrl}api/chat`, {
      method: "POST",
      headers,
      body: JSON.stringify({ prompt: "overlap" }),
    });
    expect(second.status).toBe(409);

    const settingsWhileBusy = await fetch(`${baseUrl}api/settings`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        permissionMode: "auto",
        fullAccessConfirmed: true,
      }),
    });
    expect(settingsWhileBusy.status).toBe(409);
    const providerWhileBusy = await fetch(`${baseUrl}api/provider`, {
      method: "POST",
      headers,
      body: JSON.stringify({ action: "activate", providerId: "openai" }),
    });
    expect(providerWhileBusy.status).toBe(409);

    const cancel = await fetch(`${baseUrl}api/cancel`, {
      method: "POST",
      headers,
      body: JSON.stringify({ turnId: "turn_cancel_123" }),
    });
    expect(cancel.status).toBe(200);
    expect(cancelled).toEqual(["cancelled"]);
    await vi.waitFor(async () => {
      const status = await fetch(`${baseUrl}api/status`, {
        headers: { Authorization: `Bearer ${token}` },
      }).then((response) => response.json());
      expect(status.turn.active).toBe(false);
    });
  });

  it("validates and forwards shared input queue mutations while a turn is active", async () => {
    const deferred = createDeferred<{ ok: boolean }>();
    const updateInputQueue = vi.fn(() => ({ ok: true }));
    const handle = await startCoBunWebUi({
      cwd: workspaceRoot,
      port: 0,
      config: ConfigSchema.parse({}),
      loop: { getSessionId: () => "sess-queue" },
      submitPrompt: () => deferred.promise,
      updateInputQueue,
    });
    const handleUrl = new URL(handle.url);
    const token = new URLSearchParams(handleUrl.hash.slice(1)).get("token");
    const headers = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    };

    const active = await fetch(`${handleUrl.origin}/api/chat`, {
      method: "POST",
      headers,
      body: JSON.stringify({ prompt: "long task", turnId: "turn_queue_123" }),
    });
    expect(active.status).toBe(202);

    for (const mutation of [
      { action: "enqueue", prompt: "old chat" },
      { action: "clear" },
      { action: "remove", inputId: "input_web_1" },
      { action: "move", inputId: "input_web_1", direction: "up" },
      { action: "update", inputId: "input_web_1", prompt: "stale edit" },
    ]) {
      const stale = await fetch(`${handleUrl.origin}/api/input-queue`, {
        method: "POST",
        headers,
        body: JSON.stringify({ ...mutation, sessionId: "previous" }),
      });
      expect(stale.status).toBe(409);
    }
    for (const action of [
      { action: "enqueue", prompt: "only for the old turn" },
      { action: "update", inputId: "input_web_1" },
    ]) {
      const stale = await fetch(`${handleUrl.origin}/api/input-queue`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          ...action,
          sessionId: "sess-queue",
          mode: "steer",
          expectedTurnId: "turn_queue_previous",
        }),
      });
      expect(stale.status).toBe(409);
    }
    expect(updateInputQueue).not.toHaveBeenCalled();
    const queued = await fetch(`${handleUrl.origin}/api/input-queue`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        action: "enqueue",
        prompt: "Preserve the public API.",
        expectedTurnId: "turn_queue_123",
        mode: "steer",
      }),
    });
    expect(queued.status).toBe(200);
    expect(updateInputQueue).toHaveBeenCalledWith({
      action: "enqueue",
      prompt: "Preserve the public API.",
      mode: "steer",
      attachments: [],
    });

    const updated = await fetch(`${handleUrl.origin}/api/input-queue`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        action: "update",
        inputId: "input_web_1",
        prompt: "Preserve both public APIs.",
      }),
    });
    expect(updated.status).toBe(200);
    expect(updateInputQueue).toHaveBeenLastCalledWith({
      action: "update",
      inputId: "input_web_1",
      prompt: "Preserve both public APIs.",
    });

    const moved = await fetch(`${handleUrl.origin}/api/input-queue`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        action: "move",
        sessionId: "sess-queue",
        inputId: "input_web_1",
        direction: "up",
      }),
    });
    expect(moved.status).toBe(200);
    expect(updateInputQueue).toHaveBeenLastCalledWith({
      action: "move",
      inputId: "input_web_1",
      direction: "up",
    });

    const emptyUpdate = await fetch(`${handleUrl.origin}/api/input-queue`, {
      method: "POST",
      headers,
      body: JSON.stringify({ action: "update", inputId: "input_web_1" }),
    });
    expect(emptyUpdate.status).toBe(400);

    const invalid = await fetch(`${handleUrl.origin}/api/input-queue`, {
      method: "POST",
      headers,
      body: JSON.stringify({ action: "remove", inputId: "../unsafe" }),
    });
    expect(invalid.status).toBe(400);

    deferred.resolve({ ok: true });
  });

  it("validates background controls, rejects stale sessions and redacts output", async () => {
    const taskId = "bg_0123456789abcdef";
    const inspectBackgroundTask = vi.fn(async (_id: string, _stop: boolean) => ({
      stdout: "x".repeat(3000) + " password=PRIVATEVALUE",
      stderr: "warning",
      truncated: false,
      unavailable: false,
    }));
    const handle = await startCoBunWebUi({
      cwd: workspaceRoot,
      port: 0,
      config: ConfigSchema.parse({}),
      loop: { getSessionId: () => "owner", inspectBackgroundTask },
    });
    const url = new URL(handle.url);
    const send = (action: string, sessionId = "owner", id = taskId) =>
      fetch(url.origin + "/api/background-task", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + new URLSearchParams(url.hash.slice(1)).get("token"),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ action, sessionId, taskId: id }),
      });
    expect((await send("stop", "stale")).status).toBe(409);
    expect((await send("inspect", "owner", "invalid")).status).toBe(400);
    expect(inspectBackgroundTask).not.toHaveBeenCalled();
    const result = await (await send("inspect")).json();
    expect(result).toMatchObject({ truncated: true, taskId });
    expect(result.output).toContain("warning");
    expect(result.output).not.toContain("PRIVATEVALUE");
    expect(result.output.length).toBeLessThan(2100);
    expect(await (await send("stop")).json()).toMatchObject({ ok: true, output: "" });
    expect(inspectBackgroundTask).toHaveBeenCalledWith(taskId, true);
  });

  it("validates and forwards targeted agent steering", async () => {
    const controlAgent = vi.fn(() => ({ ok: true }));
    const handle = await startCoBunWebUi({
      cwd: workspaceRoot,
      port: 0,
      config: ConfigSchema.parse({}),
      controlAgent,
    });
    const handleUrl = new URL(handle.url);
    const token = new URLSearchParams(handleUrl.hash.slice(1)).get("token");
    const headers = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    };

    const steered = await fetch(`${handleUrl.origin}/api/agent`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        action: "steer",
        agentId: "agent_review-1",
        prompt: "Also inspect keyboard focus.",
      }),
    });
    expect(steered.status).toBe(200);
    expect(controlAgent).toHaveBeenCalledWith({
      action: "steer",
      agentId: "agent_review-1",
      prompt: "Also inspect keyboard focus.",
    });

    const resumed = await fetch(`${handleUrl.origin}/api/agent`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        action: "resume",
        runId: "run_recover-1",
        agentId: "agent_review-1",
      }),
    });
    expect(resumed.status).toBe(200);
    expect(controlAgent).toHaveBeenLastCalledWith({
      action: "resume",
      runId: "run_recover-1",
      agentId: "agent_review-1",
    });

    const empty = await fetch(`${handleUrl.origin}/api/agent`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        action: "steer",
        agentId: "agent_review-1",
        prompt: "   ",
      }),
    });
    expect(empty.status).toBe(400);
    const unsafe = await fetch(`${handleUrl.origin}/api/agent`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        action: "steer",
        agentId: "../escape",
        prompt: "unsafe",
      }),
    });
    expect(unsafe.status).toBe(400);
    const unsafeRun = await fetch(`${handleUrl.origin}/api/agent`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        action: "resume",
        runId: "../escape",
        agentId: "agent_review-1",
      }),
    });
    expect(unsafeRun.status).toBe(400);
  });

  it("validates and forwards project open requests", async () => {
    const onProjectHandoff = vi.fn();
    const openProject = vi.fn(async (action: { action: string }) =>
      action.action === "pick"
        ? { ok: true, path: "C:/work/picked-app" }
        : action.action === "remove"
        ? { ok: true }
        : {
          ok: true,
          url: "http://127.0.0.1:6123/#token=abcdefghijklmnopqrstuvwxyz123456",
        }
    );
    const handle = await startCoBunWebUi({
      cwd: workspaceRoot,
      port: 0,
      config: ConfigSchema.parse({}),
      openProject,
      onProjectHandoff,
    });
    const handleUrl = new URL(handle.url);
    const token = new URLSearchParams(handleUrl.hash.slice(1)).get("token");
    const headers = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    };

    const valid = await fetch(`${handleUrl.origin}/api/project`, {
      method: "POST",
      headers,
      body: JSON.stringify({ action: "create", path: "C:/work/new-app" }),
    });
    expect(valid.status).toBe(202);
    await expect(valid.json()).resolves.toEqual({
      ok: true,
      url: "http://127.0.0.1:6123/#token=abcdefghijklmnopqrstuvwxyz123456",
    });
    expect(openProject).toHaveBeenCalledWith({
      action: "create",
      path: "C:/work/new-app",
    });

    const picked = await fetch(`${handleUrl.origin}/api/project`, {
      method: "POST",
      headers,
      body: JSON.stringify({ action: "pick" }),
    });
    expect(picked.status).toBe(200);
    await expect(picked.json()).resolves.toEqual({
      ok: true,
      path: "C:/work/picked-app",
    });
    expect(openProject).toHaveBeenCalledWith({ action: "pick" });

    const invalid = await fetch(`${handleUrl.origin}/api/project`, {
      method: "POST",
      headers,
      body: JSON.stringify({ action: "remove", projectId: "bad id" }),
    });
    expect(invalid.status).toBe(400);
    expect(openProject).toHaveBeenCalledTimes(2);

    const unsafePath = await fetch(`${handleUrl.origin}/api/project`, {
      method: "POST",
      headers,
      body: JSON.stringify({ action: "open", path: "C:/work/bad\npath" }),
    });
    expect(unsafePath.status).toBe(400);
    expect(openProject).toHaveBeenCalledTimes(2);

    const removed = await fetch(`${handleUrl.origin}/api/project`, {
      method: "POST",
      headers,
      body: JSON.stringify({ action: "remove", projectId: "project-123" }),
    });
    expect(removed.status).toBe(200);
    expect(onProjectHandoff).toHaveBeenCalledTimes(1);
    expect(openProject).toHaveBeenLastCalledWith({
      action: "remove",
      projectId: "project-123",
    });
  });

  it("serializes project actions at the server boundary", async () => {
    const firstResult = createDeferred<{ ok: boolean; path?: string }>();
    const openProject = vi.fn(async () => firstResult.promise);
    const handle = await startCoBunWebUi({
      cwd: workspaceRoot,
      port: 0,
      config: ConfigSchema.parse({}),
      openProject,
    });
    const handleUrl = new URL(handle.url);
    const token = new URLSearchParams(handleUrl.hash.slice(1)).get("token");
    const request = () =>
      fetch(`${handleUrl.origin}/api/project`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ action: "pick" }),
      });

    const first = request();
    await vi.waitFor(() => expect(openProject).toHaveBeenCalledOnce());
    const concurrent = await request();
    expect(concurrent.status).toBe(409);
    await expect(concurrent.json()).resolves.toEqual({
      ok: false,
      message: "Another project action is already in progress.",
    });
    expect(openProject).toHaveBeenCalledOnce();

    firstResult.resolve({ ok: true, path: "C:/work/selected" });
    expect((await first).status).toBe(200);
  });

  it("switches between chat and task modes in-place without restarting the server", async () => {
    const taskLoop = {
      getSessionId: () => "task-1",
      getHistory: () => [],
      getSessions: () => [{
        id: "task-1",
        title: "Task work",
        updatedAt: new Date().toISOString(),
      }],
    };
    const chatLoop = {
      getSessionId: () => "chat-1",
      getHistory: () => [],
      getSessions: () => [{
        id: "chat-1",
        title: "General chat",
        updatedAt: new Date().toISOString(),
      }],
    };
    const switchWorkspaceMode = vi.fn(async (mode: "chat" | "task") => {
      updateCoBunWebUiOptions({
        cwd: mode === "chat" ? "D:/chats" : workspaceRoot,
        workspaceMode: mode,
        config: ConfigSchema.parse({}),
        loop: mode === "chat" ? chatLoop : taskLoop,
        switchWorkspaceMode,
      });
      return { ok: true };
    });

    const handle = await startCoBunWebUi({
      cwd: workspaceRoot,
      workspaceMode: "task",
      port: 0,
      config: ConfigSchema.parse({}),
      loop: taskLoop,
      switchWorkspaceMode,
    });
    const handleUrl = new URL(handle.url);
    const token = new URLSearchParams(handleUrl.hash.slice(1)).get("token");
    const headers = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    };

    const initialStatus = await fetch(`${handleUrl.origin}/api/status`, {
      headers: { Authorization: `Bearer ${token}` },
    }).then((r) => r.json());
    expect(initialStatus.canSwitchWorkspaceMode).toBe(true);
    expect(initialStatus.workspace).toBe(workspaceRoot);

    const toChat = await fetch(`${handleUrl.origin}/api/project`, {
      method: "POST",
      headers,
      body: JSON.stringify({ action: "mode", mode: "chat" }),
    });
    expect(toChat.status).toBe(200);
    await expect(toChat.json()).resolves.toEqual({ ok: true, inPlace: true });

    const chatStatus = await fetch(`${handleUrl.origin}/api/status`, {
      headers: { Authorization: `Bearer ${token}` },
    }).then((r) => r.json());
    expect(chatStatus.workspace).toBe("D:/chats");
    expect(chatStatus.session.activeId).toBe("chat-1");

    const toTask = await fetch(`${handleUrl.origin}/api/project`, {
      method: "POST",
      headers,
      body: JSON.stringify({ action: "mode", mode: "task" }),
    });
    expect(toTask.status).toBe(200);
    const taskStatus = await fetch(`${handleUrl.origin}/api/status`, {
      headers: { Authorization: `Bearer ${token}` },
    }).then((r) => r.json());
    expect(taskStatus.workspace).toBe(workspaceRoot);
    expect(taskStatus.session.activeId).toBe("task-1");
  });

  it("forwards cancellation for a turn owned by another local surface", async () => {
    const cancelPrompt = vi.fn(() => ({ ok: true }));
    const submitPrompt = vi.fn(async () => ({ ok: true }));
    const switchWorkspaceMode = vi.fn(async () => ({ ok: true }));
    const handle = await startCoBunWebUi({
      cwd: workspaceRoot,
      port: 0,
      config: ConfigSchema.parse({}),
      cancelPrompt,
      submitPrompt,
      switchWorkspaceMode,
    });
    const handleUrl = new URL(handle.url);
    const token = new URLSearchParams(handleUrl.hash.slice(1)).get("token");
    eventBus.emitEvent("ui_turn_started", {
      source: "terminal",
      turnId: "terminal-turn",
      prompt: "Test",
    });
    const headers = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
    const post = (path: string, body: object) =>
      fetch(handleUrl.origin + path, { method: "POST", headers, body: JSON.stringify(body) });
    expect((await post("/api/chat", { prompt: "simultaneous" })).status).toBe(409);
    expect((await post("/api/project", { action: "mode", mode: "chat" })).status).toBe(409);
    expect(submitPrompt).not.toHaveBeenCalled();
    expect(switchWorkspaceMode).not.toHaveBeenCalled();
    const stale = await fetch(handleUrl.origin + "/api/cancel", {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ turnId: "prior-terminal-turn" }),
    });
    expect(stale.status).toBe(409);
    expect(cancelPrompt).not.toHaveBeenCalled();
    const response = await fetch(`${handleUrl.origin}/api/cancel`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ turnId: "terminal-turn" }),
    });

    expect(response.status).toBe(200);
    expect(cancelPrompt).toHaveBeenCalledOnce();
    eventBus.emitEvent("ui_turn_completed", {
      source: "terminal",
      turnId: "terminal-turn",
      status: "aborted",
    });
    expect((await post("/api/chat", { prompt: "next" })).status).toBe(202);
    expect(submitPrompt).toHaveBeenCalledOnce();
  });

  it("redacts failed turn messages before broadcasting them", async () => {
    const handle = await startCoBunWebUi({
      cwd: workspaceRoot,
      port: 0,
      config: ConfigSchema.parse({}),
      loop: { getSessionId: () => "sess-redaction" },
      submitPrompt: async () => ({
        ok: false,
        message: "Bearer submit-prompt-secret-token",
      }),
    });
    const handleUrl = new URL(handle.url);
    const token = new URLSearchParams(handleUrl.hash.slice(1)).get("token");
    const baseUrl = `${handleUrl.origin}/`;
    const headers = { Authorization: `Bearer ${token}` };
    const events = await fetch(`${baseUrl}api/events`, { headers });
    const turnDone = readSseEvent(events, "turn_done");

    const chat = await fetch(`${baseUrl}api/chat`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "trigger a safe failure" }),
    });

    expect(chat.status).toBe(202);
    await expect(turnDone).resolves.toMatchObject({
      kind: "turn_done",
      status: "failed",
      message: "Bearer ***REDACTED***",
    });
  });

  it("starts only validated Mission Control task recipes and serializes them", async () => {
    const taskResult = createDeferred<{ ok: boolean }>();
    const startTask = vi.fn(async () => taskResult.promise);
    const handle = await startCoBunWebUi({
      cwd: workspaceRoot,
      port: 0,
      config: ConfigSchema.parse({}),
      loop: { getSessionId: () => "session-task" },
      startTask,
    });
    const url = new URL(handle.url);
    const token = new URLSearchParams(url.hash.slice(1)).get("token");
    const headers = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    };
    const events = await fetch(`${url.origin}/api/events`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const turnDone = readSseEvent(events, "turn_done");

    const invalid = await fetch(`${url.origin}/api/task`, {
      method: "POST",
      headers,
      body: JSON.stringify({ action: "arbitrary-agent-mode" }),
    });
    expect(invalid.status).toBe(400);

    const started = await fetch(`${url.origin}/api/task`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        action: "parallel-improve",
        turnId: "mission_control_turn",
      }),
    });
    expect(started.status).toBe(202);
    await vi.waitFor(() =>
      expect(startTask).toHaveBeenCalledWith({
        action: "parallel-improve",
      }, "mission_control_turn")
    );

    const conflicting = await fetch(`${url.origin}/api/task`, {
      method: "POST",
      headers,
      body: JSON.stringify({ action: "plan" }),
    });
    expect(conflicting.status).toBe(409);

    taskResult.resolve({ ok: true });
    await expect(turnDone).resolves.toMatchObject({
      kind: "turn_done",
      turnId: "mission_control_turn",
      sessionId: "session-task",
      status: "completed",
    });
  });

  it("keeps the event stream available when a browser cannot retain its cookie", async () => {
    const handle = await startCoBunWebUi({
      cwd: workspaceRoot,
      port: 0,
      config: ConfigSchema.parse({}),
    });
    const url = new URL(handle.url);
    const token = new URLSearchParams(url.hash.slice(1)).get("token");
    const events = await fetch(
      `${url.origin}/api/events?access_token=${encodeURIComponent(token || "")}`,
    );

    expect(events.status).toBe(200);
    await expect(readSseEvent(events, "system")).resolves.toMatchObject({
      kind: "system",
      message: "connected",
    });
    await expect(
      fetch(`${url.origin}/api/events?access_token=wrong-token`),
    ).resolves.toMatchObject({ status: 401 });
  });

  it("can restart after a handle is closed directly", async () => {
    const options = {
      cwd: workspaceRoot,
      port: 0,
      config: ConfigSchema.parse({}),
    };
    const first = await startCoBunWebUi(options);
    expect(first.closed).toBeDefined();
    await first.close();
    await first.closed;

    const second = await startCoBunWebUi(options);

    expect(second).not.toBe(first);
    await expect(
      fetch(second.url).then((response) => response.status),
    ).resolves.toBe(200);
  });

  it("serializes concurrent starts and applies the latest options to the shared listener", async () => {
    const starting = startCoBunWebUi({
      cwd: "D:/repo-before",
      port: 0,
      config: ConfigSchema.parse({}),
    });
    const updating = startCoBunWebUi({
      cwd: "D:/repo-after",
      port: 0,
      config: ConfigSchema.parse({}),
    });
    const [first, second] = await Promise.all([starting, updating]);
    const handleUrl = new URL(second.url);
    const token = new URLSearchParams(handleUrl.hash.slice(1)).get("token");
    const status = await fetch(`${handleUrl.origin}/api/status`, {
      headers: { Authorization: `Bearer ${token}` },
    }).then((response) => response.json());

    expect(second).toBe(first);
    expect(status.workspace).toBe("D:/repo-after");
  });

  it("honors stop requested while the local listener is starting", async () => {
    const started = startCoBunWebUi({
      cwd: workspaceRoot,
      port: 0,
      config: ConfigSchema.parse({}),
    });
    const [handle] = await Promise.all([started, stopCoBunWebUi()]);
    try {
      await expect(fetch(new URL(handle.url).origin)).rejects.toThrow();
    } finally {
      await handle.close();
    }
  });

  it("releases the actual listening port when a runtime stops during binding", async () => {
    const options = { cwd: workspaceRoot, port: 0, config: ConfigSchema.parse({}) };
    const runtime = new CoBunWebUiRuntime(options);
    const [handle] = await Promise.all([runtime.start(), runtime.stop()]);
    await expect(fetch(new URL(handle.url).origin)).rejects.toThrow();
    const replacement = new CoBunWebUiRuntime({ ...options, port: handle.port });
    try {
      expect((await replacement.start()).port).toBe(handle.port);
    } finally {
      await replacement.stop();
    }
  });

  it("drops an unfinished cancellation at shutdown and drains a fully received action", async () => {
    const entered = createDeferred<void>();
    const finish = createDeferred<void>();
    const cancelPrompt = vi.fn(() => ({ ok: true }));
    const runtime = new CoBunWebUiRuntime({
      cwd: workspaceRoot,
      port: 0,
      config: ConfigSchema.parse({}),
      cancelPrompt,
      async updateReview() {
        entered.resolve();
        await finish.promise;
        return { ok: true };
      },
    });
    const url = new URL((await runtime.start()).url);
    const headers = {
      Authorization: "Bearer " + new URLSearchParams(url.hash.slice(1)).get("token"),
      "Content-Type": "application/json",
    };
    const slow = request(url.origin + "/api/cancel", {
      method: "POST",
      headers: { ...headers, Expect: "100-continue" },
    });
    const disconnected = new Promise<void>(resolve => slow.once("close", resolve));
    slow.on("error", () => {});
    const review = fetch(url.origin + "/api/review", {
      method: "POST",
      headers,
      body: JSON.stringify({ action: "rollback-file", path: "sample.ts" }),
    });
    try {
      const ready = once(slow, "continue");
      slow.flushHeaders();
      await ready;
      slow.write("{");
      await entered.promise;
      const stopping = runtime.stop();
      // The incomplete body disconnects even while the accepted action is still running.
      await vi.waitFor(() => expect(slow.destroyed).toBe(true));
      await disconnected;
      finish.resolve();
      expect(await (await review).json()).toMatchObject({ ok: true });
      await stopping;
      expect(cancelPrompt).not.toHaveBeenCalled();
    } finally {
      slow.destroy();
      finish.resolve();
      await Promise.allSettled([review, runtime.stop()]);
    }
  });

  it("isolates late turn completion events from a replacement runtime", async () => {
    const turnId = "shared_turn_123";
    const firstResult = createDeferred<{ ok: boolean }>();
    const secondResult = createDeferred<{ ok: boolean }>();
    let firstPromptReturned = false;
    let secondPromptReturned = false;

    const firstHandle = await startCoBunWebUi({
      cwd: workspaceRoot,
      port: 0,
      config: ConfigSchema.parse({}),
      loop: { getSessionId: () => "session-a" },
      submitPrompt: async () => {
        const result = await firstResult.promise;
        firstPromptReturned = true;
        return result;
      },
    });
    const firstUrl = new URL(firstHandle.url);
    const firstToken = new URLSearchParams(firstUrl.hash.slice(1)).get("token");
    const firstChat = await fetch(`${firstUrl.origin}/api/chat`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${firstToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ prompt: "runtime A", turnId }),
    });
    expect(firstChat.status).toBe(202);

    await stopCoBunWebUi();

    const secondHandle = await startCoBunWebUi({
      cwd: workspaceRoot,
      port: 0,
      config: ConfigSchema.parse({}),
      loop: { getSessionId: () => "session-b" },
      submitPrompt: async () => {
        const result = await secondResult.promise;
        secondPromptReturned = true;
        return result;
      },
    });
    const secondUrl = new URL(secondHandle.url);
    const secondToken = new URLSearchParams(secondUrl.hash.slice(1)).get(
      "token",
    );
    const secondHeaders = { Authorization: `Bearer ${secondToken}` };
    const eventResponse = await fetch(`${secondUrl.origin}/api/events`, {
      headers: secondHeaders,
    });
    const eventCollector = collectSseEvents(eventResponse);

    try {
      const secondChat = await fetch(`${secondUrl.origin}/api/chat`, {
        method: "POST",
        headers: {
          ...secondHeaders,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ prompt: "runtime B", turnId }),
      });
      expect(secondChat.status).toBe(202);
      await vi.waitFor(() => {
        expect(
          eventCollector.events.some(
            (event) => event.kind === "turn_started" && event.turnId === turnId,
          ),
        ).toBe(true);
      });

      firstResult.resolve({ ok: true });
      await vi.waitFor(() => expect(firstPromptReturned).toBe(true));
      await new Promise<void>((resolve) => setImmediate(resolve));

      const status = await fetch(`${secondUrl.origin}/api/status`, {
        headers: secondHeaders,
      }).then((response) => response.json());
      expect(status.turn).toMatchObject({ active: true, id: turnId });
      expect(
        eventCollector.events.filter((event) => event.kind === "turn_done"),
      ).toHaveLength(0);

      secondResult.resolve({ ok: true });
      await vi.waitFor(() => expect(secondPromptReturned).toBe(true));
      await vi.waitFor(() => {
        expect(
          eventCollector.events.filter((event) => event.kind === "turn_done"),
        ).toEqual([
          expect.objectContaining({
            turnId,
            sessionId: "session-b",
            status: "completed",
          }),
        ]);
      });
    } finally {
      await eventCollector.close();
    }
  });

  it("supports bounded image attachments, review actions, and trace export", async () => {
    const submitted: Array<{
      prompt: string;
      attachments?: Array<{ name: string; data: string }>;
    }> = [];
    const reviewActions: unknown[] = [];
    const handle = await startCoBunWebUi({
      cwd: workspaceRoot,
      port: 0,
      config: ConfigSchema.parse({}),
      loop: {
        getSessionId: () => "session-review",
        getSessionReview: () => ({
          fileChanges: [
            {
              id: "change-1",
              path: "src/index.ts",
              diff: "+ changed",
              createdAt: "2026-07-22T00:00:00.000Z",
            },
          ],
          checkpoints: [],
          verification: [],
        }),
      },
      submitPrompt: async (prompt, attachments) => {
        submitted.push({ prompt, attachments });
        return { ok: true };
      },
      updateReview: async (action) => {
        reviewActions.push(action);
        return { ok: true };
      },
      exportTrace: (includeHistory) => ({
        schemaVersion: 1,
        includeHistory,
      }),
    });
    const url = new URL(handle.url);
    const token = new URLSearchParams(url.hash.slice(1)).get("token");
    const authorization = { Authorization: `Bearer ${token}` };

    const status = await fetch(`${url.origin}/api/status`, {
      headers: authorization,
    }).then((response) => response.json());
    expect(status.review.fileChanges[0]).toMatchObject({
      id: "change-1",
      path: "src/index.ts",
    });

    const upload = await fetch(`${url.origin}/api/attachment?name=error.png`, {
      method: "POST",
      headers: { ...authorization, "Content-Type": "image/png" },
      body: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    });
    expect(upload.status).toBe(201);
    const attachment = (await upload.json()).attachment as { id: string };
    const duplicateChat = await fetch(`${url.origin}/api/chat`, {
      method: "POST",
      headers: { ...authorization, "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt: "Explain this image once",
        attachmentIds: [attachment.id, attachment.id],
      }),
    });
    expect(duplicateChat.status).toBe(400);
    const chat = await fetch(`${url.origin}/api/chat`, {
      method: "POST",
      headers: { ...authorization, "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt: "Explain this image",
        attachmentIds: [attachment.id],
      }),
    });
    expect(chat.status).toBe(202);
    await vi.waitFor(() => expect(submitted).toHaveLength(1));
    expect(submitted[0]).toMatchObject({
      prompt: "Explain this image",
      attachments: [
        {
          name: "error.png",
          data: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString(
            "base64",
          ),
        },
      ],
    });

    const review = await fetch(`${url.origin}/api/review`, {
      method: "POST",
      headers: { ...authorization, "Content-Type": "application/json" },
      body: JSON.stringify({ action: "rollback-file", path: "src/index.ts" }),
    });
    expect(review.status).toBe(200);
    expect(reviewActions).toEqual([
      { action: "rollback-file", path: "src/index.ts" },
    ]);

    const trace = await fetch(`${url.origin}/api/trace?history=0`, {
      headers: authorization,
    }).then((response) => response.json());
    expect(trace).toEqual({ schemaVersion: 1, includeHistory: false });
  });
});
