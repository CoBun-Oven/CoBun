import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { DEFAULT_CONFIG } from "@cobun-oven/config";
import type { ModelProvider } from "@cobun-oven/model-providers";
import { EditFileTool, ToolRegistry } from "@cobun-oven/tools";
import { AgentLoop } from "../agent/AgentLoop.js";
import { eventBus } from "../events/EventBus.js";

const [cwd, boundary] = z.tuple([
  z.string().min(1),
  z.enum([
    "batch ready",
    "awaiting approval",
    "checkpoint ready",
    "awaiting hook approval",
    "after permission hook",
    "parallel read",
    "partial parallel results",
    "inside tool",
    "inside file edit",
    "after return",
    "published result",
  ]),
]).parse(process.argv.slice(2));
const config = structuredClone(DEFAULT_CONFIG);
config.tools.mcp.enabled = false;
config.mcpServers = {};
config.hooks = (boundary === "after permission hook" || boundary === "awaiting hook approval")
  ? {
    lifecycle: {
      permissionRequest: [{
        command: `"${process.execPath}" -e "require('node:fs').appendFileSync('hook-effect','h')"`,
        timeoutMs: 10000,
        onFailure: "block",
      }],
    },
  }
  : {};
let ran = false;
let instructionId: string | undefined;
eventBus.on("agent_start", event => {
  instructionId = event.instructionId;
});

function stopAt(point: typeof boundary) {
  if (boundary !== point) return;
  process.send!({ id: loop.getSessionId(), instructionId });
  // Freeze this exact synchronous boundary until the test terminates this process.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15000);
  throw Error("Timed out waiting for process termination");
}

const registry = new ToolRegistry();
if (boundary === "inside file edit") {
  const edit = new EditFileTool();
  const execute = edit.execute.bind(edit);
  edit.execute = async (input, ctx) => {
    const result = await execute(input, ctx);
    if (!result.ok) throw Error(result.error);
    stopAt("inside file edit");
    return result;
  };
  registry.register(edit);
}
const writeInput = z.object({
  ending: z.literal("none").default("none"),
  path: z.enum(["effect", "later"]),
  content: z.enum(["x", "y"]),
});
registry.register({
  name: "write_file",
  risk: "write",
  description: "Append one fixture byte",
  inputSchema: writeInput,
  execute: async input => {
    const { path, content } = writeInput.parse(input);
    appendFileSync(join(cwd, path), content);
    ran = true;
    stopAt("inside tool");
    return { ok: true, data: "fixture-exact-result" };
  },
});
registry.register({
  name: "read_file",
  risk: "read",
  description: "Read a test record",
  inputSchema: z.object({ path: z.string() }),
  execution: {
    version: 2,
    readOnly: true,
    idempotent: true,
    concurrency: "parallel",
    cancellation: "cooperative",
  },
  execute: async input => {
    stopAt("parallel read");
    if (boundary === "partial parallel results") {
      const { path } = z.object({ path: z.string() }).parse(input);
      if (path === "read-2") return { ok: true, data: "saved second result" };
      if (path === "read-3") return { ok: false, error: "saved third failure" };
      if (path === "read-6") stopAt("partial parallel results");
      await new Promise<void>(() => {});
    }
    return { ok: true, data: "ok" };
  },
});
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
  async *chat() {
    if (boundary === "inside file edit") {
      yield {
        type: "tool_call",
        toolCall: {
          id: "edit-original",
          name: "edit_file",
          arguments: JSON.stringify({ path: "./effect.txt", oldText: "x", newText: "x!" }),
        },
      };
    } else if (boundary === "parallel read" || boundary === "partial parallel results") {
      const count = boundary === "parallel read" ? 6 : 7;
      for (let i = 1; i <= count; i++)
        yield {
          type: "tool_call",
          toolCall: {
            id: "read-" + i,
            name: "read_file",
            arguments: JSON.stringify({ path: "read-" + i }),
          },
        };
    } else if (!ran) {
      yield {
        type: "tool_call",
        toolCall: {
          id: "write-1",
          name: "write_file",
          arguments: '{"path":"effect","content":"x"}',
        },
      };
      yield {
        type: "tool_call",
        toolCall: {
          id: "write-2",
          name: "write_file",
          arguments: '{"path":"later","content":"y"}',
        },
      };
    } else yield { type: "text_delta", text: "Done" };
    yield { type: "done" };
  },
};
const loop = AgentLoop.initialize(
  cwd,
  config,
  provider,
  "Append one byte",
  {
    askApproval: async () => {
      stopAt("awaiting hook approval");
      return true;
    },
    askToolApproval: async () => {
      stopAt("awaiting approval");
      stopAt("after permission hook");
      return true;
    },
    showText() {},
    showDiff() {},
    progress: {
      start() {},
      stop() {
        if (ran) stopAt("after return");
      },
    },
  },
  { toolRegistry: registry, disableMcp: true, nonInteractive: true },
);
eventBus.on("tool_proposal", () => stopAt("batch ready"));
eventBus.on("checkpoint_created", () => stopAt("checkpoint ready"));
eventBus.on("tool_result", payload => {
  if (payload.toolName === "hook") {
    if (payload.error) throw Error("Fixture hook failed: " + payload.error);
    return;
  }
  if (boundary === "partial parallel results") return;
  if (!ran) throw Error(String(payload.error));
  stopAt("published result");
});
try {
  const outcome = await loop.run();
  if (!ran) throw Error("Fixture tool did not execute: " + JSON.stringify(outcome));
} finally {
  await loop.dispose();
}
