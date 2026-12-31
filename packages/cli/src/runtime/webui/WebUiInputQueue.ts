import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  QueueSnapshotConflict,
  queueTextRevision,
  QueueEditConflict,
  type QueueRequest,
} from "@cobun-oven/session";
import type { ActiveWebTurn, WebUiImageAttachment, WebUiOptions } from "./WebUiContracts.js";
import { readJsonBody, sendJson } from "./WebUiHttp.js";
import { InputQueueActionSchema, WEB_PROMPT_BODY_LIMIT_BYTES } from "./WebUiRequestSchemas.js";
import {
  safeWebErrorMessage,
  safeWebText,
  sanitizeActionResult,
  webRequestErrorStatus,
} from "./WebUiSecurity.js";

/** Resolve a queue admission against its original session before consuming any uploaded images. */
export async function handleWebUiInputQueue(
  req: IncomingMessage,
  res: ServerResponse,
  options: WebUiOptions,
  uploads: Map<string, WebUiImageAttachment>,
  activeTurn: () => ActiveWebTurn | undefined,
): Promise<void> {
  const conflict = (message: string) => sendJson(res, 409, { ok: false, message });
  if (!options.updateInputQueue) return conflict("The shared input queue is not available.");
  try {
    const { sessionId, ...request } = InputQueueActionSchema.parse(
      await readJsonBody(req, WEB_PROMPT_BODY_LIMIT_BYTES),
    );
    const loop = options.loop;
    if (sessionId !== undefined && sessionId !== loop?.getSessionId?.()) {
      return conflict("The active chat changed. Its queue was not modified.");
    }
    // Read the live turn after the request body, never the turn present at connection time.
    const staleTurn = () => {
      if (!("expectedTurnId" in request) || !request.expectedTurnId) return false;
      const turn = activeTurn();
      return !turn || turn.id !== request.expectedTurnId
        || (sessionId !== undefined && turn.sessionId !== sessionId);
    };
    const turnConflict = () =>
      conflict("The active turn changed. Your instruction was not inserted.");
    const getText = (id: string) =>
      loop?.getQueuedInputText
        ? loop.getQueuedInputText(id)
        : (loop?.getQueuedInputHeaders?.() ?? loop?.getQueuedInputs?.())?.find(item =>
          item.id === id
        )?.text;
    if (request.action === "read") {
      const prompt = getText(request.inputId);
      if (prompt === undefined) return conflict("Queued message was not found.");
      if (safeWebText(prompt, prompt.length) !== prompt)
        return conflict("This message contains protected text. Edit it from the terminal.");
      return sendJson(res, 200, {
        ok: true,
        inputId: request.inputId,
        sessionId,
        prompt,
        revision: queueTextRevision(prompt),
      });
    }
    if (request.action === "update" && request.expectedTextRevision && !loop?.getQueuedInputText) {
      const original = getText(request.inputId);
      if (original === undefined || queueTextRevision(original) !== request.expectedTextRevision)
        throw new QueueEditConflict();
    }
    if (request.action !== "enqueue" && request.action !== "settle") {
      if (staleTurn()) return turnConflict();
      const result = sanitizeActionResult(await options.updateInputQueue(request));
      return sendJson(res, result.ok ? 200 : 409, result);
    }
    const { mode, prompt, requestId, attachmentIds = [] } = request;
    const reply = (inputId: string | null, replayed: boolean) =>
      sendJson(res, 200, { ok: true, sessionId, requestId, inputId, replayed });
    let admission: QueueRequest | undefined;
    if (requestId) {
      if (!sessionId || !loop?.getQueuedInputReceipt || !loop.settleQueuedInputRequest) {
        return conflict("Durable queue admission is unavailable for this session.");
      }
      admission = {
        requestId,
        fingerprint: createHash("sha256").update(JSON.stringify([mode, prompt, attachmentIds]))
          .digest("hex"),
      };
      const prior = loop.getQueuedInputReceipt(requestId);
      if (prior) {
        if (prior.fingerprint !== admission.fingerprint)
          return conflict("Queue request ID was used for different input.");
        return reply(prior.inputId, true);
      }
      if (request.action === "settle")
        return reply(loop.settleQueuedInputRequest(admission).inputId, true);
    }
    // A committed receipt is authoritative even when a retry arrives after completion.
    if (staleTurn()) return turnConflict();
    const attachments: WebUiImageAttachment[] = [];
    for (const id of attachmentIds) {
      const image = uploads.get(id);
      if (!image) return conflict("Attachment is no longer available: " + id);
      attachments.push(image);
    }
    const result = sanitizeActionResult(
      await options.updateInputQueue({
        action: "enqueue",
        mode,
        prompt,
        attachments,
        ...(admission ? { admission } : {}),
      }),
    );
    if (!result.ok) return sendJson(res, 409, result);
    if (admission && sessionId !== loop?.getSessionId?.()) {
      return sendJson(res, 503, {
        ok: false,
        message: "The active chat changed. Return to the original chat to confirm this request.",
      });
    }
    const committed = admission && loop?.getQueuedInputReceipt?.(admission.requestId);
    if (admission && (!committed?.inputId || committed.fingerprint !== admission.fingerprint)) {
      return sendJson(res, 500, { ok: false, message: "Queue admission could not be confirmed." });
    }
    for (const id of attachmentIds) uploads.delete(id);
    if (committed) return reply(committed.inputId, false);
    sendJson(res, 200, result);
  } catch (error: unknown) {
    if (error instanceof QueueEditConflict || error instanceof QueueSnapshotConflict)
      return conflict(error.message);
    sendJson(res, webRequestErrorStatus(error), { ok: false, message: safeWebErrorMessage(error) });
  }
}
