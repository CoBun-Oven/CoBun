import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "../../../scripts/testing/support.mjs";
import { DaemonClient } from "./DaemonClient.js";
import { DaemonServer } from "./DaemonServer.js";
import { DaemonStore } from "./DaemonStore.js";
import { DaemonTokenStore } from "./DaemonTokenStore.js";

const options = { fullAccess: false, fullAccessConfirmed: false };

async function fixture(
  run: (store: DaemonStore, client: DaemonClient, cwd: string, requests: URL[]) => Promise<void>,
  maxResponseBytes = 64 * 1024,
) {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-pages-"));
  const store = new DaemonStore(cwd);
  const server = new DaemonServer({
    store,
    tokenStore: new DaemonTokenStore(join(cwd, "token")),
    allowedRoots: [],
    runner: {
      async run() {
        throw Error("Unexpected dispatch.");
      },
    },
  });
  try {
    const address = await server.start();
    const requests: URL[] = [];
    const client = new DaemonClient({
      baseUrl: "http://127.0.0.1:" + address.port,
      token: server.getToken(),
      maxResponseBytes,
      fetchImpl: async (input, init) => {
        const url = new URL(String(input));
        requests.push(url);
        const response = await fetch(input, init);
        const bytes = await response.arrayBuffer();
        assert.ok(bytes.byteLength <= maxResponseBytes);
        if (requests.length === 1) {
          if (url.pathname.endsWith("/events")) {
            const id = url.pathname.split("/")[3];
            store.appendEvent(id, "later");
          } else {
            store.createTask({ cwd, prompt: "new arrival", options });
          }
        }
        return new Response(bytes, { headers: response.headers, status: response.status });
      },
    });
    await run(store, client, cwd, requests);
  } finally {
    await server.stop();
    rmSync(cwd, { recursive: true, force: true });
  }
}

it("lists long multilingual prompts in the original order across bounded responses despite a new arrival", async () => {
  await fixture(async (store, client, cwd, requests) => {
    for (let i = 0; i < 7; i++)
      store.createTask({ cwd, prompt: "测试".repeat(5000) + String(i), options });
    const selected = store.listTasks();
    const result = await client.listTasks(7);
    assert.deepEqual(result.map(task => task.id), selected.map(task => task.id));
    assert.deepEqual(result.map(task => task.prompt), selected.map(task => task.prompt));
    assert.equal(requests.length, 4);
    assert.ok(requests.slice(1).every(url => url.searchParams.has("ids")));
    assert.equal(store.listTasks().length, 8);
  });
});

it("pins replay to its original end while the task keeps writing and resumes with the next sequence", async () => {
  await fixture(async (store, client, cwd, requests) => {
    const task = store.createTask({ cwd, prompt: "replay", options });
    for (let i = 0; i < 5; i++)
      store.appendEvent(task.id, "progress", { text: "多".repeat(14000) });
    const page = await client.readEvents(task.id, { after: 1, limit: 10 });
    assert.equal(page.resyncRequired, false);
    assert.deepEqual(page.events.map(event => event.sequence), [2, 3, 4, 5]);
    assert.deepEqual(requests.map(url => url.searchParams.get("after")), ["1", "2", "3", "4"]);
    const next = await client.readEvents(task.id, { after: page.lastSequence });
    assert.deepEqual(next.events.map(event => event.type), ["later"]);
  });
});

it("does not loop on empty replay pages or silently accept a substituted continuation", async () => {
  const id = "task_" + "a".repeat(32);
  const other = "task_" + "b".repeat(32);
  let requests = 0;
  const client = new DaemonClient({
    baseUrl: "http://localhost",
    token: "fixture",
    fetchImpl: async input => {
      requests++;
      const url = new URL(String(input));
      if (url.pathname.endsWith("/events"))
        return new Response(": cobun-task-end\n\n", {
          headers: { "Content-Type": "text/event-stream", "X-CoBun-Event-Through": "1" },
        });
      return Response.json({
        schemaVersion: 1,
        ok: true,
        tasks: [],
        remainingIds: [url.searchParams.has("ids") ? other : id],
      });
    },
  });
  await assert.rejects(client.listTasks(), /different task selection/);
  await assert.rejects(client.readEvents(id), /did not advance/);
  assert.equal(requests, 3);
});

