import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_CONFIG } from "@cobun-oven/config";
import type { ModelProvider } from "@cobun-oven/model-providers";
import { ToolRegistry } from "@cobun-oven/tools";
import { z } from "zod";
import { AgentLoop } from "../agent/AgentLoop.js";
import { eventBus } from "../events/EventBus.js";

const [cwd, boundary] = z.tuple([z.string(), z.enum(["thinking", "text", "after tool"])]).parse(
  process.argv.slice(2),
);
const registry = new ToolRegistry();
let wrote = false;
registry.register({
  name: "write_file",
  description: "Append a fixture byte",
  risk: "write",
  inputSchema: z.object({}),
  execute: async () => {
    wrote = true;
    appendFileSync(join(cwd, "effect"), "x");
    return { ok: true, data: "wrote the byte" };
  },
});
const provider: ModelProvider = {
  id: "fixture",
  type: "openai-compatible",
  capabilities: {
    streaming: true,
    toolCalls: true,
    jsonMode: false,
    thinking: true,
    vision: false,
    promptCaching: false,
  },
  async *chat() {
    if (boundary === "after tool" && !wrote) {
      yield {
        type: "tool_call",
        toolCall: { id: "committed", name: "write_file", arguments: "{}" },
      };
    } else {
      yield {
        type: "tool_call",
        toolCall: { id: "uncommitted", name: "write_file", arguments: "{}" },
      };
      yield { type: "thinking_delta", text: "思", signature: "sig-" };
      yield { type: "thinking_delta", text: "考", signature: "tail" };
      yield { type: "text_delta", text: "前" };
      yield { type: "text_delta", text: "半段🍞" };
    }
    yield { type: "done" };
  },
};
const config = structuredClone(DEFAULT_CONFIG);
config.tools.mcp.enabled = false;
const loop = AgentLoop.initialize(
  cwd,
  config,
  provider,
  "Return only the digits for nine plus eight. Use no tools.",
  { askApproval: async () => true, showText() {}, showDiff() {} },
  { toolRegistry: registry, disableMcp: true, nonInteractive: true },
);
let instructionId: string | undefined;
eventBus.on("agent_start", event => {
  instructionId = event.instructionId;
});
function stop() {
  process.send!({ id: loop.getSessionId(), instructionId });
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20000);
  throw Error("Parent did not stop the reply process.");
}
eventBus.on("thinking_delta", event => {
  if (boundary === "thinking" && event.text === "考") stop();
});
eventBus.on("model_delta", event => {
  if (boundary !== "thinking" && event.text === "半段🍞") stop();
});
try {
  await loop.run();
  throw Error("Crash boundary was never reached.");
} finally {
  await loop.dispose();
}
