import { DatabaseSync } from "node:sqlite";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ConfigSchema } from "@cobun-oven/config";
import { expect, it, mockTools as vi } from "../../../../../scripts/testing/support.mjs";
import { startCoBunWebUi, stopCoBunWebUi } from "./WebUiServer.js";

it("replays a submitted turn across retries, consumed uploads and a server restart", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-turn-http-"));
  let invocations = 0;
  let cancellations = 0;
  let sessionId = "sess-red-fox-123";
  let complete!: () => void;
  const work = new Promise<void>(resolve => {
    complete = resolve;
  });
  const options = {
    cwd,
    config: ConfigSchema.parse({}),
    port: 0,
    loop: { getSessionId: () => sessionId },
    async submitPrompt() {
      invocations++;
      await work;
      return { ok: true };
    },
    cancelPrompt() {
      cancellations++;
      return { ok: true };
    },
    async startTask() {
      return { ok: true };
    },
  };
  const open = async () => {
    const url = new URL((await startCoBunWebUi(options)).url);
    const headers = {
      Authorization: "Bearer " + new URLSearchParams(url.hash.slice(1)).get("token"),
    };
    return {
      get: (path: string) => fetch(url.origin + path, { headers }),
      post: (path: string, data: unknown) =>
        fetch(url.origin + path, {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify(data),
        }),
      upload: () =>
        fetch(url.origin + "/api/attachment?name=sample.png", {
          method: "POST",
          headers: { ...headers, "Content-Type": "image/png" },
          body: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
        }),
    };
  };
  try {
    let client = await open();
    const upload = await client.upload();
    expect(upload.status).toBe(201);
    const { attachment } = await upload.json();
    const body = {
      sessionId,
      turnId: "http_receipt_123",
      prompt: "阅".repeat(100_000),
      attachmentIds: [attachment.id],
    };
    const both = await Promise.all([
      client.post("/api/chat", body),
      client.post("/api/chat", body),
    ]);
    expect(both.map(r => r.status)).toEqual([202, 202]);
    const acks = await Promise.all(both.map(r => r.json()));
    expect(acks.filter(ack => ack.replayed)).toHaveLength(1);
    expect(invocations).toBe(1);
    expect((await client.post("/api/chat", { ...body, prompt: "different" })).status).toBe(409);
    expect((await client.post("/api/task", { turnId: body.turnId, action: "plan" })).status).toBe(
      409,
    );
    expect(await (await client.get("/api/turn")).json()).toMatchObject({
      turnId: body.turnId,
      status: "running",
    });
    sessionId = "sess-other-123";
    expect((await client.post("/api/cancel", { sessionId, turnId: body.turnId })).status).toBe(409);
    expect((await (await client.get("/api/status")).json()).turn.active).toBe(false);
    expect(cancellations).toBe(0);
    sessionId = body.sessionId;
    complete();
    await (await client.get("/api/status")).json();
    await stopCoBunWebUi();
    client = await open();
    const replay = await client.post("/api/chat", body);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({
      replayed: true,
      status: "completed",
      turnId: body.turnId,
    });
    expect(invocations).toBe(1);
    const lateCancel = await client.post("/api/cancel", { turnId: body.turnId });
    expect(await lateCancel.json()).toMatchObject({ ok: true, status: "completed" });
    expect(cancellations).toBe(0);
    sessionId = "sess-blue-owl-321";
    expect((await client.get("/api/turn?turnId=" + body.turnId)).status).toBe(404);
    expect((await client.get("/api/turn?sessionId=" + body.sessionId)).status).toBe(409);
    expect((await client.post("/api/chat", body)).status).toBe(409);
  } finally {
    complete();
    await stopCoBunWebUi();
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("rejects a stale page cancellation and resets an old SSE cursor after an authenticated host restart", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-restart-events-"));
  let sessionId = "sess-web-restart-001", cancels = 0;
  const open = async () => {
    const { url } = await startCoBunWebUi({
      cwd,
      config: ConfigSchema.parse({}),
      port: 0,
      open: false,
      loop: { getSessionId: () => sessionId },
      cancelPrompt: () => {
        cancels++;
        return { ok: true };
      },
    });
    const base = new URL(url);
    const headers = {
      Authorization: "Bearer " + new URLSearchParams(base.hash.slice(1)).get("token"),
    };
    return {
      async first(cursor?: string) {
        const res = await fetch(base.origin + "/api/events", {
          headers: { ...headers, ...(cursor ? { "Last-Event-ID": cursor } : {}) },
        });
        const reader = res.body!.getReader(), decoder = new TextDecoder();
        let text = "";
        try {
          while (!text.includes("\n\n")) {
            const chunk = await reader.read();
            if (chunk.done) throw Error("Stream closed before the initial frame.");
            text += decoder.decode(chunk.value, { stream: true });
          }
          const frame = text.split("\n\n")[0];
          return {
            cursor: frame.match(/^id: (.+)$/m)![1],
            data: JSON.parse(frame.match(/^data: (.+)$/m)![1]),
          };
        } finally {
          await reader.cancel();
        }
      },
      cancel: (target: string) =>
        fetch(base.origin + "/api/cancel", {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId: target, turnId: "terminal-restart" }),
        }),
    };
  };
  try {
    const prior = await open();
    const initial = await prior.first();
    await stopCoBunWebUi();
    sessionId = "sess-web-restart-002";
    const current = await open();
    const replacement = await current.first(initial.cursor);
    expect(replacement.data).toMatchObject({ kind: "replay_gap", snapshot: true, sessionId });
    expect(initial.cursor).not.toBe(replacement.cursor);
    expect((await current.first(replacement.cursor)).data.kind).toBe("system");
    expect((await current.cancel("sess-web-restart-001")).status).toBe(409);
    expect((await current.cancel(sessionId)).status).toBe(409);
    expect(cancels).toBe(0);
  } finally {
    await stopCoBunWebUi();
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("keeps a successful turn completed while two callers await the same unconfirmed cancellation", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-cancel-race-"));
  let finish!: () => void, decline!: () => void, entered!: () => void;
  const worker = new Promise<void>(resolve => {
    finish = resolve;
  });
  const pending = new Promise<void>(resolve => {
    decline = resolve;
  });
  const requested = new Promise<void>(resolve => {
    entered = resolve;
  });
  let calls = 0;
  try {
    const url = new URL(
      (await startCoBunWebUi({
        cwd,
        config: ConfigSchema.parse({}),
        port: 0,
        open: false,
        loop: { getSessionId: () => "sess-web-race-001" },
        async submitPrompt() {
          await worker;
          return { ok: true };
        },
        async cancelPrompt() {
          calls++;
          entered();
          await pending;
          return { ok: false };
        },
      })).url,
    );
    const headers = {
      Authorization: "Bearer " + new URLSearchParams(url.hash.slice(1)).get("token"),
      "Content-Type": "application/json",
    };
    const turnId = "web-cancel-race-01";
    const post = (path: string, body: object) =>
      fetch(url.origin + path, { method: "POST", headers, body: JSON.stringify(body) });
    expect((await post("/api/chat", { turnId, prompt: "test" })).status).toBe(202);
    const one = post("/api/cancel", { turnId });
    await requested;
    const two = post("/api/cancel", { turnId });
    finish();
    await vi.waitFor(async () => {
      expect(
        (await (await fetch(url.origin + "/api/turn?turnId=" + turnId, { headers })).json()).status,
      ).toBe("completed");
    });
    decline();
    for (const res of await Promise.all([one, two]))
      expect(await res.json()).toMatchObject({ status: "completed" });
    expect(calls).toBe(1);
  } finally {
    finish();
    decline();
    await stopCoBunWebUi();
    rmSync(cwd, { recursive: true, force: true });
  }
});

for (const status of ["completed", "failed"] as const)
  it(
    "preserves the executor's " + status + " receipt after a cancellation was accepted",
    async () => {
      const cwd = mkdtempSync(join(tmpdir(), "cobun-confirm-stop-"));
      let finish!: () => void;
      const completion = new Promise<void>(resolve => {
        finish = resolve;
      });
      try {
        const url = new URL(
          (await startCoBunWebUi({
            cwd,
            config: ConfigSchema.parse({}),
            port: 0,
            open: false,
            loop: { getSessionId: () => "sess-web-race-002" },
            async submitPrompt() {
              await completion;
              return { ok: status === "completed", status };
            },
            cancelPrompt: () => ({ ok: true }),
          })).url,
        );
        const headers = {
          Authorization: "Bearer " + new URLSearchParams(url.hash.slice(1)).get("token"),
          "Content-Type": "application/json",
        };
        const turnId = "observed-terminal-" + status;
        const post = (path: string, body: object) =>
          fetch(url.origin + path, { method: "POST", headers, body: JSON.stringify(body) });
        expect((await post("/api/chat", { turnId, prompt: "test" })).status).toBe(202);
        expect((await post("/api/cancel", { turnId })).ok).toBe(true);
        finish();
        await vi.waitFor(async () =>
          expect(await (await fetch(url.origin + "/api/turn?turnId=" + turnId, { headers })).json())
            .toMatchObject({ status })
        );
      } finally {
        finish();
        await stopCoBunWebUi();
        rmSync(cwd, { recursive: true, force: true });
      }
    },
  );

it("observes another host's live task and replays its failure after a successor starts", async () => {
  const { CoBunWebUiRuntime } = await import("./WebUiRuntime.js");
  const cwd = mkdtempSync(join(tmpdir(), "cobun-task-observer-"));
  let finishFirst!: () => void, finishSecond!: () => void;
  const first = new Promise<void>(resolve => {
    finishFirst = resolve;
  });
  const second = new Promise<void>(resolve => {
    finishSecond = resolve;
  });
  const sessionId = "sess_red-fox-123";
  let dispatches = 0, cancels = 0;
  const options = {
    cwd,
    config: ConfigSchema.parse({}),
    port: 0,
    open: false,
    loop: { getSessionId: () => sessionId },
    async startTask() {
      const initial = ++dispatches === 1;
      await (initial ? first : second);
      return initial ? { ok: false, message: "Check fixture.ts before retrying" } : { ok: true };
    },
    cancelPrompt() {
      cancels++;
      return { ok: true };
    },
  };
  const writer = new CoBunWebUiRuntime(options), observer = new CoBunWebUiRuntime(options);
  async function open(runtime: typeof writer) {
    const url = new URL((await runtime.start()).url);
    const headers = {
      Authorization: "Bearer " + new URLSearchParams(url.hash.slice(1)).get("token"),
      "Content-Type": "application/json",
    };
    return (path: string, body?: object) => fetch(url.origin + path, {
      method: body ? "POST" : "GET",
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  }
  try {
    const send = await open(writer), observe = await open(observer);
    const original = { sessionId, turnId: "first_shared_task", action: "plan" };
    expect((await send("/api/task", original)).status).toBe(202);
    expect(await (await observe("/api/status")).json()).toMatchObject({
      task: { status: "running" },
      turn: { active: true, id: original.turnId, observed: true },
    });
    expect((await observe("/api/cancel", { sessionId })).status).toBe(409);
    expect(await (await observe("/api/task", original)).json()).toMatchObject({
      replayed: true,
      status: "running",
    });
    const reader = new DatabaseSync(
      join(cwd, options.config.session.path, sessionId, "turns", "receipts.sqlite"),
    );
    try {
      reader.exec("BEGIN");
      reader.prepare("SELECT * FROM turns").all();
      finishFirst();
      // The owner has returned a failure, but this reader still prevents COMMIT.
      expect((await send("/api/cancel", { sessionId, turnId: original.turnId })).status).toBe(409);
      expect(cancels).toBe(0);
      expect(await (await observe("/api/turn?turnId=" + original.turnId)).json())
        .toMatchObject({ status: "running" });
    } finally {
      reader.close();
    }
    await vi.waitFor(async () =>
      expect(await (await observe("/api/turn?turnId=" + original.turnId)).json())
        .toMatchObject({ status: "failed", message: "Check fixture.ts before retrying" })
    );
    const blocker = new DatabaseSync(
      join(cwd, options.config.session.path, sessionId, "turns", "receipts.sqlite"),
    );
    try {
      blocker.exec("BEGIN IMMEDIATE");
      const replay = await observe("/api/task", original);
      expect(replay.status).toBe(200);
      expect(await replay.json()).toMatchObject({
        replayed: true,
        status: "failed",
        message: "Check fixture.ts before retrying",
      });
      expect((await observe("/api/task", { ...original, action: "parallel-improve" })).status).toBe(
        409,
      );
      expect((await send("/api/task", { ...original, turnId: "second_shared_task" })).status).toBe(
        503,
      );
      blocker.exec("ROLLBACK; BEGIN EXCLUSIVE");
      expect((await observe("/api/turn?turnId=" + original.turnId)).status).toBe(503);
      expect((await observe("/api/task", original)).status).toBe(503);
      expect(dispatches).toBe(1);
    } finally {
      blocker.close();
    }
    expect((await send("/api/task", { ...original, turnId: "second_shared_task" })).status).toBe(
      202,
    );
    expect(await (await send("/api/cancel", { sessionId, turnId: original.turnId })).json())
      .toMatchObject({ ok: true, status: "failed", message: "Check fixture.ts before retrying" });
    expect(await (await observe("/api/task", original)).json())
      .toMatchObject({
        replayed: true,
        status: "failed",
        message: "Check fixture.ts before retrying",
      });
    expect(dispatches).toBe(2);
    expect(cancels).toBe(0);
  } finally {
    finishFirst();
    finishSecond();
    await observer.stop();
    await writer.stop();
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("reconciles a live HTTP executor killed after a task side effect without dispatching its retry", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-turn-writer-"));
  const sessionId = "sess_task-owner-001";
  const source = `
    import {appendFileSync} from "node:fs";
    import {join} from "node:path";
    import {ConfigSchema} from "@cobun-oven/config";
    import {startCoBunWebUi} from ${
      JSON.stringify(new URL("./WebUiServer.ts", import.meta.url).href)
    };
    const [cwd,sessionId]=process.argv.slice(1);
    const server=await startCoBunWebUi({ cwd,config:ConfigSchema.parse({}),port:0,open:false,
      loop:{getSessionId:()=>sessionId},
      async startTask(){appendFileSync(join(cwd,"starts"),"once\\n");setImmediate(() => {
        global.gc();
        setImmediate(() => { global.gc(); process.send("executing"); });
      });
      return new Promise(()=>{});}
    });
    process.send(server.url);
  `;
  const child = spawn(process.execPath, [
    "--expose-gc",
    "--import",
    new URL("../../../../../scripts/testing/register.mjs", import.meta.url).href,
    "--input-type=module",
    "-e",
    source,
    cwd,
    sessionId,
  ], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
  const exited = once(child, "exit");
  const options = {
    cwd,
    config: ConfigSchema.parse({}),
    port: 0,
    open: false,
    loop: { getSessionId: () => sessionId },
    async startTask() {
      throw Error("A retry must not start an interrupted task");
    },
  };
  const { CoBunWebUiRuntime } = await import("./WebUiRuntime.js");
  const observer = new CoBunWebUiRuntime(options);
  const client = (address: string) => {
    const url = new URL(address);
    const headers = {
      Authorization: "Bearer " + new URLSearchParams(url.hash.slice(1)).get("token"),
      "Content-Type": "application/json",
    };
    return (path: string, body?: object) =>
      fetch(url.origin + path, {
        headers,
        method: body ? "POST" : "GET",
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
  };
  try {
    const [address] = await Promise.race([once(child, "message"), exited]);
    const owner = client(address), observe = client((await observer.start()).url);
    const executing = once(child, "message");
    const body = { sessionId, turnId: "crash_at_side_effect", action: "plan" };
    expect((await owner("/api/task", body)).status).toBe(202);
    expect((await Promise.race([executing, exited]))[0]).toBe("executing");
    expect(await (await observe("/api/status")).json()).toMatchObject({
      turn: { id: body.turnId, observed: true },
    });
    child.kill("SIGKILL");
    await exited;
    expect(await (await observe("/api/status")).json()).toMatchObject({ turn: { active: false } });
    expect(await (await observe("/api/task", body)).json()).toMatchObject({
      turnId: body.turnId,
      replayed: true,
      status: "interrupted",
    });
    expect(readFileSync(join(cwd, "starts"), "utf8")).toBe("once\n");
  } finally {
    child.kill();
    await exited;
    await observer.stop();
    rmSync(cwd, { recursive: true, force: true });
  }
});
