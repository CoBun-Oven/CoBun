import { ConversationSelection } from "./ConversationSelection.js";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { it } from "../../../../../scripts/testing/support.mjs";
import { ConversationDirectory } from "./ConversationDirectory.js";
import {
  type ConversationEndpoint,
  type Supervisor,
  type View,
  WorkerMessage,
  HostMessage,
  WorkspaceChannel,
} from "./WorkspaceChannel.js";

const home = resolve("chats");
const task = resolve("task");
function harness(beforeOpen?: (path: string) => Promise<void>, available = 4 * 1024 ** 3) {
  const opened: {
    supervisor: Supervisor;
    channel: WorkspaceChannel;
    endpoint: ConversationEndpoint;
    closed: number;
    view?: View;
  }[] = [];
  const directory = new ConversationDirectory(home, {
    resources: () => ({ cores: 8, memory: 16 * 1024 ** 3, available }),
    shutdown() {
      assert.fail("unexpected shutdown");
    },
    async open(target, supervisor) {
      await beforeOpen?.(target.path);
      const channel = new WorkspaceChannel(supervisor.navigate, supervisor.report);
      const entry: typeof opened[number] = {
        supervisor,
        channel,
        closed: 0,
        endpoint: {
          activity: { sessionId: target.sessionId ?? "id-" + opened.length, running: false },
          serve: async () => {},
          update(view) {
            entry.view = view;
            channel.update(view);
          },
          async close() {
            entry.closed++;
          },
        },
      };
      opened.push(entry);
      return entry.endpoint;
    },
  });
  async function go(path: string, sessionId?: string) {
    const source = opened.find(item => item.endpoint === directory.active)!;
    const tx = directory.beginNavigation();
    await source.supervisor.navigate({ path, language: "en", fresh: !sessionId, sessionId }, tx.id);
    tx.finish(true);
  }
  return { directory, opened, go };
}

it("keeps running chats and tasks independently addressable, evicts completed background work and ignores late reports", async () => {
  const { directory, opened, go } = harness();
  await directory.start("en");
  const chat = opened[0];
  chat.channel.report({ sessionId: "a", running: true });
  await go(task);
  const first = opened[1];
  first.channel.report({ sessionId: "b", running: true });
  await go(task);
  assert.deepEqual(opened[2].channel.sessions, ["a", "b"]);
  assert.equal(opened[2].channel.runningIn(task), true);
  await go(home, "a");
  assert.equal(directory.active, chat.endpoint);
  assert.equal(opened[2].closed, 0);
  assert.equal(chat.channel.latestTask([task]), task);
  const blocked = directory.beginNavigation();
  await assert.rejects(
    first.supervisor.navigate({ path: home, language: "en", fresh: false }, blocked.id),
  );
  blocked.finish(false);
  await go(task, "b");
  assert.equal(opened[2].closed, 1);
  assert.equal(directory.active, first.endpoint);
  chat.channel.report({ sessionId: "a", running: false });
  chat.channel.report({ sessionId: "a", running: true });
  assert.equal(chat.closed, 1);
  assert.deepEqual(first.channel.sessions, []);
  assert.equal(directory.idle, false);
  first.channel.report({ sessionId: "b", running: false });
  assert.equal(directory.idle, false);
  await Promise.resolve();
  assert.equal(directory.idle, true);
  await directory.close();
  assert.deepEqual(opened.map(x => x.closed), [1, 1, 1]);
});

it("rolls back interrupted preparation and rejects overlapping navigation", async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  const { directory, opened, go } = harness(async path => {
    if (path === task) await gate;
  });
  await directory.start("en");
  const tx = directory.beginNavigation();
  const pending = opened[0].supervisor.navigate({ path: task, language: "en", fresh: true }, tx.id);
  await assert.rejects(go(task));
  tx.finish(false);
  release();
  await assert.rejects(pending);
  assert.equal(opened[1].closed, 1);
  assert.equal(directory.active, opened[0].endpoint);
  const next = directory.beginNavigation();
  await opened[0].supervisor.navigate({ path: task, language: "en", fresh: true }, next.id);
  next.finish(false);
  assert.equal(opened[2].closed, 1);
  await directory.close();
});