it("stops between pages when the caller cancels", async () => {
  const abort = new AbortController();
  let requests = 0;
  const client = new DaemonClient({
    baseUrl: "http://localhost",
    token: "fixture",
    fetchImpl: async () => {
      requests++;
      abort.abort(new Error("caller canceled"));
      return Response.json({
        schemaVersion: 1,
        ok: true,
        tasks: [],
        remainingIds: ["task_" + "a".repeat(32)],
      });
    },
  });
  await assert.rejects(client.listTasks(100, abort.signal), /caller canceled/);
  assert.equal(requests, 1);
});

it("recovers an interrupted replay frame and a lost end marker without duplicating delivery", async () => {
  const id = "task_" + "c".repeat(32);
  const frame = (sequence: number) =>
    "data: "
    + JSON.stringify({
      schemaVersion: 1,
      taskId: id,
      sequence,
      timestamp: new Date().toISOString(),
      type: "progress",
      payload: {},
    }) + "\n\n";
  const cursors: string[] = [];
  const client = new DaemonClient({
    baseUrl: "http://localhost",
    token: "fixture",
    fetchImpl: async input => {
      const after = new URL(String(input)).searchParams.get("after")!;
      cursors.push(after);
      const data = cursors.length === 1
        ? frame(1) + frame(2).slice(0, 20)
        : frame(2) + (cursors.length === 2 ? "" : ": cobun-task-end\n\n");
      return new Response(data, {
        headers: {
          "Content-Type": "text/event-stream",
          "X-CoBun-Event-Through": "2",
          "X-CoBun-Event-End": "1",
        },
      });
    },
  });
  const page = await client.readEvents(id);
  assert.deepEqual(cursors, ["0", "1", "1"]);
  assert.deepEqual(page.events.map(item => item.sequence), [1, 2]);
});

it("drains multi-megabyte replay pages on a real HTTP socket without losing the cursor", async () => {
  await fixture(async (store, client, cwd, requests) => {
    const task = store.createTask({ cwd, prompt: "large replay", options });
    const sequences = Array.from({ length: 300 }, (_, i) => i + 1);
    const payload = { text: "单".repeat(20_000) };
    const journal = sequences.map(sequence =>
      JSON.stringify({
        schemaVersion: 1,
        taskId: task.id,
        type: "progress",
        sequence,
        timestamp: task.createdAt,
        payload,
      }) + "\n"
    ).join("");
    const base = join(cwd, "tasks", task.id);
    writeFileSync(base + ".events.jsonl", journal);
    writeFileSync(
      base + ".json",
      JSON.stringify({
        ...task,
        eventCount: sequences.length,
        journalBytes: Buffer.byteLength(journal),
      }),
    );
    const page = await client.readEvents(task.id, {
      limit: 500,
      signal: AbortSignal.timeout(12_000),
    });
    assert.equal(page.resyncRequired, false);
    assert.deepEqual(page.events.map(event => event.sequence), sequences);
    assert.equal(requests.length, 2);
  }, 16 * 1024 * 1024);
});

for (const operation of ["list", "replay", "follow", "error"]) {
  it(
    "releases an interrupted " + operation + " body even if the transport ignores cancellation",
    async () => {
      const abort = new AbortController();
      let started!: () => void;
      const reading = new Promise<void>(resolve => {
        started = resolve;
      });
      let canceled = 0;
      const response = new Response(
        new ReadableStream<Uint8Array>(
          {
            pull() {
              started();
            },
            cancel() {
              canceled++;
            },
          },
          { highWaterMark: 0 },
        ),
        {
          status: operation === "error" ? 409 : 200,
          headers: {
            "Content-Type": operation === "list" || operation === "error"
              ? "application/json"
              : "text/event-stream",
          },
        },
      );
      const client = new DaemonClient({
        baseUrl: "http://localhost",
        token: "fixture",
        fetchImpl: async () => response,
      });
      const id = "task_" + "c".repeat(32);
      const { signal } = abort;
      const result = operation === "list"
        ? client.listTasks(100, signal)
        : operation === "follow"
        ? client.followEvents(id, () => assert.fail("Unexpected event."), { signal })
        : client.readEvents(id, { signal });
      await reading;
      abort.abort(new Error("caller canceled"));
      await assert.rejects(result, /caller canceled/);
      assert.equal(canceled, 1);
      assert.equal(response.body?.locked, false);
    },
  );
}
