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

  it("isolates concurrent hosted chats including unscoped and previous turn events", () => {
    stream = new WebUiEventStream(
      () => ({ id: "active", sessionId: "chat" }),
      () => "chat",
      undefined,
      true,
    );
    const broadcast = vi.spyOn(stream, "broadcast");
    stream.start();
    const emit = () => eventBus.emitEvent("model_delta", { text: "token" });
    emit();
    eventBus.runWithContext({ sessionId: "other", runId: "active" }, emit);
    eventBus.runWithContext({ sessionId: "chat", runId: "prior" }, emit);
    expect(broadcast).toHaveBeenCalledTimes(0);
    eventBus.runWithContext({ sessionId: "chat", runId: "active" }, emit);
    expect(broadcast).toHaveBeenCalledTimes(1);
  });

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

  it("times only visible text and drops the prior turn measurement on scope change", () => {
    let sessionId = "a";
    stream = new WebUiEventStream(() => ({ id: "turn", sessionId }), () => sessionId);
    stream.start();
    stream.broadcast({ kind: "turn_started", turnId: "turn", sessionId });
    eventBus.emitEvent("thinking_delta", { text: "waiting" });
    expect(stream.firstTextMs).toBeUndefined();
    eventBus.emitEvent("model_delta", { text: "first" });
    expect(Number.isFinite(stream.firstTextMs)).toBe(true);
    sessionId = "b";
    expect(stream.firstTextMs).toBeUndefined();
  });
  it("keeps tools in proposal order, retains running calls at capacity and resets queued replies", () => {
    stream = new WebUiEventStream(
      () => ({ id: "outer-turn", sessionId: "session" }),
      () => "session",
    );
    stream.start();
    const snapshot = () => {
      const writes: string[] = [];
      const response = Object.assign(new EventEmitter(), {
        writeHead() {},
        end() {},
        write(wire: string) {
          writes.push(wire);
          return true;
        },
      });
      stream!.attach(new EventEmitter() as IncomingMessage, response as unknown as ServerResponse);
      response.emit("close");
      return JSON.parse(writes[0]!.split("\n")[1]!.slice(6)).activeTurn as {
        text?: string;
        tools?: { toolCallId: string }[];
      };
    };
    for (const toolCallId of ["first", "second", "third"]) {
      eventBus.emitEvent("tool_proposal", { toolCallId, toolName: "read_file", arguments: {} });
    }
    eventBus.emitEvent("tool_result", {
      toolCallId: "second",
      toolName: "read_file",
      display: "done",
    });
    expect(snapshot().tools?.map(tool => tool.toolCallId)).toEqual(["first", "second", "third"]);
    for (let i = 0; i < 70; i++)
      eventBus.emitEvent("tool_result", {
        toolCallId: String(i),
        toolName: "read_file",
        display: "done",
      });
    const tools = snapshot().tools!;
    expect(tools).toHaveLength(64);
    expect(tools.slice(0, 2).map(tool => tool.toolCallId)).toEqual(["first", "third"]);
    eventBus.emitEvent("model_delta", { text: "looking up" });
    eventBus.emitEvent("model_delta", { text: "", reset: true });
    eventBus.emitEvent("model_delta", { text: "earlier prompt" });
    expect(snapshot().text).toBe("earlier prompt");
    expect(snapshot().tools).toHaveLength(64);
    eventBus.emitEvent("ui_turn_started", {
      source: "web",
      turnId: "queued-turn",
      prompt: "follow up",
    });
    eventBus.emitEvent("model_delta", { text: "new reply" });
    expect(snapshot()).toMatchObject({ text: "new reply", tools: [] });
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
      expect.any(Function),
    );

    request.emit("aborted");
    stream.broadcast({ kind: "regression", message: "must not arrive" });
    expect(response.write).toHaveBeenCalledTimes(2);
  });

  it("sends browser commands once to a single live desktop and never replays them", () => {
    stream = new WebUiEventStream(() => undefined);
    stream.start();
    function connect(agent: string) {
      const request = Object.assign(new EventEmitter(), {
        headers: { "user-agent": agent, "last-event-id": "0" },
      });
      const response = Object.assign(new EventEmitter(), {
        writeHead: vi.fn(),
        write: vi.fn(() => true),
        end: vi.fn(),
      });
      stream!.attach(request as unknown as IncomingMessage, response as unknown as ServerResponse);
      return response;
    }
    const web = connect("ordinary WebUI");
    const command = { kind: "desktop_browser_request", action: "agentRead", requestId: "one-shot" };
    expect(stream.sendDesktopBrowserRequest(command)).toBe(false);
    const desktop = connect("CoBunDesktop/1");
    expect(stream.sendDesktopBrowserRequest(command)).toBe(true);
    expect(desktop.write).toHaveBeenCalledWith(
      expect.stringContaining("one-shot"),
      expect.any(Function),
    );
    expect(web.write).toHaveBeenCalledTimes(1);
    const other = connect("CoBunDesktop/1");
    expect(stream.sendDesktopBrowserRequest(command)).toBe(false);
    expect(other.write).toHaveBeenCalledTimes(1);
    desktop.emit("close");
    expect(stream.hasDesktopBrowser).toBe(true);
    other.emit("close");
    expect(connect("CoBunDesktop/1").write).toHaveBeenCalledTimes(1);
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
      expect.stringMatching(/id: [a-f0-9-]+:1\ndata: .*turn-1/),
      expect.any(Function),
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
      expect.any(Function),
    );
  });

  it("routes a payload-scoped child task only within its owning session", () => {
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

    expect(vi.mocked(response.write).mock.calls).toHaveLength(1);
    eventBus.emitEvent("background_task_completed", {
      taskId: "agent_child-001",
      sessionId: "sess_active-session-001",
      command: "echo test",
      cwd: ".",
      status: "completed",
      durationMs: 1,
      startedAt: new Date().toISOString(),
      exitCode: 0,
      outputTruncated: false,
    });
    const payload = vi
      .mocked(response.write)
      .mock.calls.map(([value]) => String(value))
      .find((value) => value.includes('"kind":"cobun_event"'));
    expect(payload).toContain('"sessionId":"sess_active-session-001"');
    expect(payload).not.toContain('"sessionId":"agent_child-001"');
  });
});

