import { appendFileSync } from "node:fs";
import { DaemonStore } from "@cobun-oven/daemon";
import { DeepSeekProvider } from "@cobun-oven/model-providers";
import { SessionManager } from "@cobun-oven/session";

function stopAt(boundary: string) {
  if (process.env.COBUN_TEST_STOP_AT !== boundary) return;
  process.send!({ boundary });
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30_000);
  throw Error("Timed out waiting for the launch test to stop the worker.");
}

const open = DaemonStore.openInstructionLaunch;
DaemonStore.openInstructionLaunch = (ticket, cwd) => {
  const launch = open(ticket, cwd);
  return {
    ...launch,
    reserve(sessionId, revision) {
      const reservation = launch.reserve(sessionId, revision);
      stopAt("reservation");
      return reservation;
    },
    confirm(sessionId, instructionId) {
      stopAt("journal");
      launch.confirm(sessionId, instructionId);
      stopAt("binding");
    },
  };
};
const save = SessionManager.prototype.saveHistory;
SessionManager.prototype.saveHistory = function(history) {
  save.call(this, history);
  stopAt("history");
};
DeepSeekProvider.prototype.initialize = async () => {};
DeepSeekProvider.prototype.chat = async function*() {
  appendFileSync("requests", "1");
  yield { type: "text_delta", text: "Ready" };
  yield { type: "done" };
};
await import("../index.js");
