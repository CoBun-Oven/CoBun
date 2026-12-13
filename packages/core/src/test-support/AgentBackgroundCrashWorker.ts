import { existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { DEFAULT_CONFIG, applyPermissionModePreset } from "@cobun-oven/config";
import type { ModelProvider } from "@cobun-oven/model-providers";
import { AgentLoop } from "../agent/AgentLoop.js";
import { eventBus } from "../events/EventBus.js";

const cwd = process.argv[2];
const config = structuredClone(DEFAULT_CONFIG);
applyPermissionModePreset(config, "auto");
config.tools.bash.enabled = true;
let instructionId: string | undefined;
eventBus.on("agent_start", event => {
  instructionId = event.instructionId;
});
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
  async *chat() {
    requests++;
    if (requests === 1) {
      yield {
        type: "tool_call",
        toolCall: {
          id: "launch",
          name: "bash",
          arguments: '{"command":"node work.cjs","background":true}',
        },
      };
    } else {
      const deadline = Date.now() + 8000;
      while (!existsSync(join(cwd, "executed")) && Date.now() < deadline) await delay(10);
      if (!existsSync(join(cwd, "executed"))) throw Error("Task did not run");
      process.send!({
        sessionId: loop.getSessionId(),
        instructionId,
        taskId: loop.getBackgroundTasks()[0].id,
      });
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15000);
      throw Error("Timed out waiting for forced exit");
    }
    yield { type: "done" };
  },
};
const loop = AgentLoop.initialize(
  cwd,
  config,
  provider,
  "Launch the fixture once.",
  { askApproval: async () => true, showText() {}, showDiff() {} },
  { nonInteractive: true, disableMcp: true },
);
try {
  await loop.run();
} finally {
  await loop.dispose();
}