it("recovers a live chat when the foreground task exits and protects against worker messages after shutdown", async () => {
  const { directory, opened, go } = harness();
  await directory.start("en");
  opened[0].channel.report({ sessionId: "chat", running: true });
  await go(task);
  opened[1].supervisor.exited();
  assert.equal(directory.active, opened[0].endpoint);
  assert.equal(opened[0].channel.detached, false);
  await directory.close();
  opened[1].supervisor.exited();
  assert.equal(directory.active, undefined);
});

it("rejects invalid IPC paths and unsolicited control fields", () => {
  assert.equal(
    WorkerMessage.safeParse({
      type: "navigate",
      destination: { path: "../escape", language: "en", fresh: true },
    }).success,
    false,
  );
  assert.equal(
    WorkerMessage.safeParse({
      type: "activity",
      activity: { sessionId: "ok", running: true, token: "x" },
    }).success,
    false,
  );
  assert.equal(HostMessage.safeParse({ type: "stop", path: task }).success, false);
});

it("allows inspection and cancellation at capacity and frees admission on completion", async () => {
  const { directory, opened, go } = harness();
  await directory.start("en");
  for (let n = 0; n < 4; n++) {
    await go(task);
    opened[n + 1].channel.report({ sessionId: "task-" + n, running: true });
  }
  await go(task);
  assert.equal(directory.atCapacity, true);
  await go(task, "task-1");
  assert.equal(directory.active, opened[2].endpoint);
  opened[2].channel.report({ sessionId: "task-1", running: false });
  assert.equal(directory.atCapacity, false);
  await directory.close();
});

it("does not commit or abandon a later switch on a late callback, finish or socket close", async () => {
  const { directory, opened } = harness();
  await directory.start("en");
  const first = directory.beginNavigation();
  first.finish(false);
  const next = directory.beginNavigation();
  const target = { path: task, language: "en", fresh: true } as const;
  const source = opened[0].supervisor;
  await assert.rejects(source.navigate(target, first.id));
  await source.navigate(target, next.id);
  await assert.rejects(source.navigate(target, next.id));
  first.finish(true);
  first.finish(false);
  assert.equal(directory.active, opened[0].endpoint);
  assert.equal(directory.switching, true);
  next.finish(true);
  next.finish(false);
  assert.equal(directory.active, opened[1].endpoint);
  assert.equal(opened[1].closed, 0);
  await directory.close();
});

it("aborts a starting worker on disconnect without pinning the next navigation", async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  const { directory, opened, go } = harness(async path => {
    if (path === task) await gate;
  });
  await directory.start("en");
  const old = directory.beginNavigation();
  const first = opened[0].supervisor.navigate({ path: task, language: "en", fresh: true }, old.id);
  old.finish(false);
  // The HTTP action must unwind before the old worker is allowed to finish startup.
  await assert.rejects(
    Promise.race([first, new Promise<void>(resolve => setImmediate(resolve))]),
    /interrupted/,
  );
  await go(resolve("task2"));
  assert.equal(directory.active, opened[1].endpoint);
  assert.equal(directory.idle, false);
  release();
  await directory.close();
  assert.equal(opened[2].closed, 1);
});

it("rejects unmatched IPC acknowledgements and controls without a navigation identity", () => {
  assert.equal(HostMessage.safeParse({ type: "navigated" }).success, false);
  assert.equal(
    WorkerMessage.safeParse({
      type: "navigate",
      destination: { path: task, language: "en", fresh: true },
    }).success,
    false,
  );
});

it("keeps a layout save from blocking navigation and expires stale requests even on return", async () => {
  const { directory, opened, go } = harness();
  await directory.start("en");
  const chat = opened[0];
  chat.channel.report({ sessionId: "chat", running: true });
  const layout = directory.beginNavigation();
  const delayed = directory.beginNavigation();
  assert.equal(directory.switching, false);
  await go(task);
  layout.finish(false);
  await go(home, "chat");
  await assert.rejects(
    chat.supervisor.navigate({ path: task, fresh: true, language: "en" }, delayed.id),
  );
  delayed.finish(true);
  assert.equal(directory.active, chat.endpoint);
  await directory.close();
});

