import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, mockTools as vi } from "../../../scripts/testing/support.mjs";
import { DaemonClient, DaemonSubmissionUnconfirmed } from "./DaemonClient.js";
import { DaemonServer } from "./DaemonServer.js";
import { DaemonStore } from "./DaemonStore.js";
import { DaemonTokenStore } from "./DaemonTokenStore.js";
import type { DaemonStartTask, DaemonTaskRecord } from "./DaemonProtocol.js";

const taskOptions: DaemonStartTask["options"] = { fullAccess: false, fullAccessConfirmed: false };

async function withDaemon<T>(
  run: (fixture: {
    cwd: string;
    store: DaemonStore;
    client: (fetchImpl?: typeof fetch, anotherPrincipal?: boolean) => DaemonClient;
    executions: string[];
  }) => Promise<T>,
): Promise<T> {
  const root = mkdtempSync(join(tmpdir(), "cobun-daemon-submission-recovery-"));
  const cwd = join(root, "workspace");
  mkdirSync(cwd);
  const store = new DaemonStore(join(root, "state"));
  const owner = "a".repeat(40);
  const other = "b".repeat(40);
  const executions: string[] = [];
  const server = new DaemonServer({
    store,
    tokenStore: new DaemonTokenStore(join(root, "token")),
    allowedRoots: [cwd],
    principals: [
      { id: "owner", token: owner, scopes: ["admin"] },
      { id: "other", token: other, scopes: ["submit"] },
    ],
    runner: {
      async run(task) {
        executions.push(task.id);
        return { state: "completed" };
      },
    },
  });
  try {
    const address = await server.start();
    return await run({
      cwd,
      store,
      executions,
      client: (fetchImpl, anotherPrincipal) => new DaemonClient({
        baseUrl: `http://${address.host}:${address.port}`,
        token: anotherPrincipal ? other : owner,
        fetchImpl,
      }),
    });
  } finally {
    await server.stop();
    rmSync(root, { recursive: true, force: true });
  }
}

it("reconciles a committed admission after a busy response and a truncated receipt", async () => {
  await withDaemon(async ({ cwd, store, client, executions }) => {
    const submissions: string[] = [];
    let lookups = 0;
    const caller = client(async (url, init) => {
      if (String(url).endsWith("/v1/task-receipts")) lookups++;
      if (!String(url).endsWith("/v1/tasks")) return fetch(url, init);
      submissions.push(new Headers(init?.headers).get("idempotency-key") ?? "");
      if (submissions.length === 1) {
        return Response.json(
          {
            schemaVersion: 1,
            ok: false,
            error: { code: "storage_busy", message: "Storage busy." },
          },
          { status: 503 },
        );
      }
      const response = await fetch(url, init);
      if (submissions.length !== 2) return response;
      expect(response.status).toBe(202);
      await response.text();
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new TypeError("Receipt connection was interrupted."));
          },
        }),
        { status: response.status },
      );
    });

    const input = { cwd, prompt: "one admission", options: taskOptions };
    const recovered = await caller.submitTask(input);
    expect(recovered.replayed).toBe(true);
    expect(submissions[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(submissions).toEqual([submissions[0], submissions[0]]);
    expect(lookups).toBe(1);
    expect(store.listTasks().map(task => task.id)).toEqual([recovered.task.id]);
    await vi.waitFor(() => expect(store.getTask(recovered.task.id)?.state).toBe("completed"));
    expect(executions).toEqual([recovered.task.id]);
    const intentionallyNew = await caller.submitTask(input);
    expect(submissions[2]).not.toBe(submissions[0]);
    expect(intentionallyNew.task.id).not.toBe(recovered.task.id);
  });
});

it("probes the receipt after an uncertain response even if it has already been removed", async () => {
  await withDaemon(async ({ cwd, store, client, executions }) => {
    let submits = 0;
    const caller = client(async (url, init) => {
      const response = await fetch(url, init);
      if (!String(url).endsWith("/v1/tasks")) return response;
      submits++;
      const receipt = await response.json();
      await vi.waitFor(() => expect(store.getTask(receipt.task.id)?.state).toBe("completed"));
      store.removeTask(receipt.task.id);
      throw new TypeError("Response lost after the task was removed.");
    });
    await expect(caller.submitTask({
      cwd,
      prompt: "retired submission",
      options: taskOptions,
      idempotencyKey: "fixture-retired",
    })).rejects.toMatchObject({ idempotencyKey: "fixture-retired" });
    expect(submits).toBe(1);
    expect(store.listTasks()).toEqual([]);
    expect(executions).toHaveLength(1);
  });
});

it("can observe a committed receipt after the first recovery lookup missed it", async () => {
  await withDaemon(async ({ cwd, store, client }) => {
    let lookupCount = 0;
    let pending: (() => Promise<void>) | undefined;
    const caller = client(async (url, init) => {
      if (String(url).endsWith("/v1/tasks")) {
        expect(pending).toBeUndefined();
        pending = async () => {
          const original = await fetch(url, init);
          expect(original.status).toBe(202);
          await original.text();
        };
        throw new TypeError("Response lost while the request was still in progress.");
      }
      const response = await fetch(url, init);
      if (++lookupCount === 1) {
        expect(response.status).toBe(404);
        await pending?.();
      }
      return response;
    });
    const result = await caller.submitTask({
      cwd,
      prompt: "delayed admission",
      options: taskOptions,
    });
    expect(lookupCount).toBe(2);
    expect(result.replayed).toBe(true);
    expect(store.listTasks().map(task => task.id)).toEqual([result.task.id]);
  });
});

