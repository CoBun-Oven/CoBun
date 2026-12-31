import { writeHttpFrame } from "@cobun-oven/shared";
import type { IncomingMessage, ServerResponse } from "http";
import { eventBus, type CoBunEventEnvelope } from "@cobun-oven/core";
import type { ActiveWebTurn } from "./WebUiContracts.js";
import { sendJson } from "./WebUiHttp.js";
import { safeWebText, sanitizeWebEventPayload } from "./WebUiSecurity.js";

import { WebUiEventReplay } from "./WebUiEventReplay.js";

const WEB_UI_SSE_HEARTBEAT_MS = 15_000;
const WEB_UI_MAX_SSE_CLIENTS = 8;
interface Connection {
  after: number;
  cancelDrain?: () => void;
  heartbeat?: NodeJS.Timeout;
  drain(): void;
}

type WebUiTurnContext = Pick<ActiveWebTurn, "id" | "sessionId">;

/**
 * Owns the SSE clients and CoBun event-bus bridge for one Web UI runtime.
 * A stopped stream cannot be started again, so work left behind by an old
 * runtime can never publish into a replacement runtime.
 */
export class WebUiEventStream {
  private timing?: { id: string; started: number; latency?: number };
  /** Time to the first visible text, including tools and reasoning, for the current web turn. */
  get firstTextMs() {
    this.refreshScope();
    return this.timing?.latency;
  }
  private readonly clients = new Map<ServerResponse, Connection>();
  private readonly desktopClients = new Set<ServerResponse>();
  private readonly getActiveTurn: () => WebUiTurnContext | undefined;
  private sessionId?: string;
  private workspace?: string;
  private replay = new WebUiEventReplay();
  private terminal?: ActiveWebTurn;
  private liveReply?: {
    turnId: string;
    sessionId: string;
    text: string;
    thinking: string;
    tools: Map<string, Record<string, unknown>>;
  };

  public get terminalTurn(): ActiveWebTurn | undefined {
    return this.terminal && this.terminal.sessionId === (this.getSessionId?.() ?? "")
      ? this.terminal
      : undefined;
  }

  private state: "idle" | "started" | "stopped" = "idle";
  private readonly eventBridge = (event: CoBunEventEnvelope): void => {
    if (this.isolatedChat) {
      const current = this.getActiveTurn();
      if (
        !current || event.context?.sessionId !== current.sessionId
        || event.context.runId !== current.id
      ) return;
    }
    this.refreshScope();
    const payload = sanitizeWebEventPayload(event.type, event.payload);
    if (payload === undefined) return;
    const turn = this.getActiveTurn() ?? this.terminalTurn;
    const identity = extractEventIdentity(payload);
    const sessionId = event.context?.sessionId || identity.sessionId;
    const activeSessionId = this.getSessionId?.() || turn?.sessionId;
    // Never attribute another loop's stream to the currently displayed chat.
    if (
      activeSessionId
      && ((sessionId && sessionId !== activeSessionId)
        || (identity.sessionId && identity.sessionId !== activeSessionId))
    )
      return;
    if (payload.source === "terminal" && typeof payload.turnId === "string") {
      if (event.type === "ui_turn_started") {
        this.terminal = {
          id: payload.turnId,
          sessionId: sessionId ?? this.getSessionId?.() ?? "",
          startedAt: event.timestamp,
          cancelRequested: false,
        };
      } else if (event.type === "ui_turn_completed" && this.terminal?.id === payload.turnId) {
        this.terminal = undefined;
      }
    }
    // Queued prompts share their parent's HTTP turn but start a new visible reply.
    if (payload.source === "web" && event.type === "ui_turn_started") this.liveReply = undefined;
    if (
      turn && (!sessionId || sessionId === turn.sessionId)
      && (!identity.turnId || identity.turnId === turn.id)
    ) {
      if (this.liveReply?.turnId !== turn.id || this.liveReply.sessionId !== turn.sessionId) {
        this.liveReply = {
          turnId: turn.id,
          sessionId: turn.sessionId,
          text: "",
          thinking: "",
          tools: new Map(),
        };
      }
      if (
        (event.type === "tool_proposal" || event.type === "tool_result")
        && typeof payload.toolCallId === "string"
      ) {
        const tools = this.liveReply.tools;
        const key = payload.toolCallId || String(payload.toolName || "tool");
        tools.set(key, {
          ...payload,
          status: event.type === "tool_proposal" ? "running" : payload.error ? "error" : "success",
        });
        if (tools.size > 64) {
          const oldestCompleted = [...tools].find(([, tool]) => tool.status !== "running");
          tools.delete(oldestCompleted?.[0] ?? tools.keys().next().value!);
        }
      } else if (
        (event.type === "model_delta" || event.type === "thinking_delta")
        && typeof payload.text === "string"
      ) {
        if (
          event.type === "model_delta" && payload.text && this.timing?.id === turn.id
          && this.timing.latency === undefined
        )
          this.timing.latency = Math.round(performance.now() - this.timing.started);
        const key = event.type === "model_delta" ? "text" : "thinking";
        const next = (key === "text" && payload.reset === true ? "" : this.liveReply[key])
          + payload.text;
        this.liveReply[key] = next.length <= 524288 ? next : "…" + next.slice(-524287);
      }
    }
    this.broadcast({
      kind: "cobun_event",
      schemaVersion: event.schemaVersion,
      id: event.eventId,
      timestamp: event.timestamp,
      turnId: identity.turnId || turn?.id,
      sessionId: sessionId || turn?.sessionId,
      ...(event.context
        ? {
          runId: event.context.runId,
          agentId: event.context.agentId,
          agentRole: event.context.agentRole,
        }
        : {}),
      type: event.type,
      payload,
    });
    if (
      event.type === "web_approval_requested"
      || event.type === "web_approval_resolved"
    ) {
      this.onActivityChange?.();
    }
  };

