import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentLoop, ScriptedModelProvider } from "../packages/core/dist/index.js";
import { DEFAULT_CONFIG, applyPermissionModePreset } from "../packages/config/dist/index.js";
import {
  createBrowserToolRegistry,
  handleBrowserBridgeReply,
  registerEmbeddedBrowserBridge,
  unregisterEmbeddedBrowserBridge,
} from "../packages/cli/src/runtime/browser/CoBunBrowserTools.js";

test("agent preserves concurrent dashboard edits and checks the new API in WebKit", async ({ page }) => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-dashboard-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const write = (path: string, text: string) => writeFileSync(join(cwd, path), text);
  const html = (
    title: string,
    field: string,
  ) => `<!doctype html><title>Orders</title><main><h1>${title}</h1><p></p></main>
    <script>fetch("/stats").then(r=>r.json()).then(stats=>{
      document.querySelector("p").textContent="Open orders: "+stats.${field};
    })</script>`;
  const api = (fields: string) => `export const stats=rows=>({total:rows.length${fields}});`;
  const path = "index.html";
  const baseline = html("Orders", "total");
  const branded = html("East warehouse", "total");
  const merged = html("East warehouse", "open");
  let workspace = "";
  const server = createServer((req, res) => {
    if (req.url === "/reply") return void handleBrowserBridgeReply(req, res, workspace);
    if (req.url === "/stats") {
      res.setHeader("content-type", "application/json");
      return res.end(
        execFileSync(process.execPath, [
          "--input-type=module",
          "-e",
          'import {stats} from "./api.mjs"; console.log(JSON.stringify(stats(["open","done","open"])))',
        ], { cwd }),
      );
    }
    res.setHeader("content-type", "text/html");
    res.end(readFileSync(join(cwd, path)));
  });
  let loop: AgentLoop | undefined;
  try {
    write(path, baseline);
    write("api.mjs", api(""));
    write(".gitignore", ".cobun/\n");
    write(
      "verify.mjs",
      `import assert from "node:assert/strict";
      import {stats} from "./api.mjs";
      assert.equal(stats(["done","open"]).total,2);
      assert.equal(stats(["done","open"]).open,1);
      assert.equal(stats([]).open,0);`,
    );
    git("init", "-q");
    git("add", ".");
    git(
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "user.name=Test",
      "commit",
      "-qm",
      "initial",
    );
    const head = git("rev-parse", "HEAD");
    write("notes.txt", "staged by user");
    git("add", "notes.txt");
    mkdirSync(join(cwd, ".cobun"));
    write(".cobun/verification.json", JSON.stringify({ suites: { api: "node verify.mjs" } }));
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Missing server port");
    workspace = "http://127.0.0.1:" + address.port;
    await page.addInitScript({ path: "native/cobun-browser/Targets.js" });
    const refresh = async () => {
      await page.goto(workspace);
      await page.locator("p:not(:empty)").waitFor();
    };
    await refresh();
    const tool = (
      id: string,
      name: string,
      args: Record<string, string>,
      messageIncludes: string[] = [],
    ) => ({
      id,
      expect: { messageIncludes },
      actions: [{ type: "tool_call", id, name, arguments: args }, { type: "done" }],
    });
    class DashboardProvider extends ScriptedModelProvider {
      override async *chat(input: Parameters<ScriptedModelProvider["chat"]>[0]) {
        for await (const event of super.chat(input)) {
          if (event.type === "tool_call") {
            if (event.toolCall.id === "stale") write(path, branded);
            if (event.toolCall.id === "inspect") await refresh();
          }
          yield event;
        }
      }
    }
    const provider = new DashboardProvider({
      schemaVersion: 1,
      id: "dashboard",
      steps: [
        tool("before", "browser_read", {}),
        tool("view", "read_file", { path }, ["Open orders: 3"]),
        tool("source", "read_file", { path: "api.mjs" }),
        tool("api", "edit_file", {
          path: "api.mjs",
          oldText: "total:rows.length",
          newText: 'total:rows.length,open:rows.filter(x=>x==="open").length',
        }, ["rows.length"]),
        tool("stale", "write_file", { path, content: html("Orders", "open") }),
        tool("retry", "read_file", { path }, ["read_file again"]),
        tool("merge", "write_file", { path, content: merged }, ["East warehouse"]),
        tool("inspect", "browser_read", {}),
        {
          id: "done",
          expect: { messageIncludes: ["Open orders: 2", "East warehouse"] },
          actions: [{ type: "text_delta", text: "Done" }, { type: "done" }],
        },
      ],
    });
    const config = structuredClone(DEFAULT_CONFIG);
    applyPermissionModePreset(config, "auto");
    config.tools.mcp.enabled = false;
    config.mcpServers = {};
    config.hooks = {};
    config.autoCommit = true;
    config.security.trustProjectExecutables = true;
    config.context.autoCompact = false;
    config.agent.maxIterations = 12;
    loop = AgentLoop.initialize(
      cwd,
      config,
      provider,
      "Fix open order counts while preserving API compatibility and local changes.",
      {
        askApproval: async () => false,
        reviewFileChange: async () => true,
        askToolApproval: async () => true,
        showText() {},
        showDiff() {},
      },
      {
        modelOverride: "offline-replay",
        disableMcp: true,
        disableStatusBar: true,
        nonInteractive: true,
        allowedTools: ["browser_read", "read_file", "write_file", "edit_file"],
        toolRegistry: createBrowserToolRegistry(),
      },
    );
    registerEmbeddedBrowserBridge(workspace, { cwd, config, loop }, ({ action, requestId }) => {
      if (action !== "agentRead") return false;
      void page.evaluate(() => (window as unknown as { cobunRead(): unknown }).cobunRead())
        .then(data =>
          page.request.post(workspace + "/reply", { data: { requestId, ok: true, data } })
        );
      return true;
    });
    const result = await loop.run();
    expect(result).toMatchObject({
      status: "completed",
      receipt: {
        verification: "passed",
        autoCommit: { status: "unconfirmed", message: expect.stringContaining("overlap") },
      },
    });
    provider.assertExhausted();
    expect(git("rev-parse", "HEAD")).toBe(head);
    expect(git("diff", "--cached", "--name-only")).toBe("notes.txt");
    expect(git("show", ":notes.txt")).toBe("staged by user");
    expect(readFileSync(join(cwd, path), "utf8")).toBe(merged);
    await expect(page.getByRole("heading")).toHaveText("East warehouse");
    await expect(page.locator("p")).toHaveText("Open orders: 2");
  } finally {
    unregisterEmbeddedBrowserBridge(workspace);
    await loop?.dispose();
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5 });
  }
});
