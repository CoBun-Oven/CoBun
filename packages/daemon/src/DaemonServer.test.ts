import {
  afterEach,
  describe,
  expect,
  it,
  mockTools as vi,
} from "../../../scripts/testing/support.mjs";
import { mkdirSync, mkdtempSync, rmSync } from "fs";
import { request, type IncomingMessage } from "node:http";
import { tmpdir } from "os";
import { join } from "path";
import { tryAcquireLocalWriterLock } from "@cobun-oven/shared";
import { DaemonClient } from "./DaemonClient.js";
import { DaemonServer } from "./DaemonServer.js";
import { DaemonStore } from "./DaemonStore.js";
import { DaemonTokenStore } from "./DaemonTokenStore.js";
import { DaemonAuditLog } from "./DaemonAudit.js";
import type { DaemonTaskRunner } from "./DaemonServer.js";

const taskOptions = { fullAccess: false, fullAccessConfirmed: false };

function observeRequest(root: string) {
  const auditLog = new DaemonAuditLog(join(root, "audit.jsonl"), root);
  let markAdmitted!: () => void;
  const admitted = new Promise<void>(resolve => {
    markAdmitted = resolve;
  });
  const append = auditLog.append.bind(auditLog);
  auditLog.append = input => {
    const result = append(input);
    if (input.action === "request") markAdmitted();
    return result;
  };
  return { auditLog, admitted };
}

