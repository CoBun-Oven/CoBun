import { runInNewContext } from "node:vm";
import { expect, it, mockTools as vi } from "../../../../scripts/testing/support.mjs";
import {
  createConnectionController,
  createSessionSync,
  WEB_UI_CLIENT_CONNECTION_SCRIPT,
} from "./WebUiClientConnection.js";
import { parseWebUiStreamEvent } from "./WebUiClientEventRouting.js";

it("discards the unapplied cursor on buffer overflow and ignores callbacks from the abandoned stream", async () => {
  class TestSource {
    close = vi.fn();
    onmessage?: (frame: { data: string; lastEventId: string }) => void;
    send(event: unknown, id: string) {
      this.onmessage?.({ data: JSON.stringify(event), lastEventId: id });
    }
  }
  const sources: TestSource[] = [];
  const schedule = vi.fn((_callback: () => void, _delay: number) => 1);
  const create = runInNewContext("(" + WEB_UI_CLIENT_CONNECTION_SCRIPT + ")", {
    EventSource: class extends TestSource {
      constructor() {
        super();
        sources.push(this);
      }
    },
    URLSearchParams,
    window: { setTimeout: schedule, clearTimeout() {} },
  }) as typeof createConnectionController;
  const state = {
    ready: true,
    eventCursor: "old:1",
    eventRetryAttempt: 5,
    eventRetryTimer: 0,
    shuttingDown: false,
    connectionGeneration: 0,
    statusEpoch: 0,
    eventSource: null,
  };
  const loaded = { session: { activeId: "current" } };
  let finish!: (value: typeof loaded) => void;
  const firstLoad = new Promise<typeof loaded>(resolve => {
    finish = resolve;
  });
  const loadStatus = vi.fn(async () => loaded).mockReturnValueOnce(firstLoad);
  const restoreSnapshot = vi.fn(), handleEvent = vi.fn();
  const connect = create({
    state,
    copy: { connected: "", reconnecting: "", disconnected: "" },
    eventUrl: () => "/events",
    gapMessage: () => "",
    setConnection() {},
    parseWebUiStreamEvent,
    loadStatus,
    renderMessages: async () => {},
    recoverAuthenticatedSession: async () => {},
    updateSendButtonState() {},
    restoreSnapshot,
    handleEvent,
  });
  connect();
  const old = sources[0]!;
  const snapshot = { kind: "replay_gap", snapshot: true, activeTurn: null };
  old.send(snapshot, "first:0");
  for (let sequence = 1; sequence <= 257; sequence++)
    old.send({ kind: "heartbeat" }, "first:" + sequence);
  expect(old.close).toHaveBeenCalledOnce();
  expect(schedule.mock.calls[0]?.[1]).toBe(8000);
  expect(state.eventCursor).toBe("");
  expect(state.ready).toBe(false);
  connect();
  sources[1]!.send(snapshot, "new:7");
  old.send({ kind: "turn_started", turnId: "obsolete" }, "first:300");
  finish(loaded);
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(handleEvent).not.toHaveBeenCalled();
  expect(restoreSnapshot).toHaveBeenCalledOnce();
  expect(state.eventCursor).toBe("new:7");
  expect(state.ready).toBe(true);
});

it("folds early session frames into the write and rereads when the response becomes stale", async () => {
  const state = { ready: true, sessionChanging: false };
  const loadStatus = vi.fn(async () => "latest").mockReturnValueOnce(Promise.resolve("old"));
  const loadSlashCommands = vi.fn(async () => {});
  const sync = createSessionSync({
    state,
    loadStatus,
    loadSlashCommands,
    report: vi.fn(),
    updateSendButtonState() {},
  });
  sync.begin();
  sync.notify();
  sync.notify();
  expect(loadStatus).not.toHaveBeenCalled();
  const snapshot = sync.refresh();
  sync.notify(true);
  sync.notify();
  expect(await snapshot).toBe("latest");
  await sync.finish();
  expect(loadStatus).toHaveBeenCalledTimes(2);
  expect(loadSlashCommands).toHaveBeenCalledOnce();
  expect(state.sessionChanging).toBe(false);
});

it("releases the session guard and drains notifications even after a failed edit", async () => {
  const state = { ready: true, sessionChanging: false };
  const report = vi.fn();
  const loadStatus = vi.fn(async () => {
    throw new Error("offline");
  });
  const sync = createSessionSync({
    state,
    loadStatus,
    report,
    async loadSlashCommands() {},
    updateSendButtonState() {},
  });
  sync.begin();
  sync.notify();
  await sync.finish();
  expect(state.sessionChanging).toBe(false);
  expect(report).toHaveBeenCalledOnce();
  state.ready = false;
  sync.begin();
  sync.notify();
  await sync.finish();
  expect(loadStatus).toHaveBeenCalledOnce();
});
