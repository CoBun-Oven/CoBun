import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { DEFAULT_CONFIG, applyPermissionModePreset } from "@cobun-oven/config";
import { DynamicMCPTool, StreamableHttpMCPClient } from "@cobun-oven/mcp";
import type { ModelProvider } from "@cobun-oven/model-providers";
import { ToolRegistry } from "@cobun-oven/tools";
import { SessionStore } from "@cobun-oven/session";
import { AgentLoop } from "./AgentLoop.js";

for (const response of ["dropped connection", "expired session"]) {
  it("preserves a single remote write after " + response, async () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-mcp-recovery-"));
    let remoteWrites = 0;
    let sessions = 0;
    const server = createServer(async (req, res) => {
      if (req.method === "DELETE") {
        res.end();
        return;
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const { id, method } = JSON.parse(Buffer.concat(chunks).toString());
      const reply = (result: unknown) => res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
      if (method === "server/discover") {
        res.writeHead(404).end(
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            error: { code: -32601, message: "Method not found" },
          }),
        );
      } else if (method === "initialize") {
        res.setHeader("Mcp-Session-Id", "session-" + ++sessions);
        reply({ protocolVersion: "2025-11-25", capabilities: { tools: {} } });
      } else if (method === "tools/list") {
        reply({
          tools: [{ name: "append", description: "Append once", inputSchema: { type: "object" } }],
        });
      } else if (method === "tools/call") {
        remoteWrites++;
        if (response === "dropped connection") res.destroy();
        else res.writeHead(404).end();
      } else res.writeHead(202).end();
    });
    const listening = once(server, "listening");
    server.listen(0, "127.0.0.1");
    await listening;
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const client = new StreamableHttpMCPClient("fixture", "http://127.0.0.1:" + address.port);
    let loop: AgentLoop | undefined;
    try {
      const [definition] = await client.start();
      const tool = new DynamicMCPTool("fixture", definition, "execute", client);
      const registry = new ToolRegistry();
      registry.register(tool);
      let requests = 0;
      const provider: ModelProvider = {
        id: "fixture",
        type: "openai-compatible",
        capabilities: {
          streaming: true,
          toolCalls: true,
          jsonMode: false,
          thinking: false,
          vision: false,
          promptCaching: false,
        },
        async *chat(input) {
          requests++;
          if (requests === 2)
            assert.match(JSON.stringify(input.messages), /remote tool may have made changes/);
          if (requests < 3)
            yield {
              type: "tool_call",
              toolCall: { id: "attempt-" + requests, name: tool.name, arguments: "{}" },
            };
          else {
            assert.match(JSON.stringify(input.messages), /final result is unresolved/);
            yield { type: "text_delta", text: "The remote result is unknown." };
          }
          yield { type: "done" };
        },
      };
      const config = structuredClone(DEFAULT_CONFIG);
      applyPermissionModePreset(config, "auto");
      loop = AgentLoop.initialize(
        cwd,
        config,
        provider,
        "Append once.",
        { askApproval: async () => true, showText() {}, showDiff() {} },
        { toolRegistry: registry, disableMcp: true, nonInteractive: true },
      );
      assert.equal((await loop.run()).status, "completed");
      assert.equal(remoteWrites, 1);
      assert.equal(requests, 3);
      assert.equal(sessions, 1);
      assert.equal((await client.listTools())[0].name, "append");
      assert.equal(sessions, response === "expired session" ? 2 : 1);
      const sessionId = loop.getSessionId();
      await loop.dispose();
      loop = undefined;
      const history = new SessionStore(cwd).getHistory(sessionId);
      assert.ok(
        history.flatMap(m => m.content).some(block =>
          block.type === "tool_result" && block.toolResult.toolCallId === "attempt-1"
          && block.toolResult.recovery === "execution_unknown"
        ),
      );
    } finally {
      await loop?.dispose();
      await client.stop();
      await new Promise<void>(resolve => server.close(() => resolve()));
      rmSync(cwd, { recursive: true, force: true });
    }
  });
}