  public constructor(
    getActiveTurn: () => WebUiTurnContext | undefined,
    private readonly getSessionId?: () => string | undefined,
    private readonly getWorkspace?: () => string | undefined,
    private readonly isolatedChat = false,
    private readonly onActivityChange?: () => void,
  ) {
    this.getActiveTurn = getActiveTurn;
  }

  /** Identify the workspace and session whose status a client has observed. */
  public get scopeId(): string {
    this.refreshScope();
    return this.replay.epoch;
  }

  /** Start a fresh replay window when the host changes the visible workspace or session. */
  public refreshScope(force = false): void {
    const workspace = this.getWorkspace?.();
    const sessionId = this.getSessionId?.();
    if (!force && this.workspace === workspace && this.sessionId === sessionId) return;
    this.timing = undefined;
    this.workspace = workspace;
    this.sessionId = sessionId;
    this.replay = new WebUiEventReplay();
    this.liveReply = undefined;
    this.terminal = undefined;
    for (const [client, connection] of this.clients) {
      connection.after = -1;
      this.pump(client, connection);
    }
  }

  /** Native commands require one live desktop recipient, even if other WebUI clients are open. */
  public get hasDesktopBrowser(): boolean {
    return this.desktopClients.size === 1;
  }

  /** Deliver a one-shot command without recording it in chat history or the SSE replay buffer. */
  public sendDesktopBrowserRequest(event: Record<string, unknown>): boolean {
    if (this.state !== "started" || !this.hasDesktopBrowser) return false;
    const [client] = this.desktopClients;
    if (client.destroyed) {
      this.removeClient(client, false);
      return false;
    }
    const connection = this.clients.get(client);
    return !!connection && !connection.cancelDrain
      && this.write(client, connection, `data: ${JSON.stringify(event)}\n\n`);
  }

  /** Attach this runtime's event-bus bridge. */
  public start(): void {
    if (this.state === "started") return;
    if (this.state === "stopped") {
      throw new Error("A stopped Web UI event stream cannot be restarted.");
    }
    this.refreshScope();
    this.state = "started";
    eventBus.on("*", this.eventBridge);
  }

  /**
   * Detach the event bridge and close every SSE response owned by this
   * runtime. Calls after the first stop are safe no-ops.
   */
  public stop(): void {
    if (this.state === "stopped") return;
    if (this.state === "started") {
      eventBus.off("*", this.eventBridge);
    }
    this.state = "stopped";
    this.disconnectClients();
  }

  /** Detach old windows on navigation while preserving the live reply and replay buffer. */
  public disconnectClients() {
    for (const client of [...this.clients.keys()]) {
      this.removeClient(client, false);
      try {
        client.end();
      } catch {
        client.destroy();
      }
    }
  }