it("lets a slow subscriber drain without dropping or duplicating frames for either subscriber", () => {
  const stream = new WebUiEventStream(() => undefined);
  stream.start();
  function attach(block: boolean) {
    const response = Object.assign(new EventEmitter(), {
      writeHead: vi.fn(),
      end: vi.fn(),
      destroy: vi.fn(),
      write: vi.fn((_wire: string) => true),
    });
    if (block) response.write.mockReturnValueOnce(false);
    stream.attach(new EventEmitter() as IncomingMessage, response as unknown as ServerResponse);
    return response;
  }
  try {
    const slow = attach(true), fast = attach(false);
    for (let n = 0; n < 4; n++) stream.broadcast({ n });
    expect(slow.write).toHaveBeenCalledTimes(1);
    expect(fast.write).toHaveBeenCalledTimes(5);
    slow.emit("drain");
    expect(slow.write.mock.calls.map(([wire]) => wire)).toEqual(
      fast.write.mock.calls.map(([wire]) => wire),
    );
    stream.broadcast({ n: 4 });
    expect(slow.write.mock.calls.map(([wire]) => wire)).toEqual(
      fast.write.mock.calls.map(([wire]) => wire),
    );
    expect(slow.destroy).not.toHaveBeenCalled();
  } finally {
    stream.stop();
  }
});

it("invalidates old workspace and session cursors for reconnecting and backpressured clients", () => {
  let workspace = "/a", session = "same";
  const stream = new WebUiEventStream(() => undefined, () => session, () => workspace);
  const attach = (cursor?: string, blocked = false) => {
    const request = Object.assign(new EventEmitter(), {
      headers: cursor ? { "last-event-id": cursor } : {},
    });
    const writes: string[] = [];
    const response = Object.assign(new EventEmitter(), {
      writeHead() {},
      end() {},
      write(wire: string) {
        writes.push(wire);
        return !blocked || writes.length > 1;
      },
    });
    stream.attach(request as IncomingMessage, response as unknown as ServerResponse);
    return { writes, response };
  };
  stream.start();
  try {
    const slow = attach(undefined, true);
    const old = slow.writes[0].split("\n")[0].slice(4);
    stream.broadcast({ kind: "turn_progress", text: "old-only" });
    workspace = "/b";
    const current = attach(old);
    expect(current.writes).toHaveLength(1);
    expect(current.writes[0]).toContain('"kind":"replay_gap"');
    stream.broadcast({ kind: "turn_done", sessionId: session, text: "late-old-workspace" }, "/a");
    expect(current.writes).toHaveLength(1);
    stream.broadcast({ kind: "turn_progress", text: "new-only" });
    slow.response.emit("drain");
    expect(slow.writes.slice(1).join("")).not.toContain("old-only");
    expect(slow.writes[1]).toContain('"kind":"replay_gap"');
    const cursor = current.writes[0].split("\n")[0].slice(4);
    session = "other";
    expect(attach(cursor).writes[0]).toContain('"sessionId":"other"');
    expect(current.writes.at(-1)).toContain('"kind":"replay_gap"');
  } finally {
    stream.stop();
  }
});