it("recovers admission when storage reports an error after writing the durable record", async () => {
  await withDaemon(async ({ cwd, store, client, executions }) => {
    const persistence = store as unknown as { writeRecord(task: DaemonTaskRecord): void };
    const write = persistence.writeRecord.bind(store);
    persistence.writeRecord = task => {
      write(task);
      if (task.state === "queued") throw new Error("Injected persistence failure after commit.");
    };
    const submits: number[] = [];
    const result = await client(async (url, init) => {
      const response = await fetch(url, init);
      if (String(url).endsWith("/v1/tasks")) submits.push(response.status);
      return response;
    }).submitTask({ cwd, prompt: "post-commit write failure", options: taskOptions });
    expect(submits).toEqual([503]);
    expect(result.replayed).toBe(true);
    await vi.waitFor(() => expect(store.getTask(result.task.id)?.state).toBe("completed"));
    expect(executions).toEqual([result.task.id]);
  });
});

it("limits receipt lookup to the admitting identity and matching original input", async () => {
  await withDaemon(async ({ cwd, store, client }) => {
    const input = {
      cwd,
      prompt: "binding fixture",
      options: taskOptions,
      idempotencyKey: "fixture-binding",
    };
    const owner = client();
    const { task } = await owner.submitTask(input);
    await expect(client(undefined, true).lookupSubmission(input)).rejects.toMatchObject({
      status: 404,
    });
    await expect(owner.lookupSubmission({ ...input, prompt: "changed" })).rejects.toMatchObject({
      status: 409,
    });
    await vi.waitFor(() => expect(store.getTask(task.id)?.state).toBe("completed"));
    rmSync(cwd, { recursive: true });
    expect((await owner.lookupSubmission(input)).task).toMatchObject({
      id: task.id,
      state: "completed",
    });
    expect(store.listTasks()).toHaveLength(1);
  });
});

it("rejects different header and body keys before any task is admitted", async () => {
  await withDaemon(async ({ cwd, store, client }) => {
    const paths: string[] = [];
    const caller = client((url, init) => {
      paths.push(new URL(String(url)).pathname);
      const headers = new Headers(init?.headers);
      headers.set("Idempotency-Key", "different-header");
      return fetch(url, { ...init, headers });
    });
    await expect(caller.submitTask({
      cwd,
      prompt: "mismatch",
      options: taskOptions,
      idempotencyKey: "original-body",
    })).rejects.toMatchObject({
      status: 409,
      response: { error: { code: "submission_key_mismatch" } },
    });
    expect(paths).toEqual(["/v1/tasks"]);
    expect(store.listTasks()).toEqual([]);
  });
});

it("returns the recovery key when a caller stops waiting for an in-flight submission", async () => {
  const controller = new AbortController();
  const paths: string[] = [];
  const caller = new DaemonClient({
    baseUrl: "http://localhost:1234",
    token: "fixture",
    fetchImpl: async url => {
      paths.push(new URL(String(url)).pathname);
      controller.abort();
      throw controller.signal.reason;
    },
  });
  await expect(caller.submitTask({
    cwd: "/workspace",
    prompt: "stop waiting",
    options: taskOptions,
    idempotencyKey: "caller-key",
  }, controller.signal)).rejects.toMatchObject({ idempotencyKey: "caller-key" });
  expect(paths).toEqual(["/v1/tasks"]);
});

it("keeps the legacy unkeyed body and avoids resending a generic proxy failure", async () => {
  const paths: string[] = [];
  const caller = new DaemonClient({
    baseUrl: "http://localhost:1234",
    token: "fixture",
    fetchImpl: async (url, init) => {
      paths.push(new URL(String(url)).pathname);
      if (String(url).endsWith("/v1/tasks")) {
        expect(JSON.parse(String(init?.body))).not.toHaveProperty("idempotencyKey");
        return new Response("Proxy failed", { status: 503 });
      }
      return Response.json(
        {
          schemaVersion: 1,
          ok: false,
          error: { code: "not_found", message: "Unknown daemon endpoint." },
        },
        { status: 404 },
      );
    },
  });
  await expect(caller.submitTask({ cwd: "/workspace", prompt: "run", options: taskOptions }))
    .rejects.toBeInstanceOf(DaemonSubmissionUnconfirmed);
  expect(paths).toEqual(["/v1/tasks", "/v1/task-receipts"]);
});

it("keeps a redirected receipt lookup on the read-only route", async () => {
  const paths: string[] = [];
  const gateway = createServer((request, response) => {
    paths.push(request.url ?? "");
    request.resume();
    if (request.url === "/v1/task-receipts") {
      response.writeHead(307, { Location: "/v1/tasks" }).end();
    } else {
      response.writeHead(502).end("Upstream unavailable");
    }
  });
  try {
    gateway.listen(0, "127.0.0.1");
    await once(gateway, "listening");
    const address = gateway.address();
    if (!address || typeof address === "string")
      throw new Error("Test gateway address is missing.");
    const caller = new DaemonClient({
      baseUrl: `http://127.0.0.1:${address.port}`,
      token: "fixture",
    });
    await expect(caller.submitTask({ cwd: "/workspace", prompt: "check", options: taskOptions }))
      .rejects.toBeInstanceOf(DaemonSubmissionUnconfirmed);
    expect(paths).toEqual(["/v1/tasks", "/v1/task-receipts"]);
  } finally {
    await new Promise<void>(resolve => gateway.close(() => resolve()));
  }
});
