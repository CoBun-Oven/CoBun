import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import {
  afterEach,
  describe,
  expect,
  it,
  mockTools as vi,
} from "../../../../scripts/testing/support.mjs";
import { SessionManager } from "@cobun-oven/session";
import { eventBus } from "../events/EventBus.js";
import { AgentInputQueueController } from "./AgentInputQueueController.js";

const workspaces: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const workspace of workspaces.splice(0)) {
    rmSync(workspace, { recursive: true, force: true });
  }
});

describe("AgentInputQueueController", () => {
  it("owns durable mutations and emits content-free lifecycle events", () => {
    const sessions = createSessions();
    const controller = new AgentInputQueueController(sessions);
    const emit = vi.spyOn(eventBus, "emitEvent");

    const first = controller.enqueue("first secret instruction", {
      mode: "follow_up",
      source: "terminal",
    });
    const second = controller.enqueue("second secret instruction", {
      mode: "follow_up",
      source: "web",
    });
    controller.update(second.id, { text: "updated secret instruction" });
    expect(controller.move(second.id, "up")).toBe(true);
    expect(controller.takeNext()?.id).toBe(second.id);
    expect(controller.remove(first.id)).toBe(true);

    expect(controller.list()).toEqual([]);
    controller.enqueue("one more", { mode: "follow_up", source: "web" });
    expect(controller.clear()).toBe(1);
    expect(controller.clear()).toBe(0);
    const serializedEvents = JSON.stringify(
      emit.mock.calls.map(([type, payload]) => ({ type, payload })),
    );
    expect(serializedEvents).not.toContain("secret instruction");
    expect(emit).toHaveBeenCalledWith(
      "agent_input_moved",
      expect.objectContaining({
        inputId: second.id,
        fromIndex: 1,
        toIndex: 0,
      }),
    );
  });

  it("retries a lost acknowledgement before selecting another instruction in the same live session", () => {
    const sessions = createSessions();
    const controller = new AgentInputQueueController(sessions);
    const first = controller.enqueue("already in history", { mode: "follow_up", source: "web" });
    const second = controller.enqueue("pending", { mode: "follow_up", source: "web" });
    const ack = vi.spyOn(sessions, "acknowledgeAgentInputs").mockImplementationOnce(() => {
      throw Error("busy");
    });
    expect(() => controller.acknowledge([first])).toThrow("busy");
    expect(sessions.getAgentInputCount()).toBe(2);
    expect(controller.list("first")).toEqual([second]);
    expect(ack).toHaveBeenCalledTimes(2);
    expect(controller.headers().map(item => item.id)).toEqual([second.id]);
    expect(sessions.getAgentInputCount()).toBe(1);
  });

  it("retires committed siblings without losing a concurrent edit or replaying a mode change", () => {
    const sessions = createSessions();
    const controller = new AgentInputQueueController(sessions);
    const a = controller.enqueue("one", { mode: "steer", source: "web" });
    const b = controller.enqueue("two", { mode: "steer", source: "web" });
    sessions.updateAgentInput(a.id, { mode: "follow_up" });
    sessions.updateAgentInput(b.id, { text: "two edited" });
    expect(controller.acknowledge([a, b])).toEqual([a]);
    expect(controller.list().map(item => item.text)).toEqual(["two edited"]);
    expect(controller.acknowledge([a, b])).toEqual([]);
    expect(controller.takeNext()?.text).toBe("two edited");
  });

  it("drains only steering while preserving ordered follow-ups", () => {
    const controller = new AgentInputQueueController(createSessions());
    controller.enqueue("follow up", {
      mode: "follow_up",
      source: "terminal",
    });
    const steer = controller.enqueue("steer now", {
      mode: "steer",
      source: "web",
    });

    expect(controller.drainSteering().map((item) => item.id)).toEqual([
      steer.id,
    ]);
    expect(controller.list().map((item) => item.text)).toEqual(["follow up"]);
  });
});

function createSessions(): SessionManager {
  const cwd = mkdtempSync(path.join(tmpdir(), "cobun-input-controller-"));
  workspaces.push(cwd);
  const sessions = new SessionManager(cwd);
  sessions.startNewSession("test-provider", "test-model");
  return sessions;
}
