import { replayImages } from "./ReplyReplay.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { chatFailureCode, describeChatFailure } from "../ChatFailure.js";
import { taskIdentity } from "../../workspace-protocol/TaskActions.js";
import { archiveBlocksRequest } from "./WebUiProjectState.js";
import { TurnReceiptStore } from "@cobun-oven/session";
import { safeCall } from "./WebUiData.js";
import { readJsonBody, sendJson } from "./WebUiHttp.js";
import {
  safeWebMessage,
  safeWebErrorMessage,
  sanitizeActionResult,
  webRequestErrorStatus,
} from "./WebUiSecurity.js";
import {
  TurnQuerySchema,
  WEB_PROMPT_BODY_LIMIT_BYTES,
  ChatRequestSchema,
  TaskActionSchema,
  CancelRequestSchema,
} from "./WebUiRequestSchemas.js";
import type {
  WebUiTurnResult,
  ActiveWebTurn,
  WebUiImageAttachment,
  WebUiOptions,
} from "./WebUiContracts.js";
import type { WebUiEventStream } from "./WebUiEventStream.js";

type OwnedWebTurn = ActiveWebTurn & {
  owner: WebUiOptions;
  settling?: boolean;
  /** Retain the durable writer while an executor is waiting, including across garbage collection. */
  finish(status: "completed" | "failed" | "aborted", message?: string): Promise<void>;
};

/** Handles admission, replay, cancellation and final notification for turns submitted by a workspace client. */
export class WebUiTurns {
  private activeTurn?: OwnedWebTurn;
  private execution?: Promise<void>;

  /** Cancel only when the owner is shutting down. Navigation leaves the turn attached. */
  public async shutdown() {
    const turn = this.activeTurn;
    if (!turn || turn.settling) return this.execution;
    const cancel = turn.owner.cancelPrompt;
    if (cancel && !turn.cancelRequested) {
      await this.requestCancellation(turn, cancel, turn.owner.cwd).catch(() => {});
    }
    await this.execution;
  }
  private readonly pendingCancellations = new WeakMap<
    ActiveWebTurn,
    Promise<{ ok: boolean; message?: string }>
  >();
  private readonly acceptedCancellations = new WeakSet<ActiveWebTurn>();
  public get active(): ActiveWebTurn | undefined {
    return this.activeTurn;
  }
  public activeFor(options: WebUiOptions): ActiveWebTurn | undefined {
    const turn = this.activeTurn;
    return turn && turn.owner.cwd === options.cwd
        && turn.sessionId === (options.loop?.getSessionId?.() ?? "")
      ? turn
      : undefined;
  }

  /** A turn saving its final result is still visible but can no longer accept instructions. */
  public steeringTarget(options: WebUiOptions): ActiveWebTurn | undefined {
    const turn = this.activeFor(options) ?? this.events.terminalTurn;
    if (turn?.cancelRequested || (turn === this.activeTurn && this.activeTurn?.settling)) return;
    return turn;
  }

  constructor(
    private readonly events: WebUiEventStream,
    private readonly attachments: Map<string, WebUiImageAttachment>,
    private readonly blockReason: (
      options: WebUiOptions,
      req: IncomingMessage,
    ) => string | undefined,
    private readonly activityChanged?: (
      result?: {
        turnId: string;
        sessionId: string;
        outcome: "completed" | "failed" | "interrupted" | "aborted";
      },
    ) => void,
    private readonly draftAccepted?: () => void,
  ) {}

  public lookup(url: URL, res: ServerResponse, options: WebUiOptions): void {
    const query = TurnQuerySchema.safeParse(Object.fromEntries(url.searchParams));
    if (!query.success) return sendJson(res, 400, { ok: false, message: "Invalid turn query." });
    const sessionId = options.loop?.getSessionId?.() ?? "";
    if (query.data.sessionId !== undefined && query.data.sessionId !== sessionId) {
      return sendJson(res, 409, { ok: false, message: "The active chat changed." });
    }
    const store = new TurnReceiptStore(options.cwd, options.config.session.path, sessionId);
    const turn = store.lookup(query.data.turnId);
    return sendJson(
      res,
      turn ? 200 : 404,
      turn ? { ok: true, sessionId, ...turn } : { ok: false, message: "Turn not found." },
    );
  }

