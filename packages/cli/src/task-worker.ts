import { realpathSync } from "node:fs";
import { initializeHttpTransport } from "@cobun-oven/core";
import { runAgent, exitCodeForOutcome } from "./commands/run.js";
import { createCliRunOverrides } from "./runtime/CliRunOverrides.js";
import { takeWorkerEndpoint } from "./runtime/desktop/TaskWorker.js";

const conversationSelection = takeWorkerEndpoint();
if (!conversationSelection) throw Error("Task requires a desktop host.");
initializeHttpTransport();
const outcome = await runAgent(
  realpathSync.native(process.cwd()),
  undefined,
  createCliRunOverrides({ direct: true }),
  false,
  { webUi: { conversationSelection, port: 0, open: false, browser: false } },
);
process.exitCode = exitCodeForOutcome(outcome);
if (process.connected) process.disconnect();
