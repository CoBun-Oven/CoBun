import type { createTurnIntents, TurnIntent } from "../WebUiClientTurnIntents.js";

type Mode = "follow_up" | "steer";
interface Draft {
  scope: string;
  sessionId: string;
  prompt: string;
  attachmentIds: string[];
  confirm(): void;
}
interface Request {
  action: "enqueue" | "settle";
  mode: Mode;
  sessionId: string;
  prompt: string;
  attachmentIds: string[];
  requestId: string;
  expectedTurnId?: string;
}

/** Reconcile lost queue responses across delivery modes before accepting another submission. */
export function createQueueDelivery(
  intents: ReturnType<typeof createTurnIntents>,
  post: (body: Request) => Promise<Record<string, unknown>>,
) {
  function identity(draft: Draft, mode: Mode) {
    return [draft.sessionId, "inputQueue", mode, draft.prompt, draft.attachmentIds];
  }

  async function request(
    action: Request["action"],
    intent: TurnIntent,
    draft: Draft,
    mode: Mode,
    expectedTurnId?: string,
  ) {
    const { sessionId, prompt, attachmentIds } = draft;
    const result = await post({
      action,
      requestId: intent.id,
      sessionId,
      mode,
      prompt,
      attachmentIds,
      expectedTurnId,
    });
    if (
      result.requestId !== intent.id || result.sessionId !== sessionId
      || !(result.inputId === null
        || (typeof result.inputId === "string" && /^input_[a-zA-Z0-9_-]+$/.test(result.inputId)))
    ) throw new Error("CoBun API returned an invalid queue receipt.");
    return result.inputId !== null;
  }

  // Settle retires a missing admission atomically. A late packet cannot revive that request.
  async function settle(draft: Draft, modes: Mode[] = ["follow_up", "steer"]) {
    let accepted = false;
    const resolved: TurnIntent[] = [];
    for (const mode of modes) {
      const pending = await intents.find(draft.scope, identity(draft, mode));
      if (!pending) continue;
      accepted = await request("settle", pending, draft, mode) || accepted;
      resolved.push(pending);
    }
    if (accepted) draft.confirm();
    for (const intent of resolved) intent.clear();
    return accepted;
  }

  async function enqueue(
    draft: Draft,
    mode: Mode,
    current: () => boolean,
    expectedTurnId?: string,
  ) {
    if (await settle(draft, [mode === "steer" ? "follow_up" : "steer"])) return true;
    if (!current()) return false;
    const intent = await intents(draft.scope, identity(draft, mode));
    if (!current()) {
      if (!intent.retry) intent.clear();
      return false;
    }
    let accepted: boolean;
    try {
      accepted = await request("enqueue", intent, draft, mode, expectedTurnId);
    } catch (error) {
      if (
        !intent.retry && error instanceof Error && "status" in error
        && typeof error.status === "number"
        && [400, 401, 403, 404, 409, 413, 422, 429].includes(error.status)
      )
        intent.clear();
      throw error;
    }
    if (accepted) draft.confirm();
    intent.clear();
    return accepted;
  }

  return { settle, enqueue };
}
