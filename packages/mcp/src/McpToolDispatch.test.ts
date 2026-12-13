import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import type { ToolContext } from "@cobun-oven/tools";
import { DynamicMCPTool, MCPClient } from "./MCPClient.js";
import { parseHttpProtocolError } from "./McpProtocol.js";
import { mcpToolFailure, runMcpToolRequest } from "./McpToolDispatch.js";

it("distinguishes pre-dispatch failure, valid refusal, invalid results and lost replies over real stdio", async () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-mcp-dispatch-"));
  const counter = join(root, "writes");
  const file = join(root, "fixture.cjs");
  writeFileSync(counter, "");
  writeFileSync(
    file,
    `
    const rl = require("node:readline").createInterface({input:process.stdin});
    rl.on("line", line => {
      const {id,method,params} = JSON.parse(line);
      const reply = fields => process.stdout.write(JSON.stringify({jsonrpc:"2.0",id,...fields})+"\\n");
      if (method === "server/discover") return reply({error:{code:-32601,message:"Unsupported"}});
      if (method === "initialize") return reply({result:{protocolVersion:"2025-11-25",capabilities:{tools:{},tasks:{}}}});
      if (method === "tools/list") return reply({result:{tools:[{name:"work",description:"Update",inputSchema:{},execution:{taskSupport:"optional"}}]}});
      if (method !== "tools/call") return;
      const mode=params.arguments.mode;
      if (mode === "reject") return reply({error:{code:-32602,message:"Argument rejected"}});
      require("node:fs").appendFileSync(process.argv[2],"x");
      if (mode === "lost") process.exit(0);
      if (mode === "internal") return reply({error:{code:-32603,message:"Internal error"}});
      if (mode === "tool error") return reply({result:{isError:true,content:[{type:"text",text:"Failed"}]}});
      return reply({result:mode==="malformed" ? {} : {content:[]}});
    });
  `,
  );
  const client = new MCPClient("fixture", process.execPath, [file, counter], {}, [], "1.0.0");
  try {
    const [def] = await client.start();
    const tool = new DynamicMCPTool("fixture", def, "write", client);
    const read = new DynamicMCPTool("fixture", def, "read", client);
    const ctx = { cwd: root } as ToolContext;
    await assert.rejects(client.callToolTask("work", {}, { ttl: -1 }), { outcome: "not_sent" });
    const before = await tool.execute(
      { mode: "lost" },
      { ...ctx, abortSignal: AbortSignal.abort() },
    );
    assert.equal(before.failure?.code, "mcp_not_sent");
    const refused = await tool.execute({ mode: "reject" }, ctx);
    assert.equal(refused.failure?.code, "mcp_rejected");
    assert.equal(readFileSync(counter, "utf8"), "");
    const returned = await tool.execute({ mode: "tool error" }, ctx);
    assert.equal(returned.ok, false);
    assert.equal(returned.error, "Failed");
    for (const mode of ["internal", "malformed"]) {
      assert.equal((await tool.execute({ mode }, ctx)).failure?.code, "outcome_unknown");
    }
    const readError = await read.execute({ mode: "malformed" }, ctx);
    assert.equal(readError.ok, false);
    assert.equal(readError.failure, undefined);
    assert.equal((await tool.execute({ mode: "ok" }, ctx)).ok, true);
    await assert.rejects(client.callToolTask("work", { mode: "malformed" }), {
      outcome: "unknown",
    });
    assert.equal((await tool.execute({ mode: "lost" }, ctx)).failure?.code, "outcome_unknown");
    assert.equal(readFileSync(counter, "utf8"), "xxxxxxx");
  } finally {
    await client.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

it("only accepts a correlated JSON-RPC error as a refusal", () => {
  const envelope = { jsonrpc: "2.0", id: 2, error: { code: -32020, message: "stale schema" } };
  assert.equal(parseHttpProtocolError(JSON.stringify(envelope), 1), undefined);
  assert.equal(parseHttpProtocolError(JSON.stringify({ ...envelope, result: {} }), 2), undefined);
  assert.equal(parseHttpProtocolError(JSON.stringify(envelope), 2)?.code, -32020);
});

it("preserves cancellation type and redacts sensitive diagnostics on an uncertain write", async () => {
  await assert.rejects(
    runMcpToolRequest(async dispatch => {
      dispatch.phase = "sent";
      throw Object.assign(new Error("Authorization: Bearer top-secret-value-123456789"), {
        name: "AbortError",
      });
    }),
    error => {
      assert.ok(error instanceof Error);
      assert.equal(error.name, "AbortError");
      const failure = mcpToolFailure(error, "execute", false);
      assert.equal(failure.failure?.code, "outcome_unknown");
      assert.doesNotMatch(JSON.stringify(failure), /top-secret/);
      return true;
    },
  );
});
