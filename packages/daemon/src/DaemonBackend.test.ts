import { registerSecretForRedaction, unregisterSecretForRedaction } from "@cobun-oven/shared";
import { strict as assert } from "node:assert";
import {
  existsSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "../../../scripts/testing/support.mjs";
import { DaemonClient } from "./DaemonClient.js";
import { readDaemonFrames, DaemonStreamInterrupted } from "./DaemonEventFrames.js";
import { appendJournalEvent, DaemonJournalReader } from "./DaemonEventJournal.js";
import { DaemonServer } from "./DaemonServer.js";
import { DaemonStore } from "./DaemonStore.js";
import { DaemonTaskRuntime, type DaemonTaskRunner } from "./DaemonTaskRuntime.js";
import { DaemonTokenStore } from "./DaemonTokenStore.js";

const input = (cwd: string) => ({
  cwd,
  prompt: "private task",
  options: { fullAccess: false, fullAccessConfirmed: false },
});
const id = "task_" + "a".repeat(32);

it("rejects linked journals and invalid offsets before truncation", () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-journal-boundary-"));
  try {
    const file = join(root, "events.jsonl");
    const link = join(root, "shared");
    const event = {
      schemaVersion: 1 as const,
      taskId: id,
      sequence: 1,
      timestamp: new Date().toISOString(),
      type: "started",
      payload: {},
    };
    writeFileSync(file, "preserve data");
    linkSync(file, link);
    assert.throws(() => appendJournalEvent(file, { eventCount: 0 }, event), /regular file/);
    assert.throws(
      () => new DaemonJournalReader().read(link, { eventCount: 0 }, 0, 1),
      /regular file/,
    );
    rmSync(link);
    assert.throws(
      () => appendJournalEvent(file, { eventCount: 1, journalBytes: 5 }, event),
      /boundary/,
    );
    assert.equal(readFileSync(file, "utf8"), "preserve data");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("invalidates terminal scans after a peer resumes a task and rejects replaced storage", () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-storage-"));
  try {
    const store = new DaemonStore(root);
    store.initialize();
    const task = store.createTask(input(root));
    store.cancelTask(task.id);
    for (let i = 0; i < 2; i++) assert.deepEqual(store.listTasks(100, "queued"), []);
    const peer = new DaemonStore(root);
    const dir = join(root, "tasks");
    const orphan = join(dir, id + ".events.jsonl");
    writeFileSync(orphan, "torn");
    peer.initialize();
    assert.equal(existsSync(orphan), false);
    peer.resumeTask(task.id, 1);
    assert.equal(store.listTasks(100, "queued")[0]?.attempt, 2);
    const moved = join(root, "prior");
    renameSync(dir, moved);
    symlinkSync(moved, dir, "junction");
    assert.throws(() => store.getTask(task.id), /directory/);
    assert.throws(() => store.cancelTask(task.id), /directory/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("isolates committed events from subscribers and runner mutations during terminal retry", async () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-runtime-"));
  const store = new DaemonStore(root);
  store.initialize();
  const task = store.createTask(input(root));
  let markCommitted!: () => void;
  let failCommit!: (error: Error) => void;
  const committed = new Promise<void>((resolve, reject) => {
    markCommitted = resolve;
    failCommit = reject;
  });
  let late!: Parameters<DaemonTaskRunner["run"]>[1];
  const runtime = new DaemonTaskRuntime({
    store,
    canRun: () => true,
    onEvent() {
      throw Error("subscriber disconnected");
    },
    onTerminal() {
      markCommitted();
      throw Error("subscriber disconnected");
    },
    runner: {
      async run(snapshot, emit) {
        late = emit;
        snapshot.id = id;
        emit("progress");
        return { state: "completed" };
      },
    },
  });
  const finish = store.finishTask.bind(store);
  store.finishTask = (...args) => {
    store.finishTask = finish;
    late("after_return");
    throw Error("interrupted " + args[0]);
  };
  const timer = setTimeout(() => failCommit(Error("No outcome")), 3000);
  try {
    runtime.start();
    await committed;
    await runtime.beginShutdown();
    assert.equal(store.getTask(task.id)?.state, "completed");
    assert.equal(store.readEvents(task.id).events.length, 2);
    assert.equal(runtime.diagnostics().observerFailures, 2);
    assert.equal(runtime.diagnostics().runnerStarts, 1);
    assert.equal(runtime.diagnostics().terminalRetries, 1);
  } finally {
    clearTimeout(timer);
    await runtime.beginShutdown();
    runtime.finishShutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

it("serves bounded diagnostics without prompts and checks authorization before looking up a task", async () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-api-"));
  const store = new DaemonStore(root);
  const token = "r".repeat(40);
  const roots = [root];
  const server = new DaemonServer({
    store,
    tokenStore: new DaemonTokenStore(join(root, "secret")),
    runner: {
      async run() {
        return { state: "completed" };
      },
    },
    allowedRoots: roots,
    principals: [{ id: "reader", token, scopes: ["read", "submit"] }],
  });
  try {
    roots.length = 0;
    const { port } = await server.start();
    const baseUrl = "http://127.0.0.1:" + port;
    const client = new DaemonClient({ baseUrl, token });
    const task = await client.startTask(input(root));
    await client.followEvents(task.id, () => {}, { signal: AbortSignal.timeout(4000) });
    const headers = { Authorization: "Bearer " + token };
    const denied = await fetch(baseUrl + "/v1/tasks/" + id + "/cancel", {
      headers,
      method: "POST",
      body: "{}",
    });
    assert.equal(denied.status, 403);
    const invalid = await fetch(baseUrl + "/v1/tasks/" + task.id + "/events/extra", { headers });
    assert.equal(invalid.status, 405);
    writeFileSync(join(root, "tasks", id + ".json"), "{");
    assert.equal((await client.listTasks()).length, 1);
    const health = await client.health();
    assert.equal(health.diagnostics?.invalidRecords, 1);
    assert.equal(health.diagnostics?.runnerStarts, 1);
    assert.equal(health.diagnostics?.eventStreams, 0);
    assert.equal(JSON.stringify(health).includes(input(root).prompt), false);
  } finally {
    await server.stop();
    assert.throws(() => server.getToken());
    rmSync(root, { recursive: true, force: true });
  }
});

it("never accepts another task's response, duplicate list entries or redirected mutations", async () => {
  const now = new Date().toISOString();
  const task = {
    ...input(process.cwd()),
    id,
    schemaVersion: 1,
    attempt: 1,
    eventCount: 0,
    createdAt: now,
    updatedAt: now,
    state: "queued",
  };
  const client = new DaemonClient({
    baseUrl: "http://localhost",
    token: "fixture",
    fetchImpl: async (_url, init) => {
      assert.equal(init?.redirect, "manual");
      return Response.json({
        schemaVersion: 1,
        ok: true,
        task,
        tasks: [task, task],
        removed: task,
      });
    },
  });
  const other = "task_" + "b".repeat(32);
  await assert.rejects(client.getTask(other), /different task/);
  await assert.rejects(client.cancelTask(other), /different task/);
  await assert.rejects(client.resumeTask(other), /different task/);
  await assert.rejects(client.removeTask(other), /different task/);
  await assert.rejects(client.listTasks(), /Duplicate/);
});

it("interrupts a stalled transport read and releases its reader", async () => {
  let canceled = false;
  const response = new Response(
    new ReadableStream({
      cancel() {
        canceled = true;
      },
    }),
    { headers: { "Content-Type": "text/event-stream" } },
  );
  await assert.rejects(
    readDaemonFrames(response, id, { idleMs: 20 }).next(),
    DaemonStreamInterrupted,
  );
  assert.equal(canceled, true);
  assert.equal(response.body?.locked, false);
});

it("redacts registered values before JSON escaping and replay", () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-event-encoding-"));
  const value = 'fixture"quoted\nvalue';
  registerSecretForRedaction(value);
  try {
    const store = new DaemonStore(root);
    store.initialize();
    const task = store.createTask(input(root));
    store.appendEvent(task.id, "progress", { nested: [value, "ordinary"] });
    assert.deepEqual(store.readEvents(task.id).events[0].payload, {
      nested: ["***REDACTED***", "ordinary"],
    });
  } finally {
    unregisterSecretForRedaction(value);
    rmSync(root, { recursive: true, force: true });
  }
});
