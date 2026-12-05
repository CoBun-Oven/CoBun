import { EventEmitter } from "events";
import type { IncomingMessage, ServerResponse } from "http";
import {
  afterEach,
  describe,
  expect,
  it,
  mockTools as vi,
} from "../../../../../scripts/testing/support.mjs";
import { eventBus } from "@cobun-oven/core";
import { WebUiEventStream } from "./WebUiEventStream.js";

describe("WebUiEventStream", () => {
  let stream: WebUiEventStream | undefined;

  it("filters scoped events from other sessions and retains origin identity", () => {
    stream = new WebUiEventStream(() => ({
      id: "turn-current",
      sessionId: "session-current",
    }));
    const broadcast = vi.spyOn(stream, "broadcast");
    stream.start();
    eventBus.runWithContext(
      { sessionId: "session-other", runId: "run-other", agentId: "child" },
      () => {
        eventBus.emitEvent("model_delta", { text: "must not reach this chat" });
      },
    );
    expect(broadcast).not.toHaveBeenCalled();
    eventBus.runWithContext(
      { sessionId: "session-current", runId: "run-current" },
      () => {
        eventBus.emitEvent("model_delta", { text: "visible" });
      },
    );
    expect(broadcast).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "session-current",
        runId: "run-current",
        turnId: "turn-current",
        payload: { text: "visible" },
      }),
    );
  });

  afterEach(() => {
    stream?.stop();
    stream = undefined;
    vi.restoreAllMocks();
  });

  it("keeps SSE alive when only the request side closes", () => {
    const request = new EventEmitter() as unknown as IncomingMessage;
    const response = new EventEmitter() as unknown as ServerResponse;
    Object.assign(response, {
      destroyed: false,
      writeHead: vi.fn(),
      write: vi.fn(() => true),
      end: vi.fn(),
      destroy: vi.fn(),
    });

    stream = new WebUiEventStream(() => undefined);
    stream.start();
    stream.attach(request, response);

    expect(response.write).toHaveBeenCalledTimes(1);
    request.emit("close");
    stream.broadcast({ kind: "regression", message: "still connected" });
    expect(response.write).toHaveBeenCalledTimes(2);
    expect(response.write).toHaveBeenLastCalledWith(
      expect.stringContaining("still connected"),
    );

    request.emit("aborted");
    stream.broadcast({ kind: "regression", message: "must not arrive" });
    expect(response.write).toHaveBeenCalledTimes(2);
  });

  it("replays bounded events after an EventSource reconnect", () => {
    stream = new WebUiEventStream(() => undefined);
    stream.start();
    stream.broadcast({ kind: "turn_done", turnId: "turn-1" });

    const request = new EventEmitter() as unknown as IncomingMessage;
    Object.assign(request, { headers: { "last-event-id": "0" } });
    const response = new EventEmitter() as unknown as ServerResponse;
    Object.assign(response, {
      destroyed: false,
      writeHead: vi.fn(),
      write: vi.fn(() => true),
      end: vi.fn(),
      destroy: vi.fn(),
    });

    stream.attach(request, response);

    expect(response.write).toHaveBeenCalledTimes(2);
    expect(response.write).toHaveBeenLastCalledWith(
      expect.stringMatching(/id: 1\ndata: .*turn-1/),
    );
  });

  it("reports a replay gap instead of silently presenting an incomplete stream", () => {
    stream = new WebUiEventStream(() => undefined);
    stream.start();
    for (let index = 0; index < 300; index += 1) {
      stream.broadcast({ kind: "turn_progress", index });
    }

    const request = new EventEmitter() as unknown as IncomingMessage;
    Object.assign(request, { headers: { "last-event-id": "1" } });
    const response = new EventEmitter() as unknown as ServerResponse;
    Object.assign(response, {
      destroyed: false,
      writeHead: vi.fn(),
      write: vi.fn(() => true),
      end: vi.fn(),
      destroy: vi.fn(),
    });

    stream.attach(request, response);

    expect(response.write).toHaveBeenCalledWith(
      expect.stringContaining('"kind":"replay_gap"'),
    );
  });

  it("does not confuse child task identifiers with session ownership", () => {
    stream = new WebUiEventStream(() => ({
      id: "turn-active",
      sessionId: "sess_active-session-001",
    }));
    stream.start();
    const request = new EventEmitter() as unknown as IncomingMessage;
    Object.assign(request, { headers: {} });
    const response = new EventEmitter() as unknown as ServerResponse;
    Object.assign(response, {
      destroyed: false,
      writeHead: vi.fn(),
      write: vi.fn(() => true),
      end: vi.fn(),
      destroy: vi.fn(),
    });
    stream.attach(request, response);

    eventBus.emitEvent("background_task_started", {
      taskId: "agent_child-001",
      sessionId: "sess_payload-session-002",
      command: "echo test",
      cwd: ".",
      status: "running",
      startedAt: new Date().toISOString(),
      durationMs: 0,
      exitCode: null,
      outputTruncated: false,
    });

    const payload = vi
      .mocked(response.write)
      .mock.calls.map(([value]) => String(value))
      .find((value) => value.includes('"kind":"cobun_event"'));
    expect(payload).toContain('"sessionId":"sess_payload-session-002"');
    expect(payload).not.toContain('"sessionId":"agent_child-001"');
  });
});
