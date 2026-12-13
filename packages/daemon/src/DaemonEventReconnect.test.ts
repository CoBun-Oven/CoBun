import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DaemonClient } from "./DaemonClient.js";
import { DaemonStore } from "./DaemonStore.js";
import { DaemonServer } from "./DaemonServer.js";
import { DaemonTokenStore } from "./DaemonTokenStore.js";
import { expect, it } from "../../../scripts/testing/support.mjs";

it("reconnects a broken HTTP stream from the last consumed event and serves Last-Event-ID", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-reconnect-"));
  const store = new DaemonStore(join(cwd, "state"));
  store.initialize();
  const task = store.createTask({
    cwd,
    prompt: "events",
    options: { fullAccess: false, fullAccessConfirmed: false },
  });
  const first = store.appendEvent(task.id, "progress", { message: "第一条" })!;
  store.appendEvent(task.id, "progress", { message: "第二条" });
  store.cancelTask(task.id);
  const server = new DaemonServer({
    store,
    allowedRoots: [cwd],
    tokenStore: new DaemonTokenStore(join(cwd, "token")),
    runner: {
      async run() {
        throw Error("Terminal task ran again.");
      },
    },
  });
  let disconnect: (() => void) | undefined;
  const broken = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream", "X-CoBun-Event-End": "1" });
    res.write(
      `id: 1\nevent: progress\ndata: ${
        JSON.stringify(first)
      }\n\nid: 2\nevent: progress\ndata: {"payload":`,
    );
    disconnect = () => res.destroy();
  });
  try {
    const { port } = await server.start();
    broken.listen(0, "127.0.0.1");
    await once(broken, "listening");
    const address = broken.address();
    if (!address || typeof address === "string") throw Error("Missing test port");
    const cursors: string[] = [];
    const baseUrl = "http://127.0.0.1:" + port;
    const client = new DaemonClient({
      baseUrl,
      token: server.getToken(),
      fetchImpl: (input, init) => {
        const url = new URL(String(input));
        cursors.push(url.searchParams.get("after")!);
        if (cursors.length === 1) url.port = String(address.port);
        return fetch(url, init);
      },
    });
    const delivered: number[] = [];
    await client.followEvents(task.id, async event => {
      if (!("sequence" in event)) throw Error("Unexpected resync");
      delivered.push(event.sequence);
      if (event.sequence === 1) {
        disconnect!();
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    }, { signal: AbortSignal.timeout(6000) });
    expect(cursors).toEqual(["0", "1"]);
    expect(delivered).toEqual([1, 2, 3]);
    const response = await fetch(
      baseUrl + "/v1/tasks/" + task.id + "/events?after=0&follow=false",
      { headers: { Authorization: "Bearer " + server.getToken(), "Last-Event-ID": "2" } },
    );
    const ids = (await response.text()).match(/^id: \d+$/gm);
    expect(ids).toEqual(["id: 3"]);
  } finally {
    broken.closeAllConnections();
    await new Promise<void>(resolve => broken.close(() => resolve()));
    await server.stop();
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("bounds reconnect attempts and preserves caller errors and cancellation", async () => {
  const id = "task_" + "a".repeat(32);
  let requests = 0;
  let body = "";
  const client = new DaemonClient({
    baseUrl: "http://localhost",
    token: "x".repeat(64),
    fetchImpl: async () => {
      requests++;
      return new Response(body, {
        headers: { "X-CoBun-Event-End": "1", "Content-Type": "text/event-stream" },
      });
    },
  });
  await expect(client.followEvents(id, () => {})).rejects.toThrow(/closed before/);
  expect(requests).toBe(4);
  body = "data: "
    + JSON.stringify({
      schemaVersion: 1,
      taskId: id,
      sequence: 1,
      timestamp: new Date().toISOString(),
      type: "progress",
      payload: {},
    }) + "\n\n";
  await expect(client.followEvents(id, () => {
    throw Error("consumer failed");
  })).rejects.toThrow("consumer failed");
  expect(requests).toBe(5);
  body = "";
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 20);
  await expect(client.followEvents(id, () => {}, { signal: controller.signal })).rejects.toThrow();
  expect(requests).toBe(6);
  await expect(client.readEvents(id)).rejects.toThrow(/page was complete/);
});

it("signals a sequence gap and rejects events from a different task", async () => {
  const id = "task_" + "a".repeat(32);
  let taskId = id;
  const client = new DaemonClient({
    baseUrl: "http://localhost",
    token: "x".repeat(64),
    fetchImpl: async () =>
      new Response(
        "data: "
          + JSON.stringify({
            schemaVersion: 1,
            taskId,
            sequence: 2,
            timestamp: new Date().toISOString(),
            type: "progress",
          }) + "\n\n",
        { headers: { "Content-Type": "text/event-stream" } },
      ),
  });
  const events: string[] = [];
  await client.followEvents(id, event => {
    events.push(event.type);
  });
  expect(events).toEqual(["resync_required"]);
  expect(await client.readEvents(id)).toMatchObject({ events: [], resyncRequired: true });
  taskId = "task_" + "b".repeat(32);
  await expect(client.followEvents(id, () => {})).rejects.toThrow("different task");
});
