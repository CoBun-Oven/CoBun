import { it } from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { DEFAULT_CONFIG } from "@cobun-oven/config";
import type { BackgroundTaskSummary } from "@cobun-oven/tools";
import { createInitialState } from "./AgentState.js";
import { eventBus } from "../events/EventBus.js";
import {
  deliverBackgroundNotifications,
  reconcileBackgroundCompletion,
} from "./AgentBackgroundCompletion.js";

const task: BackgroundTaskSummary = {
  id: "bg_0000000000000001",
  sessionId: "owner",
  status: "failed",
  startedAt: new Date(0).toISOString(),
  exitCode: 2,
  durationMs: 25,
  outputBytes: 3,
  droppedOutputBytes: 0,
  outputTruncated: false,
};

it("retries failed delivery or acknowledgement without duplicating the history entry", () => {
  let writes = 0, acks = 0;
  const state = createInitialState("owner", "test");
  const context = {
    state,
    sessions: {
      saveHistory() {
        if (++writes === 1) throw Error("write failed");
      },
      setRunState: () => undefined,
    },
    tasks: {
      listTaskSummaries: () => [task],
      pendingNotifications: () => acks >= 2 ? [] : [task],
      acknowledgeNotifications() {
        if (++acks === 1) throw Error("ack failed");
      },
      async waitForTaskChange() {},
    },
  };
  assert.throws(() => deliverBackgroundNotifications(context), /write failed/);
  assert.equal(state.history.length, 0);
  assert.equal(acks, 0);
  assert.throws(() => deliverBackgroundNotifications(context), /ack failed/);
  assert.equal(state.history.length, 1);
  assert.equal(deliverBackgroundNotifications(context), false);
  assert.equal(state.history.length, 1);
  assert.equal(writes, 2);
  assert.equal(acks, 2);
});

it("wakes a bounded local wait for steering in the owning session only", async () => {
  let steering = false, waits = 0, finished = false;
  const state = createInitialState("owner", "test");
  const deadline = AbortSignal.timeout(5000);
  const context = {
    state,
    sessions: { saveHistory() {}, setRunState: () => undefined },
    tasks: {
      listTaskSummaries: () => [{ ...task, status: "running" as const }],
      pendingNotifications: () => [],
      acknowledgeNotifications() {},
      async waitForTaskChange(_id: string, _tasks: string[], _ms: number, signal?: AbortSignal) {
        waits++;
        await new Promise<void>(resolve =>
          signal!.addEventListener("abort", () => resolve(), { once: true })
        );
      },
    },
  };
  const run = reconcileBackgroundCompletion(
    context,
    DEFAULT_CONFIG.tools.backgroundTasks,
    () => steering,
    () => {},
    deadline,
  )
    .then(changed => {
      finished = true;
      return changed;
    });
  const event = {
    inputId: "queued",
    sessionId: "sibling",
    mode: "steer" as const,
    source: "web" as const,
    remaining: 1,
  };
  eventBus.emitEvent("agent_input_queued", event);
  await setImmediate();
  assert.equal(finished, false);
  assert.equal(waits, 1);
  steering = true;
  eventBus.emitEvent("agent_input_updated", { ...event, sessionId: "owner" });
  assert.equal(await run, true);
  assert.equal(waits, 1);
});