  private currentScope(req: IncomingMessage, options: WebUiOptions, scope: string): boolean {
    const expected = req.headers["x-cobun-workspace-scope"] ?? scope;
    return expected === scope && this.events.scopeId === scope
      && !archiveBlocksRequest("startTask", options);
  }

  public async handleChat(
    req: IncomingMessage,
    res: ServerResponse,
    options: WebUiOptions,
  ): Promise<void> {
    if (!options.submitPrompt) {
      sendJson(res, 409, {
        ok: false,
        message: "Chat bridge is not available.",
      });
      return;
    }
    try {
      const scope = this.events.scopeId;
      const body = ChatRequestSchema.parse(await readJsonBody(req, WEB_PROMPT_BODY_LIMIT_BYTES));
      const sessionId = safeCall(() => options.loop?.getSessionId?.()) || "";
      if (
        !this.currentScope(req, options, scope)
        || (body.sessionId !== undefined && body.sessionId !== sessionId)
      ) {
        sendJson(res, 409, {
          ok: false,
          message: "The active chat changed. Your message was not sent.",
        });
        return;
      }
      const submit = options.submitPrompt;
      this.startTurn(
        req,
        res,
        options,
        sessionId,
        body.turnId,
        ["chat", body.prompt, body.attachmentIds ?? [], ...(body.replay ? [body.replay] : [])],
        (attachments, turnId) => submit(body.prompt, attachments, turnId),
        body.attachmentIds,
        body.replay
          ? () =>
            body.sessionId && !body.attachmentIds?.length
              ? replayImages(options.loop, body.replay!, body.prompt)
              : undefined
          : undefined,
      );
    } catch (error) {
      sendJson(res, webRequestErrorStatus(error), {
        ok: false,
        message: safeWebErrorMessage(error),
      });
    }
  }

  public async handleTask(
    req: IncomingMessage,
    res: ServerResponse,
    options: WebUiOptions,
  ): Promise<void> {
    const startTask = options.startTask;
    if (!startTask) {
      sendJson(res, 409, {
        ok: false,
        message: "Task actions are not available.",
      });
      return;
    }
    try {
      const scope = this.events.scopeId;
      const { sessionId: requestedSession, turnId, ...action } = TaskActionSchema.parse(
        await readJsonBody(req),
      );
      const sessionId = options.loop?.getSessionId?.() ?? "";
      if (
        !this.currentScope(req, options, scope)
        || (requestedSession !== undefined && requestedSession !== sessionId)
      ) {
        return sendJson(res, 409, { ok: false, message: "The active chat changed." });
      }
      this.startTurn(
        req,
        res,
        options,
        sessionId,
        turnId,
        taskIdentity(action),
        (_, turnId) => startTask(action, turnId),
      );
    } catch (error: unknown) {
      sendJson(res, webRequestErrorStatus(error), {
        ok: false,
        message: safeWebErrorMessage(error),
      });
    }
  }

