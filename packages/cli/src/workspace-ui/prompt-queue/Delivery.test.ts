import assert from "node:assert/strict";
import { test } from "node:test";
import { createTurnIntents } from "../WebUiClientTurnIntents.js";
import { createQueueDelivery } from "./Delivery.js";

function fixture() {
  const tab = new Map<string, string>();
  const intents = createTurnIntents(() => ({
    getItem: key => tab.get(key) ?? null,
    setItem: (key, value) => {
      tab.set(key, value);
    },
    removeItem: key => {
      tab.delete(key);
    },
  }), crypto);
  let confirmed = 0;
  const draft = {
    scope: "project",
    sessionId: "session",
    prompt: "draft",
    attachmentIds: ["one"],
    confirm: () => {
      confirmed++;
    },
  };
  return { intents, draft, tab, confirmations: () => confirmed };
}

test("a mismatched receipt preserves the original request across a change of delivery mode", async () => {
  const { intents, draft, tab, confirmations } = fixture();
  const actions: string[] = [];
  const delivery = createQueueDelivery(intents, async request => {
    actions.push(request.action);
    return {
      requestId: request.requestId,
      sessionId: request.action === "enqueue" ? "wrong" : draft.sessionId,
      inputId: "input_sent",
    };
  });
  await assert.rejects(delivery.enqueue(draft, "follow_up", () => true), /invalid queue receipt/);
  assert.equal(tab.size, 1);
  assert.equal(confirmations(), 0);
  assert.equal(await delivery.enqueue(draft, "steer", () => true, "turn_retry"), true);
  assert.deepEqual(actions, ["enqueue", "settle"]);
  assert.equal(tab.size, 0);
  assert.equal(confirmations(), 1);
});

test("switching sessions while resolving an absent input never sends into the next session", async () => {
  const { intents, draft, tab, confirmations } = fixture();
  let current = true;
  const delivery = createQueueDelivery(intents, async request => {
    if (request.action === "enqueue") throw new Error("offline");
    current = false;
    return { requestId: request.requestId, sessionId: draft.sessionId, inputId: null };
  });
  await assert.rejects(delivery.enqueue(draft, "steer", () => current, "turn_first"), /offline/);
  assert.equal(await delivery.enqueue(draft, "follow_up", () => current), false);
  assert.equal(tab.size, 0);
  assert.equal(confirmations(), 0);
});