describe("DaemonServer", () => {
  const roots: string[] = [];
  let server: DaemonServer | undefined;

  afterEach(async () => {
    await server?.stop();
    server = undefined;
    for (const root of roots.splice(0))
      rmSync(root, { recursive: true, force: true });
  });

  it("binds a legacy cancel to the attempt observed before its HTTP body finishes", async () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-daemon-delayed-control-"));
    roots.push(root);
    const directory = join(root, "state");
    const store = new DaemonStore(directory);
    const { auditLog, admitted } = observeRequest(root);
    server = new DaemonServer({
      store,
      auditLog,
      tokenStore: new DaemonTokenStore(join(root, "token")),
      allowedRoots: [root],
      runner: {
        async run() {
          return { state: "failed" };
        },
      },
    });
    const address = await server.start();
    const other = new DaemonStore(directory);
    other.initialize();
    const task = other.createTask({
      cwd: root,
      prompt: "run",
      options: { fullAccess: false, fullAccessConfirmed: false },
    });
    other.cancelTask(task.id);
    const delayed = request({
      host: address.host,
      port: address.port,
      path: `/v1/tasks/${task.id}/cancel`,
      method: "POST",
      headers: { Authorization: `Bearer ${server.getToken()}` },
    });
    const received = new Promise<number | undefined>((resolve, reject) => {
      delayed.once("error", reject);
      delayed.once("response", (response: IncomingMessage) => {
        response.resume();
        resolve(response.statusCode);
      });
    });
    try {
      delayed.write("{");
      await Promise.race([admitted, received]);
      other.resumeTask(task.id, 1);
      delayed.end("}");
      expect(await received).toBe(409);
      expect(other.getTask(task.id)?.state).not.toBe("canceled");
    } finally {
      delayed.destroy();
    }
  });

  it("requires bearer auth and executes a durable task through the control plane", async () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-daemon-server-"));
    const workspace = mkdtempSync(
      join(tmpdir(), "cobun-daemon-server-workspace-"),
    );
    roots.push(root, workspace);
    const runner: DaemonTaskRunner = {
      async run(task, emit, signal) {
        emit("agent_started", { promptLength: task.prompt.length });
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 10);
          signal.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true },
          );
        });
        return signal.aborted
          ? { state: "aborted", error: "cancelled" }
          : { state: "completed", exitCode: 0 };
      },
    };
    server = new DaemonServer({
      store: new DaemonStore(join(root, "state")),
      tokenStore: new DaemonTokenStore(join(root, "token")),
      runner,
      allowedRoots: [workspace],
      auditLog: new DaemonAuditLog("audit/events.jsonl", root),
      requireAudit: true,
      port: 0,
    });
    const address = await server.start();
    const base = `${address.protocol}://${address.host}:${address.port}`;
    const unauthorized = await fetch(`${base}/v1/health`);
    expect(unauthorized.status).toBe(401);

    const headers = {
      Authorization: `Bearer ${server.getToken()}`,
      "Content-Type": "application/json",
    };
    const started = await fetch(`${base}/v1/tasks`, {
      method: "POST",
      headers,
      body: JSON.stringify({ cwd: workspace, prompt: "hello", options: {} }),
    });
    expect(started.status).toBe(202);
    const startedBody = (await started.json()) as { task: { id: string } };
    const taskId = startedBody.task.id;

    await new Promise((resolve) => setTimeout(resolve, 50));
    const inspected = await fetch(`${base}/v1/tasks/${taskId}`, { headers });
    expect(inspected.status).toBe(200);
    const inspectedBody = (await inspected.json()) as {
      task: { state: string; eventCount: number; owner?: { leaseId?: string } };
    };
    expect(inspectedBody.task).toMatchObject({
      state: "completed",
      eventCount: 2,
    });
    expect(inspectedBody.task.owner?.leaseId).toBeUndefined();

    const replay = await fetch(`${base}/v1/tasks/${taskId}/events?after=0`, {
      headers,
    });
    expect(replay.status).toBe(200);
    expect(await replay.text()).toContain("agent_started");
    const audit = await fetch(`${base}/v1/audit?limit=20`, { headers });
    expect(audit.status).toBe(200);
    expect((await audit.json()).verification.valid).toBe(true);
  });

  it("replays a lost submission receipt across concurrent retries, cancellation and host restart", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "cobun-daemon-retry-"));
    roots.push(workspace);
    const alice = "a".repeat(48), bob = "b".repeat(48);
    let executions = 0;
    const open = async () => {
      server = new DaemonServer({
        store: new DaemonStore(join(workspace, "state")),
        tokenStore: new DaemonTokenStore(join(workspace, "token")),
        allowedRoots: [workspace],
        port: 0,
        principals: [alice, bob].map((token, i) => ({ id: "user-" + i, token, scopes: ["admin"] })),
        runner: {
          async run(_task, _emit, signal) {
            executions++;
            await new Promise<void>(resolve =>
              signal.addEventListener("abort", () => resolve(), { once: true })
            );
            return { state: "aborted" };
          },
        },
      });
      const address = await server.start();
      return address.protocol + "://" + address.host + ":" + address.port;
    };
    let baseUrl = await open();
    const input = {
      cwd: workspace,
      prompt: "one task",
      idempotencyKey: "retry-001",
      options: { fullAccess: false, fullAccessConfirmed: false },
    };
    const post = (token: string, body: unknown) => fetch(baseUrl + "/v1/tasks", {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const first = await post(alice, input);
    expect(first.status).toBe(202);
    await first.body?.cancel(); // Retry without reading the assigned task ID.
    const client = new DaemonClient({ baseUrl, token: alice });
    const [left, right] = await Promise.all([client.startTask(input), client.startTask(input)]);
    expect(left.id).toBe(right.id);
    expect(executions).toBe(1);
    expect((await post(alice, { ...input, options: { model: "other" } })).status).toBe(409);
    expect((await client.cancelTask(left.id)).state).toBe("canceled");
    await server!.stop();
    baseUrl = await open();
    const replay = await post(alice, input);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({
      replayed: true,
      task: { id: left.id, state: "canceled", attempt: 1 },
    });
    expect(executions).toBe(1);
    const other = await post(bob, { ...input, prompt: "separate caller" });
    expect(other.status).toBe(202);
    expect((await other.json()).task.id).not.toBe(left.id);
  });

  it("rejects non-loopback listeners without TLS", () => {
    expect(
      () =>
        new DaemonServer({
          store: new DaemonStore(join(tmpdir(), "cobun-daemon-policy-state")),
          tokenStore: new DaemonTokenStore(
            join(tmpdir(), "cobun-daemon-policy-token"),
          ),
          runner: { run: async () => ({ state: "completed" }) },
          allowedRoots: [process.cwd()],
          host: "0.0.0.0",
        }),
    ).toThrow(/TLS/);
  });

  it("enforces scoped principals instead of treating every bearer as admin", async () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-daemon-rbac-"));
    const workspace = mkdtempSync(
      join(tmpdir(), "cobun-daemon-rbac-workspace-"),
    );
    roots.push(root, workspace);
    const viewer = "v".repeat(64);
    const submitter = "s".repeat(64);
    server = new DaemonServer({
      store: new DaemonStore(join(root, "state")),
      tokenStore: new DaemonTokenStore(join(root, "token")),
      allowedRoots: [workspace],
      principals: [
        { id: "viewer", token: viewer, scopes: ["read"] },
        { id: "submitter", token: submitter, scopes: ["read", "submit"] },
      ],
      runner: { run: async () => ({ state: "completed", exitCode: 0 }) },
      port: 0,
    });
    const address = await server.start();
    const base = `${address.protocol}://${address.host}:${address.port}`;
    const readHeaders = {
      Authorization: `Bearer ${viewer}`,
      "Content-Type": "application/json",
    };
    const submitHeaders = {
      Authorization: `Bearer ${submitter}`,
      "Content-Type": "application/json",
    };
    expect(
      (await fetch(`${base}/v1/health`, { headers: readHeaders })).status,
    ).toBe(200);
    expect(
      (
        await fetch(`${base}/v1/tasks`, {
          method: "POST",
          headers: readHeaders,
          body: JSON.stringify({
            cwd: workspace,
            prompt: "denied",
            options: {},
          }),
        })
      ).status,
    ).toBe(403);
    const submitted = await fetch(`${base}/v1/tasks`, {
      method: "POST",
      headers: submitHeaders,
      body: JSON.stringify({ cwd: workspace, prompt: "allowed", options: {} }),
    });
    expect(submitted.status).toBe(202);
    const taskId = ((await submitted.json()) as { task: { id: string } }).task
      .id;
    expect(
      (
        await fetch(`${base}/v1/tasks/${taskId}`, {
          method: "DELETE",
          headers: submitHeaders,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${base}/v1/shutdown`, {
          method: "POST",
          headers: submitHeaders,
          body: "{}",
        })
      ).status,
    ).toBe(403);
  });

  it("enforces workspace, replay, cancellation, and terminal removal boundaries", async () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-daemon-boundaries-"));
    const workspace = mkdtempSync(
      join(tmpdir(), "cobun-daemon-boundaries-workspace-"),
    );
    const outside = mkdtempSync(
      join(tmpdir(), "cobun-daemon-boundaries-outside-"),
    );
    roots.push(root, workspace, outside);
    server = new DaemonServer({
      store: new DaemonStore(join(root, "state")),
      tokenStore: new DaemonTokenStore(join(root, "token")),
      allowedRoots: [workspace],
      runner: {
        async run(_task, emit, signal) {
          emit("agent_started", {});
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
    const base = `${address.protocol}://${address.host}:${address.port}`;
    const headers = {
      Authorization: `Bearer ${server.getToken()}`,
      "Content-Type": "application/json",
    };

    const rejected = await fetch(`${base}/v1/tasks`, {
      method: "POST",
      headers,
      body: JSON.stringify({ cwd: outside, prompt: "reject", options: {} }),
    });
    expect(rejected.status).toBe(400);
    expect((await fetch(`${base}/v1/tasks?limit=0`, { headers })).status).toBe(
      400,
    );

    const started = await fetch(`${base}/v1/tasks`, {
      method: "POST",
      headers,
      body: JSON.stringify({ cwd: workspace, prompt: "control", options: {} }),
    });
    const taskId = ((await started.json()) as { task: { id: string } }).task.id;
    await new Promise((resolve) => setTimeout(resolve, 20));
    const replay = await fetch(
      `${base}/v1/tasks/${taskId}/events?follow=false`,
      { headers },
    );
    expect(await replay.text()).toContain("agent_started");
    expect(
      (
        await fetch(`${base}/v1/tasks/${taskId}`, {
          method: "DELETE",
          headers,
        })
      ).status,
    ).toBe(409);

    expect(
      (
        await fetch(`${base}/v1/tasks/${taskId}/cancel`, {
          method: "POST",
          headers,
          body: "{}",
        })
      ).status,
    ).toBe(202);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const canceled = await fetch(`${base}/v1/tasks/${taskId}`, { headers });
    expect((await canceled.json()).task).toMatchObject({ state: "canceled" });
    expect(
      (
        await fetch(`${base}/v1/tasks/${taskId}`, {
          method: "DELETE",
          headers,
        })
      ).status,
    ).toBe(200);
    expect(
      (await fetch(`${base}/v1/tasks/${taskId}`, { headers })).status,
    ).toBe(404);
  });

  it("does not double-finish a task when daemon shutdown aborts its runner", async () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-daemon-stop-"));
    const workspace = mkdtempSync(
      join(tmpdir(), "cobun-daemon-stop-workspace-"),
    );
    roots.push(root, workspace);
    const store = new DaemonStore(join(root, "state"));
    let cleanedUp = false;
    server = new DaemonServer({
      store,
      tokenStore: new DaemonTokenStore(join(root, "token")),
      allowedRoots: [workspace],
      runner: {
        async run(_task, _emit, signal) {
          await new Promise<void>((resolve) => {
            if (signal.aborted) return resolve();
            signal.addEventListener("abort", () => resolve(), { once: true });
          });
          await new Promise(resolve => setTimeout(resolve, 50));
          cleanedUp = true;
          return { state: "aborted", error: "shutdown" };
        },
      },
      port: 0,
    });
    const address = await server.start();
    const headers = {
      Authorization: `Bearer ${server.getToken()}`,
      "Content-Type": "application/json",
    };
    const response = await fetch(
      `${address.protocol}://${address.host}:${address.port}/v1/tasks`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          cwd: workspace,
          prompt: "shutdown",
          options: {},
        }),
      },
    );
    const taskId = ((await response.json()) as { task: { id: string } }).task
      .id;
    await new Promise((resolve) => setTimeout(resolve, 20));
    await server.stop();
    expect(cleanedUp).toBe(true);
    expect(store.getTask(taskId)).toMatchObject({
      state: "aborted",
      eventCount: 1,
    });
  });

  it("delivers the active task's terminal event during shutdown and keeps queued work for restart", async () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-daemon-drain-followers-"));
    roots.push(root);
    const store = new DaemonStore(join(root, "state"));
    const tokenStore = new DaemonTokenStore(join(root, "token"));
    const started: string[] = [];
    server = new DaemonServer({
      store,
      tokenStore,
      allowedRoots: [root],
      maxConcurrentTasks: 1,
      runner: {
        async run(task, emit, signal) {
          started.push(task.id);
          emit("started");
          await new Promise<void>(resolve =>
            signal.addEventListener("abort", () => resolve(), { once: true })
          );
          return { state: "aborted", error: "shutdown" };
        },
      },
    });
    const address = await server.start();
    const client = new DaemonClient({
      baseUrl: `http://${address.host}:${address.port}`,
      token: server.getToken(),
    });
    const active = await client.startTask({ cwd: root, prompt: "active", options: taskOptions });
    const queued = await client.startTask({ cwd: root, prompt: "queued", options: taskOptions });
    const events: string[] = [];
    let markFollowing!: () => void;
    const following = new Promise<void>(resolve => {
      markFollowing = resolve;
    });
    const stream = client.followEvents(active.id, event => {
      events.push(event.type);
      if (event.type === "started") markFollowing();
    });
    await following;
    await Promise.all([server.stop(), server.stop(), stream]);
    expect(events).toEqual(["started", "daemon_task_terminal"]);
    expect(store.getTask(active.id)).toMatchObject({ state: "aborted" });
    expect(store.getTask(queued.id)).toMatchObject({ state: "queued" });
    expect(started).toEqual([active.id]);

    server = new DaemonServer({
      store,
      tokenStore,
      allowedRoots: [root],
      runner: {
        async run(task) {
          started.push(task.id);
          return { state: "completed" };
        },
      },
    });
    await server.start();
    await vi.waitFor(() => expect(store.getTask(queued.id)?.state).toBe("completed"));
    expect(started).toEqual([active.id, queued.id]);
  });

  it("closes a failed startup listener before dispatching existing tasks", async () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-daemon-discovery-failed-"));
    roots.push(root);
    const store = new DaemonStore(join(root, "state"));
    store.initialize();
    const queued = store.createTask({ cwd: root, prompt: "queued", options: taskOptions });
    let port = 0;
    const run = vi.fn<DaemonTaskRunner["run"]>();
    server = new DaemonServer({
      store,
      tokenStore: new DaemonTokenStore(join(root, "token")),
      allowedRoots: [root],
      runner: { run },
      onListening: address => {
        port = address.port;
        throw new Error("Discovery record unavailable.");
      },
    });
    await expect(server.start()).rejects.toThrow("Discovery record unavailable.");
    expect(port).toBeGreaterThan(0);
    expect(store.getTask(queued.id)?.state).toBe("queued");
    expect(run).not.toHaveBeenCalled();
    await expect(fetch(`http://127.0.0.1:${port}/v1/health`)).rejects.toThrow();
  });

  it("does not apply a control request whose authentication finishes after shutdown", async () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-daemon-late-auth-"));
    roots.push(root);
    const store = new DaemonStore(join(root, "state"));
    store.initialize();
    const task = store.createTask({ cwd: root, prompt: "preserve", options: taskOptions });
    store.cancelTask(task.id);
    let enteredAuth!: () => void;
    const entered = new Promise<void>(resolve => {
      enteredAuth = resolve;
    });
    let finishAuth!: () => void;
    const released = new Promise<void>(resolve => {
      finishAuth = resolve;
    });
    server = new DaemonServer({
      store,
      tokenStore: new DaemonTokenStore(join(root, "token")),
      allowedRoots: [root],
      runner: { run: vi.fn<DaemonTaskRunner["run"]>() },
      authenticators: [{
        id: "delayed-authentication",
        async authenticate() {
          enteredAuth();
          await released;
          return { id: "delayed-admin", scopes: ["admin"], authMethod: "jwt" };
        },
      }],
    });
    const address = await server.start();
    const deleting = fetch(
      `http://${address.host}:${address.port}/v1/tasks/${task.id}`,
      { method: "DELETE", headers: { Authorization: "Bearer delayed" } },
    ).catch(() => undefined);
    try {
      await entered;
      await server.stop();
      expect(await deleting).toBeUndefined();
    } finally {
      finishAuth();
    }
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(store.getTask(task.id)?.state).toBe("canceled");
  }, 6_000);

  it.each([true, false])(
    "dispatches a peer's committed task within its workspace scope, watcher %s",
    async watching => {
      const root = mkdtempSync(join(tmpdir(), "cobun-daemon-shared-queue-"));
      roots.push(root);
      const allowed = join(root, "allowed");
      const outside = join(root, "outside");
      mkdirSync(allowed);
      mkdirSync(outside);
      const directory = join(root, "state");
      const store = new DaemonStore(directory);
      if (!watching) store.watchTasks = () => undefined;
      const starts: string[] = [];
      server = new DaemonServer({
        store,
        tokenStore: new DaemonTokenStore(join(root, "token")),
        allowedRoots: [allowed],
        runner: {
          async run(task) {
            starts.push(task.id);
            return { state: "completed" };
          },
        },
      });
      await server.start();
      const peer = new DaemonStore(directory);
      peer.initialize();
      const parked = peer.createTask({ cwd: outside, prompt: "outside", options: taskOptions });
      const ready = peer.createTask({ cwd: allowed, prompt: "inside", options: taskOptions });
      await vi.waitFor(() => expect(peer.getTask(ready.id)?.state).toBe("completed"), {
        timeout: 6_000,
      });
      expect(starts).toEqual([ready.id]);
      expect(peer.getTask(parked.id)?.state).toBe("queued");
      expect(peer.readEvents(ready.id).events.map(event => event.type)).toEqual([
        "daemon_task_terminal",
      ]);
    },
  );

  it("retries a failed scheduling pass and continues past an individual claim failure", async () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-daemon-dispatch-retry-"));
    roots.push(root);
    const directory = join(root, "state");
    const peer = new DaemonStore(directory);
    peer.initialize();
    const first = peer.createTask({ cwd: root, prompt: "first", options: taskOptions });
    const second = peer.createTask({ cwd: root, prompt: "second", options: taskOptions });
    const store = new DaemonStore(directory);
    vi.spyOn(store, "listTasks").mockImplementationOnce(() => {
      throw new Error("simulated directory read interruption");
    });
    const claim = store.claimExecution.bind(store);
    let interrupted = false;
    store.claimExecution = (id, ...args) => {
      if (id === first.id && !interrupted) {
        interrupted = true;
        throw new Error("simulated claim write interruption");
      }
      return claim(id, ...args);
    };
    const starts: string[] = [];
    server = new DaemonServer({
      store,
      tokenStore: new DaemonTokenStore(join(root, "token")),
      allowedRoots: [root],
      runner: {
        async run(task) {
          starts.push(task.id);
          return { state: "completed" };
        },
      },
    });
    await server.start();
    await vi.waitFor(() => {
      expect(peer.getTask(first.id)?.state).toBe("completed");
      expect(peer.getTask(second.id)?.state).toBe("completed");
    }, { timeout: 4_000 });
    expect(interrupted).toBe(true);
    expect(starts).toEqual([second.id, first.id]);
  });

  it.each([true, false])(
    "preserves completion through a terminal write interruption, shutdown %s",
    async stopping => {
      const root = mkdtempSync(join(tmpdir(), "cobun-daemon-terminal-retry-"));
      roots.push(root);
      const store = new DaemonStore(join(root, "state"));
      let markInterrupted!: () => void;
      const interrupted = new Promise<void>(resolve => {
        markInterrupted = resolve;
      });
      vi.spyOn(store, "finishTask").mockImplementationOnce(() => {
        markInterrupted();
        throw new Error("simulated terminal write interruption");
      });
      let executions = 0;
      server = new DaemonServer({
        store,
        tokenStore: new DaemonTokenStore(join(root, "token")),
        allowedRoots: [root],
        runner: {
          async run() {
            executions++;
            return { state: "completed", exitCode: 0 };
          },
        },
      });
      await server.start();
      const task = store.createTask({ cwd: root, prompt: "complete", options: taskOptions });
      await interrupted;
      expect(store.getTask(task.id)?.state).toBe("running");
      if (stopping) await server.stop();
      await vi.waitFor(() => {
        expect(store.getTask(task.id)).toMatchObject({ state: "completed", exitCode: 0 });
      }, { timeout: 3_000 });
      expect(executions).toBe(1);
      expect(store.readEvents(task.id).events.map(event => event.payload.state)).toEqual([
        "completed",
      ]);
    },
  );

  it("bounds shutdown of an unfinished task submission", async () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-daemon-stop-request-"));
    roots.push(root);
    const store = new DaemonStore(join(root, "state"));
    const { auditLog, admitted } = observeRequest(root);
    server = new DaemonServer({
      store,
      auditLog,
      tokenStore: new DaemonTokenStore(join(root, "token")),
      allowedRoots: [root],
      runner: {
        async run() {
          return { state: "completed" };
        },
      },
    });
    const address = await server.start();
    const partial = request({
      host: address.host,
      port: address.port,
      path: "/v1/tasks",
      method: "POST",
      headers: { Authorization: `Bearer ${server.getToken()}`, "Content-Type": "application/json" },
    });
    partial.on("error", () => undefined);
    const closed = new Promise<void>(resolve => partial.once("close", resolve));
    partial.write("{");
    try {
      await admitted;
      await server.stop();
      await closed;
      expect(store.listTasks()).toEqual([]);
    } finally {
      partial.destroy();
    }
  }, 5_000);

  it("returns a retryable response when an idempotent submission meets writer contention", async () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-daemon-storage-503-"));
    roots.push(root);
    const directory = join(root, "state");
    const store = new DaemonStore(directory);
    let executions = 0;
    server = new DaemonServer({
      store,
      tokenStore: new DaemonTokenStore(join(root, "token")),
      allowedRoots: [root],
      runner: {
        async run() {
          executions++;
          return { state: "completed" };
        },
      },
    });
    const address = await server.start();
    const token = server.getToken();
    const submit = () => fetch(`http://${address.host}:${address.port}/v1/tasks`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        cwd: root,
        prompt: "retry",
        options: {},
        idempotencyKey: "lock-retry",
      }),
    });
    const release = tryAcquireLocalWriterLock(join(directory, "tasks", "transitions.sqlite"));
    if (!release) throw Error("Fixture did not acquire the daemon transition lock.");
    try {
      const busy = await submit();
      expect(busy.status).toBe(503);
      expect((await busy.json()).error.message).toContain("temporarily busy");
    } finally {
      release();
    }
    const admitted = await submit();
    expect(admitted.status).toBe(202);
    const { task } = await admitted.json();
    await vi.waitFor(() => expect(store.getTask(task.id)?.state).toBe("completed"));
    expect(store.listTasks()).toHaveLength(1);
    expect(executions).toBe(1);
  });
});
