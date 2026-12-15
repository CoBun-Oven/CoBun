import { readLocalRuntimeState } from "../LocalRuntimeState.js";
import { currentWindowsInstallation } from "../WindowsInstallation.js";
import { WindowsUpdate, WindowsUpdateRequest } from "../WindowsUpdate.js";
import { initializeHttpTransport } from "@cobun-oven/core";
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { projectPathKey } from "../../workspace-protocol/ProjectHandoff.js";
import { CoBunWebUiRuntime } from "../webui/WebUiRuntime.js";
import {
  acceptWebJsonContentType,
  readJsonBody,
  bootstrapWebSession,
  listenOnLoopback,
  matchWorkspaceRoute,
  sendJson,
} from "../webui/WebUiHttp.js";
import {
  isAuthorizedWebEventRequest,
  isAuthorizedWebRequest,
  isBearerAuthorizedWebRequest,
  safeWebErrorMessage,
  webRequestErrorStatus,
} from "../webui/WebUiSecurity.js";
import type { WebUiHandle, WebUiOptions } from "../webui/WebUiContracts.js";
import { ConversationDirectory } from "./ConversationDirectory.js";
import {
  WorkspaceChannel,
  capacityHeader,
  navigationHeader,
  type Destination,
} from "./WorkspaceChannel.js";
import { startTaskProcess } from "./TaskProcess.js";

type ChatFactory = (selection: Destination | undefined, close: () => void) => WebUiOptions;

/** Single browser origin and authentication boundary for all desktop conversations. */
export class DesktopService {
  private directory?: ConversationDirectory;
  private updates?: WindowsUpdate;
  private root?: WebUiOptions;
  private writes = 0;
  public constructor(private readonly chat: ChatFactory) {}
  public async start(desktopEntry?: string) {
    initializeHttpTransport();
    const token = randomBytes(32).toString("base64url");
    const server = createServer((req, res) => {
      this.dispatch(req, res, token).catch(error => {
        if (res.headersSent) res.destroy();
        else
          sendJson(res, webRequestErrorStatus(error), {
            ok: false,
            message: safeWebErrorMessage(error),
          });
      });
    });
    let closed = false;
    let notify!: () => void;
    const completed = new Promise<void>(resolve => {
      notify = resolve;
    });
    const close = async () => {
      if (closed) return completed;
      closed = true;
      this.updates?.stop();
      server.close();
      server.closeAllConnections();
      try {
        await this.directory?.close();
      } finally {
        notify();
      }
    };
    const shutdown = () => {
      void close();
    };
    const callbacks = this.chat(undefined, shutdown);
    this.root = callbacks;
    let initial: WebUiOptions | undefined = callbacks;
    let openBrowser: WebUiHandle["openBrowser"];
    try {
      const preferred = callbacks.port ?? callbacks.preferredPort ?? 6047;
      const port = await listenOnLoopback(server, preferred).catch(error => {
        if (!preferred || error.code !== "EADDRINUSE") throw error;
        return listenOnLoopback(server, 0);
      });
      const installation = currentWindowsInstallation(desktopEntry);
      if (installation) this.updates = new WindowsUpdate(installation);
      this.directory = new ConversationDirectory(callbacks.cwd, {
        updates: !!this.updates,
        lastSession: path => readLocalRuntimeState(path).lastSessionId,
        shutdown,
        open: async (target, host, signal) => {
          if (projectPathKey(target.path) !== projectPathKey(callbacks.cwd)) {
            if (!callbacks.allowProjects) throw Error("Task mode is disabled.");
            return startTaskProcess(target, port, host, signal);
          }
          if (target.transfer) throw Error("Cannot move a task into Chat.");
          const options = initial ?? this.chat(target, shutdown);
          initial = undefined;
          const channel = new WorkspaceChannel(host.navigate, host.report);
          const runtime = new CoBunWebUiRuntime({ ...options, channel });
          const handle = runtime.mount(port, token);
          openBrowser = handle.openBrowser;
          return {
            activity: runtime.activity,
            update: view => channel.update(view),
            serve: (req, res) => runtime.handleRequest(req, res),
            close: () => runtime.stop(),
          };
        },
      });
      await this.directory.start(callbacks.config.language);
      this.updates?.start();
      const handle: WebUiHandle = {
        port,
        url: `http://127.0.0.1:${port}/#token=${token}`,
        closed: completed,
        browserOpened: false,
        openBrowser,
        close,
      };
      return { callbacks, handle };
    } catch (error) {
      await close();
      throw error;
    }
  }
  private async dispatch(req: IncomingMessage, res: ServerResponse, token: string) {
    if (!/^(?:127\.0\.0\.1|localhost):\d+$/.test(req.headers.host ?? ""))
      return sendJson(res, 403, { error: "Invalid Host header." });
    if (!req.url?.startsWith("/") || req.url.startsWith("//") || req.url.includes("\\"))
      return sendJson(res, 400, { error: "Invalid path." });
    const url = new URL(req.url, "http://127.0.0.1");
    const route = matchWorkspaceRoute(req.method, url.pathname);
    if (route === "bootstrap") {
      if (!isBearerAuthorizedWebRequest(req, token))
        return sendJson(res, 401, { error: "Unauthorized." });
      return bootstrapWebSession(res, token);
    }
    if (
      route && !isAuthorizedWebRequest(req, token)
      && !(route === "events" && isAuthorizedWebEventRequest(req, token, url))
    )
      return sendJson(res, 401, { error: "Unauthorized." });
    if (!route && (req.method !== "GET" || url.pathname.startsWith("/api/")))
      return sendJson(res, 404, { error: "Not found" });
    const directory = this.directory;
    const active = directory?.active;
    if (!directory || !active) return sendJson(res, 503, { error: "Desktop unavailable." });
    if (directory.switching && req.method !== "GET")
      return sendJson(res, 409, { ok: false, message: "Workspace switch in progress." });
    if (route === "windowsUpdate") {
      if (!this.updates || !this.root) return sendJson(res, 404, { error: "Not available." });
      if (!acceptWebJsonContentType(req, res)) return;
      const action = WindowsUpdateRequest.safeParse(await readJsonBody(req, 1024));
      if (!action.success) return sendJson(res, 400, { error: "Invalid update request." });
      const result = await this.updates.perform(
        action.data,
        this.root,
        () => !res.destroyed && active === directory.active && !this.writes && directory.idle,
      );
      if (result.url && this.root.onProjectHandoff) res.once("finish", this.root.onProjectHandoff);
      return sendJson(res, 200, result);
    }
    if (req.method !== "GET") {
      if (this.updates?.installing)
        return sendJson(res, 409, { error: "Installing a Windows update." });
      this.writes++;
      res.once("close", () => this.writes--);
    }
    delete req.headers[navigationHeader];
    delete req.headers[capacityHeader];
    // Receipt lookup must still run at capacity so a retry can observe its original outcome.
    if ((route === "sendChat" || route === "startTask") && directory.atCapacity)
      req.headers[capacityHeader] = "1";
    if (route === "changeProject") {
      const navigation = directory.beginNavigation();
      req.headers[navigationHeader] = navigation.id;
      res.once("finish", () => navigation.finish(res.statusCode === 202));
      res.once("close", () => navigation.finish(false));
    }
    await active.serve(req, res);
  }
}