  /** Register one authenticated SSE connection with this runtime. */
  public attach(req: IncomingMessage, res: ServerResponse, queryCursor?: string): void {
    if (this.state !== "started") {
      sendJson(res, 503, { error: "CoBun Web UI is stopping." });
      return;
    }
    if (this.clients.size >= WEB_UI_MAX_SSE_CLIENTS) {
      sendJson(res, 429, { error: "Too many Web UI event connections." });
      return;
    }

    this.refreshScope();
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      "X-Content-Type-Options": "nosniff",
    });
    const header = req.headers?.["last-event-id"];
    const cursor = typeof header === "string" ? header : queryCursor;
    const after = this.replay.resume(cursor);
    const connection: Connection = {
      after: after ?? this.replay.head,
      drain: () => {
        if (!this.clients.has(res)) return;
        connection.cancelDrain = undefined;
        this.refreshScope();
        this.pump(res, connection);
      },
    };
    this.clients.set(res, connection);
    const kind = after === undefined ? "replay_gap" : "system";
    const snapshot = cursor === undefined || after === undefined;
    this.write(
      res,
      connection,
      this.replay.frame(connection.after, {
        kind,
        message: "connected",
        ...(snapshot ? this.snapshot() : {}),
      }),
    );
    this.pump(res, connection);
    if (!this.clients.has(res)) return;
    connection.heartbeat = setInterval(() => {
      if (res.destroyed) return this.removeClient(res, false);
      this.refreshScope();
      if (!connection.cancelDrain)
        this.write(
          res,
          connection,
          `data: ${
            JSON.stringify({
              kind: "heartbeat",
              sessionId: this.getSessionId?.(),
              timestamp: new Date().toISOString(),
            })
          }\n\n`,
        );
    }, WEB_UI_SSE_HEARTBEAT_MS);
    connection.heartbeat.unref();
    if (req.headers?.["user-agent"]?.includes("CoBunDesktop/1")) this.desktopClients.add(res);

    // IncomingMessage emits `close` after the request side has completed on
    // supported Node versions. An SSE response intentionally remains open
    // beyond that point, so treating request close as a disconnect drops the
    // browser immediately after the initial `connected` event. `aborted`
    // represents an interrupted request; the response close event remains the
    // authoritative signal for a normal client disconnect.
    req.once("aborted", () => this.removeClient(res, false));
    res.once("close", () => this.removeClient(res, false));
  }

  /** Publish an event only to clients owned by this running stream. */
  public broadcast(event: Record<string, unknown>, workspace?: string): void {
    if (this.state !== "started") return;
    this.refreshScope();
    if (workspace !== undefined && this.getWorkspace && workspace !== this.workspace) return;
    if (this.sessionId && event.sessionId && event.sessionId !== this.sessionId) return;
    if (!this.getActiveTurn() && !this.terminalTurn) this.liveReply = undefined;
    if (event.kind === "turn_started" && typeof event.turnId === "string")
      this.timing = { id: event.turnId, started: performance.now() };
    const wire = this.replay.append(event);
    for (const [client, connection] of this.clients) {
      if (client.destroyed) this.removeClient(client, false);
      else if (!connection.cancelDrain && connection.after + 1 === this.replay.head) {
        connection.after++;
        this.write(client, connection, wire);
      } else this.pump(client, connection);
    }
  }

  private snapshot() {
    const turn = this.getActiveTurn() ?? this.terminalTurn;
    return {
      snapshot: true,
      sessionId: this.getSessionId?.(),
      activeTurn: turn
        ? {
          id: turn.id,
          sessionId: turn.sessionId,
          terminal: turn === this.terminal,
          ...(this.liveReply?.turnId === turn.id && this.liveReply.sessionId === turn.sessionId
            ? {
              text: safeWebText(this.liveReply.text, 524288),
              thinking: safeWebText(this.liveReply.thinking, 524288),
              tools: [...this.liveReply.tools.values()],
            }
            : {}),
        }
        : null,
    };
  }

  private pump(client: ServerResponse, connection: Connection): void {
    while (
      this.clients.has(client) && !connection.cancelDrain && connection.after < this.replay.head
    ) {
      const wire = this.replay.get(connection.after + 1);
      if (wire === undefined) {
        connection.after = this.replay.head;
        this.write(
          client,
          connection,
          this.replay.frame(connection.after, { kind: "replay_gap", ...this.snapshot() }),
        );
        return;
      }
      connection.after++;
      this.write(client, connection, wire);
    }
  }

  private write(client: ServerResponse, connection: Connection, wire: string): boolean {
    try {
      connection.cancelDrain = writeHttpFrame(
        client,
        wire,
        connection.drain,
        () => this.removeClient(client, true),
      );
      return true;
    } catch {
      this.removeClient(client, true);
      return false;
    }
  }

  private removeClient(client: ServerResponse, destroy: boolean): void {
    const state = this.clients.get(client);
    if (state) {
      clearInterval(state.heartbeat);
      state.cancelDrain?.();
    }
    this.clients.delete(client);
    this.desktopClients.delete(client);
    if (destroy && !client.destroyed) client.destroy();
  }
}

function extractEventIdentity(payload: unknown): {
  sessionId?: string;
  turnId?: string;
} {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return {};
  }
  const record = payload as Record<string, unknown>;
  const sessionId = typeof record.sessionId === "string" && record.sessionId.trim()
    ? record.sessionId
    : undefined;
  const turnId = typeof record.turnId === "string" && record.turnId.trim()
    ? record.turnId
    : undefined;
  return { sessionId, turnId };
}
