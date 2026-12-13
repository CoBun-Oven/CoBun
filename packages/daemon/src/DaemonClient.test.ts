import { afterEach, describe, expect, it } from "../../../scripts/testing/support.mjs";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { DaemonClient } from "./DaemonClient.js";
import { DaemonServer } from "./DaemonServer.js";
import { DaemonStore } from "./DaemonStore.js";
import { DaemonTokenStore } from "./DaemonTokenStore.js";

function runnerGate() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("DaemonClient", () => {
  const roots: string[] = [];
  let server: DaemonServer | undefined;

  afterEach(async () => {
    await server?.stop();
    server = undefined;
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("queues a resumed attempt until the canceled runner settles and closes its stream immediately", async () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-daemon-attempt-"));
    roots.push(root);
    const first = runnerGate();
    const secondStarted = runnerGate();
    const second = runnerGate();
    server = new DaemonServer({
      store: new DaemonStore(join(root, "state")),
      tokenStore: new DaemonTokenStore(join(root, "token")),
      allowedRoots: [root],
      runner: {
        async run(task, emit) {
          if (task.attempt === 1) {
            await first.promise;
            emit("late_event");
          } else {
            secondStarted.resolve();
            await second.promise;
          }
          return { state: "completed" };
        },
      },
    });
    const [address, duplicate] = await Promise.all([server.start(), server.start()]);
    expect(duplicate).toEqual(address);
    const client = new DaemonClient({
      baseUrl: `http://${address.host}:${address.port}`,
      token: server.getToken(),
    });
    try {
      const task = await client.startTask({
        cwd: root,
        prompt: "run",
        options: { fullAccess: false, fullAccessConfirmed: false },
      });
      await client.cancelTask(task.id);
      const observed: string[] = [];
      await client.followEvents(task.id, event => {
        observed.push(event.type);
      });
      expect(observed).toEqual(["daemon_task_terminal"]);
      await client.resumeTask(task.id, task.attempt);
      expect((await client.getTask(task.id)).state).toBe("queued");
      first.resolve();
      await secondStarted.promise;
      expect((await client.getTask(task.id)).state).toBe("running");
      await expect(client.cancelTask(task.id, task.attempt)).rejects.toThrow(
        /attempt 1.*attempt 2/i,
      );
      expect((await client.getTask(task.id)).state).toBe("running");
      second.resolve();
      const states: unknown[] = [];
      await client.followEvents(task.id, event => {
        if ("payload" in event) states.push(event.payload.state);
      }, { limit: 1 });
      expect(states).toEqual(["canceled", "completed"]);
      expect((await client.getTask(task.id)).eventCount).toBe(2);
    } finally {
      first.resolve();
      second.resolve();
    }
  });

  it("records a transient event failure and resumes journal delivery on the next attempt", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-event-failure-"));
    roots.push(cwd);
    const store = new DaemonStore(join(cwd, "state"));
    const append = store.appendEvent.bind(store);
    let fail = true;
    store.appendEvent = (...args) => {
      if (fail) {
        fail = false;
        throw Error("temporary write error");
      }
      return append(...args);
    };
    server = new DaemonServer({
      store,
      tokenStore: new DaemonTokenStore(join(cwd, "token")),
      allowedRoots: [cwd],
      runner: {
        async run(_task, emit) {
          emit("progress");
          return { state: "completed" };
        },
      },
    });
    const { port } = await server.start();
    const client = new DaemonClient({
      baseUrl: "http://127.0.0.1:" + port,
      token: server.getToken(),
    });
    const task = await client.startTask({
      cwd,
      prompt: "test",
      options: { fullAccess: false, fullAccessConfirmed: false },
    });
    await client.followEvents(task.id, () => {});
    expect(await client.getTask(task.id)).toMatchObject({ state: "failed", eventCount: 1 });
    expect((await client.readEvents(task.id)).events[0]?.payload).toMatchObject({
      state: "failed",
      eventWriteFailed: true,
    });
    await client.resumeTask(task.id);
    const observed: string[] = [];
    await client.followEvents(task.id, event => {
      observed.push(event.type);
    }, { after: 1 });
    expect(observed).toEqual(["progress", "daemon_task_terminal"]);
    expect(await client.getTask(task.id)).toMatchObject({ state: "completed", eventCount: 3 });
  });

  it("decodes CRLF event boundaries split across network chunks", async () => {
    const id = "task_" + "a".repeat(32);
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const sequence of [1, 2]) {
          const event = {
            schemaVersion: 1,
            taskId: id,
            sequence,
            timestamp: new Date().toISOString(),
            type: "started",
            payload: {},
          };
          for (const chunk of [
            "event: started\r",
            "\ndata: " + JSON.stringify(event) + "\r",
            "\n\r",
            "\n",
          ]) controller.enqueue(encoder.encode(chunk));
        }
        controller.close();
      },
    });
    const client = new DaemonClient({
      baseUrl: "http://localhost:1234",
      token: "x".repeat(64),
      fetchImpl: async () =>
        new Response(stream, { headers: { "Content-Type": "text/event-stream" } }),
    });
    const received: number[] = [];
    await client.followEvents(id, event => {
      if ("sequence" in event) received.push(event.sequence);
    });
    expect(received).toEqual([1, 2]);
  });

  it("shares typed health, task, replay, follow, cancellation, and removal semantics", async () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-daemon-client-"));
    const workspace = mkdtempSync(
      join(tmpdir(), "cobun-daemon-client-workspace-"),
    );
    roots.push(root, workspace);
    server = new DaemonServer({
      store: new DaemonStore(join(root, "state")),
      tokenStore: new DaemonTokenStore(join(root, "token")),
      allowedRoots: [workspace],
      runner: {
        async run(_task, emit, signal) {
          emit("agent_started", { source: "client-test" });
          await new Promise<void>((resolve) => {
            if (signal.aborted) return resolve();
            signal.addEventListener("abort", () => resolve(), { once: true });
          });
          return { state: "aborted" };
        },
      },
      port: 0,
    });
    const address = await server.start();
    const client = new DaemonClient({
      baseUrl: `${address.protocol}://${address.host}:${address.port}`,
      token: server.getToken(),
    });
    expect((await client.health()).activeTasks).toBe(0);
    const task = await client.startTask({
      cwd: workspace,
      prompt: "client control",
      options: { fullAccess: false, fullAccessConfirmed: false },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await client.getTask(task.id)).state).toBe("running");
    expect((await client.listTasks()).map((item) => item.id)).toContain(
      task.id,
    );
    expect((await client.readEvents(task.id)).events[0]?.type).toBe(
      "agent_started",
    );

    const followed: string[] = [];
    const follow = client.followEvents(task.id, (event) => {
      if ("type" in event) followed.push(event.type);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    await client.cancelTask(task.id);
    await follow;
    expect(followed).toContain("daemon_task_terminal");
    expect((await client.getTask(task.id)).state).toBe("canceled");
    expect((await client.removeTask(task.id)).id).toBe(task.id);
    await expect(client.getTask(task.id)).rejects.toThrow(/not_found/);
    await expect(client.readEvents(task.id)).rejects.toThrow(/not_found/);
    await expect(client.readEvents(task.id, { after: -1 })).rejects.toThrow();
    await expect(
      new DaemonClient({
        baseUrl: `${address.protocol}://${address.host}:${address.port}`,
        token: "wrong-token",
      }).health(),
    ).rejects.toThrow(/unauthorized/);
  });
});
