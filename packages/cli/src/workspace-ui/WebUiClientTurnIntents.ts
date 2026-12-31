import type { WebUiTaskAction } from "../workspace-protocol/TaskActions.js";
import type { WebUiStreamEvent } from "./WebUiClientEventRouting.js";

type TabStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** Keep one ID per unconfirmed submission, scoped to this browser tab and workspace. */
export function createTurnIntents(storage: () => TabStorage, crypto: Crypto) {
  const pending = new Map<string, string>();
  async function match(scope: string, identity: readonly unknown[], create: boolean) {
    const serialized = JSON.stringify([scope, ...identity]);
    let key = serialized;
    let persistent = false;
    try {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(serialized));
      key = "cobun.webui.turn."
        + Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("");
      persistent = true;
    } catch {
      // On origins without Web Crypto, match the exact input in memory only.
    }
    let previous = pending.get(key);
    if (!previous && persistent) {
      try {
        const saved = storage().getItem(key);
        if (saved && /^[a-zA-Z0-9_-]{8,100}$/.test(saved)) previous = saved;
      } catch { /* A tab with disabled storage can still retry in memory. */ }
    }
    if (!previous && !create) return undefined;
    const id = previous ?? (crypto.randomUUID?.() || Array.from(
      crypto.getRandomValues(new Uint8Array(16)),
      n => n.toString(16).padStart(2, "0"),
    ).join(""));
    pending.set(key, id);
    if (persistent && !previous) {
      try {
        storage().setItem(key, id);
      } catch { /* Keep the in-memory entry. */ }
    }
    return {
      id,
      retry: Boolean(previous),
      clear() {
        if (pending.get(key) !== id) return;
        pending.delete(key);
        if (persistent) {
          try {
            if (storage().getItem(key) === id) storage().removeItem(key);
          } catch { /* Storage may be disabled during the request. */ }
        }
      },
    };
  }
  return Object.assign(
    async (scope: string, identity: readonly unknown[]) => (await match(scope, identity, true))!,
    { find: (scope: string, identity: readonly unknown[]) => match(scope, identity, false) },
  );
}

export type TurnIntent = Awaited<ReturnType<ReturnType<typeof createTurnIntents>>>;
type TurnPayload =
  & { sessionId?: string }
  & (
    | { prompt: string; attachmentIds: string[] }
    | WebUiTaskAction
  );
type Receipt = Record<string, unknown>;

/** Accept the first positive acknowledgement from HTTP or the matching event stream. */
export function createTurnSender(
  request: (
    route: "sendChat" | "startTask",
    options: { json: TurnPayload & { turnId: string }; signal: AbortSignal },
  ) => Promise<Receipt>,
) {
  const pending = new Map<string, { sessionId: string; confirm(receipt: Receipt): void }>();
  function confirmSubmissionFromEvent(event: WebUiStreamEvent) {
    if (!event.turnId || (event.kind !== "turn_started" && event.kind !== "turn_done")) return;
    const owner = pending.get(event.turnId);
    if (!owner || owner.sessionId !== event.sessionId) return;
    owner.confirm({
      ok: true,
      turnId: event.turnId,
      sessionId: event.sessionId,
      status: event.kind === "turn_started" ? "running" : event.status,
      message: event.message,
    });
  }

  // A reconnect and a second click can race before either receipt arrives.
  const inflight = new Map<string, { key: string; result: Promise<Receipt> }>();
  function send(intent: TurnIntent, payload: TurnPayload) {
    const key = JSON.stringify(payload);
    const active = inflight.get(intent.id);
    if (active)
      return active.key === key ? active.result : Promise.reject(Error("Submission changed."));
    const result = dispatch(intent, payload).finally(() => inflight.delete(intent.id));
    inflight.set(intent.id, { key, result });
    return result;
  }

  async function dispatch(intent: TurnIntent, payload: TurnPayload) {
    const transport = new AbortController();
    const fromStream = new Promise<Receipt>(resolve => {
      pending.set(intent.id, {
        sessionId: payload.sessionId || "",
        confirm(receipt) {
          resolve(receipt);
          transport.abort();
        },
      });
    });
    try {
      const route = "prompt" in payload ? "sendChat" : "startTask";
      const result = await Promise.race([
        request(route, { json: { ...payload, turnId: intent.id }, signal: transport.signal }),
        fromStream,
      ]);
      intent.clear();
      return result;
    } catch (error) {
      // A rejection of a retry says nothing about the earlier attempt.
      if (
        !intent.retry && error && typeof error === "object" && "status" in error
        && typeof error.status === "number"
        && [400, 401, 403, 404, 409, 413, 422, 429].includes(error.status)
      ) {
        intent.clear();
      }
      throw error;
    } finally {
      pending.delete(intent.id);
    }
  }
  return { send, confirmSubmissionFromEvent };
}
