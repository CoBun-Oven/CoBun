import { fileURLToPath } from "node:url";
import { fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { z } from "zod";
import { safeWebErrorMessage } from "../webui/WebUiSecurity.js";
import { sendJson } from "../webui/WebUiHttp.js";
import {
  Activity,
  capacityHeader,
  navigationHeader,
  type Destination,
  type ConversationEndpoint,
  type Supervisor,
  WorkerMessage,
} from "./WorkspaceChannel.js";

const Ready = z.object({
  type: z.literal("ready"),
  token: z.string().regex(/^[\w-]{43}$/),
  sessionId: Activity.shape.sessionId,
  movedFrom: Activity.shape.sessionId.optional(),
}).strict();

/** Spawn one supervised Task. Control and transfers use IPC, streaming uses a backpressured pipe. */
export async function startTaskProcess(
  target: Destination,
  port: number,
  host: Supervisor,
  signal: AbortSignal,
): Promise<ConversationEndpoint> {
  signal.throwIfAborted();
  const directory = process.platform === "win32" ? undefined : mkdtempSync("/tmp/cb-");
  const socketPath = directory
    ? directory + "/worker"
    : "\\\\.\\pipe\\cobun-" + randomBytes(16).toString("hex");
  const cleanup = () => {
    if (directory) rmSync(directory, { recursive: true, force: true });
  };
  const launch = () => fork(fileURLToPath(new URL("./task-worker.js", import.meta.url)), [], {
    cwd: target.path,
    windowsHide: true,
    execArgv: [],
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    env: {
      ...process.env,
      COBUN_HANDOFF_SESSION: target.sessionId,
      COBUN_HANDOFF_LANGUAGE: target.language,
      COBUN_HANDOFF_INTENT: target.transfer ? "move" : target.fresh ? "new" : undefined,
      COBUN_TASK_PIPE: socketPath,
      COBUN_TASK_PORT: String(port),
    },
  });
  let child: ReturnType<typeof launch>;
  try {
    child = launch();
  } catch (error) {
    cleanup();
    throw error;
  }
  let started = false;
  let closed = false;
  let ended = false;
  const finished = new Promise<void>(resolve => {
    const exit = () => {
      if (ended) return;
      ended = true;
      cleanup();
      resolve();
      if (!closed) host.exited();
    };
    child.once("exit", exit);
    child.once("error", () => {
      if (!child.pid) exit();
    });
  });
  function send(message: object) {
    if (!ended && child.connected)
      child.send(message, error => {
        if (error && !ended) child.kill();
      });
  }
  const close = async () => {
    if (closed || ended) return finished;
    closed = true;
    // Before readiness no message listener is guaranteed. Disconnecting is
    // observable both at worker bootstrap and after the control channel opens.
    if (!started && child.connected) child.disconnect();
    else send({ type: "stop" });
    const force = setTimeout(() => {
      if (!ended) child.kill("SIGKILL");
    }, 3000);
    force.unref();
    await finished;
    clearTimeout(force);
  };
  const abort = () => {
    void close();
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    const ready = await new Promise<z.infer<typeof Ready>>((resolve, reject) => {
      const fail = () => reject(Error("The task worker did not start."));
      const timeout = setTimeout(fail, 15000);
      let transferred = false;
      const receive = (message: unknown) => {
        if (closed) return fail();
        if (
          target.transfer && !transferred
          && z.object({ type: z.literal("cobun-request-conversation") }).strict().safeParse(message)
            .success
        ) {
          transferred = true;
          send(target.transfer);
          return;
        }
        const result = Ready.safeParse(message);
        if (
          !result.success || result.data.movedFrom !== target.transfer?.session.id
          || (target.sessionId && result.data.sessionId !== target.sessionId)
        ) return fail();
        clearTimeout(timeout);
        child.off("message", receive);
        started = true;
        resolve(result.data);
      };
      child.on("message", receive);
      void finished.then(() => {
        clearTimeout(timeout);
        fail();
      });
    });
    signal.throwIfAborted();
    if (ended) throw Error("Task worker exited during startup.");
    child.on("message", input => {
      const result = WorkerMessage.safeParse(input);
      if (!result.success || closed) return;
      const data = result.data;
      if (data.type === "activity") host.report(data.activity);
      else if (data.type === "shutdown") host.shutdown();
      else
        void host.navigate(data.destination, data.requestId).then(
          () => send({ type: "navigated", requestId: data.requestId }),
          error =>
            send({
              type: "navigated",
              requestId: data.requestId,
              error: safeWebErrorMessage(error),
            }),
        );
    });
    return {
      activity: { sessionId: ready.sessionId, running: false },
      close,
      update: view => send({ type: "view", view }),
      async serve(req, res) {
        if (ended || closed)
          return sendJson(res, 503, { ok: false, message: "Task worker unavailable." });
        const headers: Record<string, string> = { authorization: "Bearer " + ready.token };
        for (const key of [
          capacityHeader,
          navigationHeader,
          "host",
          "user-agent",
          "content-type",
          "content-length",
          "last-event-id",
          "x-cobun-workspace-scope",
          "x-cobun-turn-id",
          "accept",
          "origin",
        ]) {
          const value = req.headers[key];
          if (typeof value === "string") headers[key] = value;
        }
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        url.searchParams.delete("access_token");
        const upstream = request({
          socketPath,
          agent: false,
          method: req.method,
          path: url.pathname + url.search,
          headers,
        }, response => {
          if (res.destroyed) {
            response.destroy();
            return;
          }
          res.writeHead(response.statusCode ?? 502, response.headers);
          response.on("error", () => res.destroy());
          response.pipe(res);
        });
        res.once("close", () => upstream.destroy());
        upstream.on("error", () => {
          if (res.destroyed) return;
          if (res.headersSent) res.destroy();
          else sendJson(res, 503, { ok: false, message: "Task worker disconnected." });
        });
        req.pipe(upstream);
      },
    };
  } catch (error) {
    await close();
    throw error;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