  private startTurn(
    req: IncomingMessage,
    res: ServerResponse,
    options: WebUiOptions,
    sessionId: string,
    requestedId: string | undefined,
    requestIdentity: readonly unknown[],
    execute: (
      attachments: WebUiImageAttachment[],
      turnId: string,
    ) => Promise<WebUiTurnResult>,
    attachmentIds: string[] = [],
    replay?: () => WebUiImageAttachment[] | undefined,
  ): void {
    const id = requestedId ?? randomUUID();
    const store = new TurnReceiptStore(options.cwd, options.config.session.path, sessionId);
    const fingerprint = createHash("sha256").update(JSON.stringify(requestIdentity)).digest("hex");
    const attachments: WebUiImageAttachment[] = [];
    let unavailable = false;
    const blocked = () =>
      unavailable
        ? options.config.language === "en"
          ? "Original message or image unavailable. Reopen the conversation."
          : "原消息或图片已不可用，请重新打开对话。"
        : this.blockReason(options, req) ?? "CoBun is already processing a request.";
    const admit = () => {
      if (
        this.activeTurn || this.blockReason(options, req)
      ) return false;
      if (replay) {
        const files = replay();
        if (!files) {
          unavailable = true;
          return false;
        }
        attachments.push(...files);
      }
      for (const attachmentId of attachmentIds) {
        const attachment = this.attachments.get(attachmentId);
        if (!attachment) throw Error("Attachment is no longer available: " + attachmentId);
        attachments.push(attachment);
      }
      return true;
    };
    // A receipt lives inside the session directory. Do not create that directory
    // for a blocked request, a stale attachment or a composer still being edited.
    const draft = options.loop?.isDraft?.();
    if (draft) {
      if (!admit())
        return sendJson(res, 409, {
          ok: false,
          message: blocked(),
        });
      const text = requestIdentity[0] === "chat" && !attachments.length
          && typeof requestIdentity[1] === "string"
        ? requestIdentity[1]
        : undefined;
      options.publishDraft?.(text);
      if (options.loop?.isDraft?.() || options.loop?.getSessionId?.() !== sessionId)
        throw Error("Could not open the requested conversation.");
    }
    const admission = store.claim(id, fingerprint, () => draft || admit());
    if (admission.kind === "conflict") {
      return sendJson(res, 409, {
        ok: false,
        code: "turn_id_conflict",
        message: "This turn ID already belongs to a different request.",
      });
    }
    if (admission.kind === "busy") {
      return sendJson(res, 409, {
        ok: false,
        turnId: this.activeTurn?.id,
        message: blocked(),
      });
    }
    if (admission.kind === "replay") {
      return sendJson(res, admission.receipt.status === "running" ? 202 : 200, {
        ok: true,
        replayed: true,
        sessionId,
        ...admission.receipt,
      });
    }
    const turn = {
      owner: options,
      finish: admission.finishWhenReady,
      id,
      sessionId,
      startedAt: admission.receipt.startedAt,
      cancelRequested: false,
    };
    this.activeTurn = turn;
    if (draft) this.draftAccepted?.();
    this.activityChanged?.();
    this.events.broadcast({
      kind: "turn_started",
      turnId: turn.id,
      sessionId: turn.sessionId,
      startedAt: turn.startedAt,
    }, options.cwd);
    try {
      sendJson(res, 202, { ok: true, ...admission.receipt, sessionId });
    } finally {
      this.execution = this.runWebTurn(
        turn,
        () => execute(attachments, turn.id),
        attachments,
      );
    }
  }

  private async runWebTurn(
    turn: OwnedWebTurn,
    execute: () => Promise<WebUiTurnResult>,
    attachments: WebUiImageAttachment[],
  ): Promise<void> {
    let status: "completed" | "failed" | "aborted" | "interrupted" = "completed";
    let message: string | undefined;
    try {
      const result = await execute();
      status = result.status
        ?? (this.acceptedCancellations.has(turn) ? "aborted" : result.ok ? "completed" : "failed");
      if (status === "failed") {
        message = safeWebMessage(
          result.message || "CoBun could not complete the request.",
        );
      }
    } catch (error: unknown) {
      status = this.acceptedCancellations.has(turn) ? "aborted" : "failed";
      const code = chatFailureCode(error);
      if (status === "failed") {
        message = code === "unknown"
          ? safeWebErrorMessage(error)
          : describeChatFailure(code, turn.owner.config.language);
      }
    } finally {
      turn.settling = true;
      try {
        await turn.finish(status, message);
      } catch {
        status = "interrupted";
        message = "The turn ended but CoBun could not confirm its final status.";
      }
      for (const attachment of attachments)
        this.attachments.delete(attachment.id);
      if (this.activeTurn === turn) this.activeTurn = undefined;
      this.events.broadcast({
        kind: "turn_done",
        turnId: turn.id,
        sessionId: turn.sessionId,
        status,
        ok: status === "completed",
        ...(message ? { message } : {}),
      }, turn.owner.cwd);
      this.activityChanged?.({ turnId: turn.id, sessionId: turn.sessionId, outcome: status });
    }
  }