it("publishes the final startup selection only on activation, never stale settings or permissions", () => {
  const saved = new ConversationSelection();
  assert.deepEqual(
    saved.record({ lastSessionId: "next", lastProvider: "a", lastModel: "initial" }),
    {},
  );
  assert.deepEqual(
    saved.record({
      lastProvider: "b",
      lastModel: "manual",
      lastModelManual: true,
      permissionMode: "strict",
    }),
    { permissionMode: "strict" },
  );
  assert.equal(saved.setVisible(false), undefined);
  assert.deepEqual(saved.setVisible(true), {
    lastSessionId: "next",
    lastProvider: "b",
    lastModel: "manual",
    lastModelManual: true,
  });
  assert.deepEqual(saved.record({ language: "zh", lastModel: "catalog" }), {
    language: "zh",
    lastModel: "catalog",
  });
  assert.equal(saved.setVisible(true), undefined);
  saved.setVisible(false);
  assert.deepEqual(saved.record({ lastSessionId: "after", chatSearch: { enabled: false } }), {
    chatSearch: { enabled: false },
  });
  assert.deepEqual(saved.setVisible(true), {
    lastSessionId: "after",
    lastProvider: "b",
    lastModel: "catalog",
  });
});

it("keeps a running worker under pressure but skips the idle warm process", async () => {
  const { directory, opened, go } = harness(undefined, 0);
  await directory.start("en");
  await go(task);
  opened[1].channel.report({ sessionId: "a", running: true });
  await go(task);
  assert.equal(directory.atCapacity, true);
  await go(home);
  assert.equal(directory.atCapacity, false);
  assert.equal(opened[1].closed, 0);
  assert.equal(opened[2].closed, 1);
  await go(task, "a");
  assert.equal(directory.active, opened[1].endpoint);
  await directory.close();
});

it("bounds abandoned worker startups and admits only the latest navigation when space returns", async () => {
  let starts = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  const { directory, opened, go } = harness(async path => {
    if (path === task) {
      starts++;
      await gate;
    }
  });
  await directory.start("en");
  for (let i = 0; i < 12; i++) {
    const tx = directory.beginNavigation();
    const pending = opened[0].supervisor.navigate(
      { path: task, language: "en", fresh: true },
      tx.id,
    );
    tx.finish(false);
    await assert.rejects(pending);
  }
  const latest = go(task);
  assert.equal(starts, 2);
  release();
  await latest;
  assert.equal(starts, 3);
  assert.deepEqual(opened.slice(1).map(entry => entry.closed), [1, 1, 0]);
  assert.equal(directory.active, opened[3].endpoint);
  await directory.close();
});

it("never retries an old activation over a newer selection or publishes a failed change", () => {
  const cursor = new ConversationSelection();
  cursor.record({ lastSessionId: "first" });
  const first = cursor.setVisible(true)!;
  assert.throws(() =>
    cursor.record({ lastSessionId: "rejected" }, () => {
      throw Error("busy");
    })
  );
  assert.equal(cursor.current(first), true);
  cursor.setVisible(false);
  assert.equal(cursor.current(first), false);
  const second = cursor.setVisible(true)!;
  assert.equal(second.lastSessionId, "first");
  cursor.record({ lastSessionId: "next" });
  assert.equal(cursor.current(second), false);
});

it("propagates background approval state to the foreground workspace view", async () => {
  const { directory, opened, go } = harness();
  await directory.start("zh");
  await go(task, "bg-sess");
  opened[1].channel.report({ sessionId: "bg-sess", running: true });
  await go(home);
  const foreground = opened[2];
  assert.deepEqual(foreground.channel.entries, [{ path: task, sessionId: "bg-sess" }]);

  opened[1].channel.report({ sessionId: "bg-sess", running: true, approval: true });
  assert.deepEqual(foreground.channel.entries, [
    { path: task, sessionId: "bg-sess", approval: true },
  ]);

  opened[1].channel.report({ sessionId: "bg-sess", running: true, approval: false });
  assert.deepEqual(foreground.channel.entries, [{ path: task, sessionId: "bg-sess" }]);
  await directory.close();
});

it("only publishes a settled outcome for the observed background turn", async () => {
  for (const outcome of ["completed", "failed", "aborted", "interrupted", undefined] as const) {
    const { directory, opened, go } = harness();
    await directory.start("en");
    const origin = opened[0].channel;
    const turn = { sessionId: "a", turnId: "request-a" };
    origin.report({ ...turn, running: true });
    await go(task);
    const foreground = opened[1].channel;
    assert.equal(foreground.entries[0].turnId, turn.turnId);
    origin.report({ ...turn, running: false, outcome });
    assert.deepEqual(foreground.finished, outcome ? [{ ...turn, path: home, outcome }] : []);
    assert.deepEqual(HostMessage.parse({ type: "view", view: opened[1].view }).type, "view");
  }
});
