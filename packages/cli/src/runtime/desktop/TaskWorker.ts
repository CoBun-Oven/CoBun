import { ConversationSelection } from "./ConversationSelection.js";
import { initializeHttpTransport } from "@cobun-oven/core";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { z } from "zod";
import { CoBunWebUiRuntime } from "../webui/WebUiRuntime.js";
import type { WebUiOptions } from "../webui/WebUiContracts.js";
import { safeWebErrorMessage, webRequestErrorStatus } from "../webui/WebUiSecurity.js";
import { sendJson } from "../webui/WebUiHttp.js";
import { WorkspaceChannel, HostMessage } from "./WorkspaceChannel.js";

let endpoint: { pipe: string; port: number; selection: ConversationSelection } | undefined;
/** Consume launch metadata before project configuration, hooks or tools can inherit it. */
export function takeWorkerEndpoint() {
  const pipe = process.env.COBUN_TASK_PIPE;
  const port = Number(process.env.COBUN_TASK_PORT);
  delete process.env.COBUN_TASK_PIPE;
  delete process.env.COBUN_TASK_PORT;
  if (!pipe || !process.connected) return;
  endpoint = { pipe, port, selection: new ConversationSelection() };
  return endpoint.selection;
}

/** Task side of the desktop protocol. The private listener is never a browser origin. */
export function connectTaskWorker(exit?: () => void) {
  if (!endpoint) return;
  if (!process.connected || !process.send || !exit) throw Error("Desktop host disconnected.");
  const { pipe, port, selection } = endpoint;
  endpoint = undefined;
  z.number().int().positive().max(65535).parse(port);
  if (!/^(?:\/tmp\/cb-[\w-]{6}\/worker|\\\\\.\\pipe\\cobun-[\w-]{32})$/.test(pipe))
    throw Error("Invalid desktop worker endpoint.");
  const token = randomBytes(32).toString("base64url");
  let pending: { requestId: string; finish(error?: string): void } | undefined;
  let runtime: CoBunWebUiRuntime | undefined;
  const channel = new WorkspaceChannel(
    (destination, requestId) => new Promise<void>((resolve, reject) => {
      if (pending || !process.connected) return reject(Error("Workspace unavailable."));
      pending = { requestId, finish: error => error ? reject(Error(error)) : resolve() };
      process.send?.({ type: "navigate", requestId, destination });
    }),
    activity => {
      if (process.connected) process.send?.({ type: "activity", activity });
    },
  );
  const server = createServer((req, res) => {
    if (!runtime) return sendJson(res, 503, { ok: false });
    runtime.handleRequest(req, res).catch(error => {
      if (res.headersSent) res.destroy();
      else sendJson(res, webRequestErrorStatus(error), { error: safeWebErrorMessage(error) });
    });
  });
  let closing = false;
  const stop = () => {
    if (closing) return;
    closing = true;
    pending?.finish("Workspace closed.");
    pending = undefined;
    server.close();
    server.closeAllConnections();
    void runtime?.stop().finally(exit);
    if (!runtime) exit();
  };
  process.once("disconnect", stop);
  process.on("message", input => {
    const message = HostMessage.safeParse(input);
    if (!message.success) return;
    const data = message.data;
    if (data.type === "stop") stop();
    else if (data.type === "view") channel.update(data.view);
    else if (pending?.requestId === data.requestId) {
      pending.finish(data.error);
      pending = undefined;
    }
  });
  const end = () => {
    if (process.connected) process.send?.({ type: "shutdown" });
    stop();
  };
  return {
    channel,
    async start(options: WebUiOptions) {
      initializeHttpTransport();
      runtime = new CoBunWebUiRuntime({
        ...options,
        conversationSelection: selection,
        onProjectHandoff: end,
      });
      const handle = runtime.mount(port, token);
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(pipe, () => {
          server.off("error", reject);
          resolve();
        });
      });
      return handle;
    },
    ready(movedFrom?: string) {
      process.send?.({ type: "ready", token, movedFrom, sessionId: runtime?.activity.sessionId });
    },
  };
}