  public async handleCancel(
    req: IncomingMessage,
    res: ServerResponse,
    options: WebUiOptions,
  ): Promise<void> {
    try {
      const body = CancelRequestSchema.parse(await readJsonBody(req));
      const sessionId = options.loop?.getSessionId?.() ?? "";
      if (body.sessionId !== undefined && body.sessionId !== sessionId)
        return sendJson(res, 409, { ok: false, message: "The active chat changed." });
      const active = this.activeFor(options);
      const turn = active ?? this.events.terminalTurn;
      if (body.turnId && body.turnId !== turn?.id) {
        // A cancellation can arrive after another turn has already started.
        const previous = new TurnReceiptStore(options.cwd, options.config.session.path, sessionId)
          .lookup(body.turnId);
        if (previous && previous.status !== "running")
          return sendJson(res, 200, { ok: true, sessionId, ...previous });
        return sendJson(res, 409, {
          ok: false,
          message: previous
            ? "This turn is running in another workspace host."
            : "The specified turn is no longer active.",
        });
      }
      if (this.activeTurn && !active)
        return sendJson(res, 409, {
          ok: false,
          message: "The active turn belongs to another chat.",
        });
      if (!turn) {
        if (
          new TurnReceiptStore(options.cwd, options.config.session.path, sessionId).lookup()?.status
          === "running"
        )
          return sendJson(res, 409, {
            ok: false,
            message: "This turn is running in another workspace host.",
          });
        if (!options.cancelPrompt) {
          sendJson(res, 409, {
            ok: false,
            message: "Nothing is currently running.",
          });
          return;
        }
        const result = await options.cancelPrompt();
        sendJson(res, result.ok ? 200 : 409, sanitizeActionResult(result));
        return;
      }
      if (active && this.activeTurn?.settling)
        return sendJson(res, 409, {
          ok: false,
          turnId: turn.id,
          message: "The turn has ended and its result is being saved.",
        });
      const cancel = active ? this.activeTurn?.owner.cancelPrompt : options.cancelPrompt;
      if (!cancel) {
        sendJson(res, 409, {
          ok: false,
          message: "Cancellation is not available.",
        });
        return;
      }
      if (this.acceptedCancellations.has(turn))
        return sendJson(res, 202, { ok: true, turnId: turn.id });
      let pending = this.pendingCancellations.get(turn);
      if (!pending) {
        pending = this.requestCancellation(turn, cancel, options.cwd);
        this.pendingCancellations.set(turn, pending);
      }
      try {
        const result = await pending;
        if (turn !== this.activeTurn && turn !== this.events.terminalTurn) {
          const receipt = new TurnReceiptStore(
            options.cwd,
            options.config.session.path,
            turn.sessionId,
          ).lookup(turn.id);
          if (receipt && receipt.status !== "running")
            return sendJson(res, 200, { ok: true, ...receipt });
        }
        sendJson(res, result.ok ? 200 : 409, sanitizeActionResult(result));
      } finally {
        if (this.pendingCancellations.get(turn) === pending) this.pendingCancellations.delete(turn);
      }
    } catch (error: unknown) {
      sendJson(res, webRequestErrorStatus(error), {
        ok: false,
        message: safeWebErrorMessage(error),
      });
    }
  }
  private async requestCancellation(
    turn: ActiveWebTurn,
    cancel: NonNullable<WebUiOptions["cancelPrompt"]>,
    workspace: string,
  ) {
    const publish = () =>
      this.events.broadcast({
        kind: "turn_cancel_state",
        turnId: turn.id,
        sessionId: turn.sessionId,
        cancelRequested: turn.cancelRequested,
      }, workspace);
    turn.cancelRequested = true;
    publish();
    try {
      const admission = cancel();
      const result = "then" in admission ? await admission : admission;
      if (result.ok) this.acceptedCancellations.add(turn);
      return result;
    } finally {
      if (!this.acceptedCancellations.has(turn)) {
        turn.cancelRequested = false;
        if (turn === this.activeTurn || turn === this.events.terminalTurn) publish();
      }
    }
  }
}
