import { CoBunLanguageSchema } from "@cobun-oven/config";
import {
  ImportedOutputsSchema,
  IMPORTED_OUTPUTS_EVENT,
  SessionSchema,
  SessionStore,
  StoredHistorySchema,
} from "@cobun-oven/session";
import { z } from "zod";

export const REQUEST_CONVERSATION = "cobun-request-conversation";
export const TransferSchema = z.object({
  session: SessionSchema,
  history: StoredHistorySchema,
  outputs: ImportedOutputsSchema.optional(),
  draft: z.string().max(100000),
}).strict();
export type ConversationTransfer = z.infer<typeof TransferSchema>;

/** Read a project launch preference once, without changing the destination's saved language. */
export function takeProjectLaunch() {
  const language = CoBunLanguageSchema.safeParse(process.env.COBUN_HANDOFF_LANGUAGE);
  const intent = process.env.COBUN_HANDOFF_INTENT;
  const sessionId = z.string().max(200).regex(/^[a-zA-Z0-9_-]+$/).safeParse(
    process.env.COBUN_HANDOFF_SESSION,
  );
  delete process.env.COBUN_HANDOFF_SESSION;
  delete process.env.COBUN_HANDOFF_LANGUAGE;
  delete process.env.COBUN_HANDOFF_INTENT;
  return {
    language: language.success ? language.data : undefined,
    sessionId: sessionId.success ? sessionId.data : undefined,
    fresh: intent === "new",
    moving: intent === "move",
  };
}

/** Copy only the conversation. File actions, approvals and execution state belong to the old root. */
export function importConversation(store: SessionStore, input: unknown) {
  const { session, history, draft, outputs } = TransferSchema.parse(input);
  if (session.archivedAt) throw new Error("Archived conversations cannot be moved.");
  const destination = store.createSession(session.provider, session.model, true);
  let committed = false;
  try {
    store.saveHistory(destination.id, history);
    if (outputs?.length) store.appendEvent(destination.id, IMPORTED_OUTPUTS_EVENT, outputs);
    // Parent session IDs are only meaningful inside the source project.
    store.updateSession({
      ...session,
      id: destination.id,
      cwd: destination.cwd,
      forkedFrom: undefined,
    });
    committed = true;
    return { id: destination.id, sourceId: session.id, draft };
  } finally {
    store.ownership.releaseSession(destination.id);
    if (!committed) store.deleteSession(destination.id);
  }
}

const arrivals = new WeakMap<object, ReturnType<typeof importConversation>>();

/** Use the private parent channel so conversation text is never placed in URLs or process arguments. */
export async function receiveConversation(cwd: string, root: string) {
  const input = await new Promise<unknown>((resolve, reject) => {
    if (!process.connected || !process.send)
      return reject(new Error("No project handoff channel."));
    const disconnected = () => {
      process.off("message", receive);
      reject(new Error("The source project disconnected."));
    };
    const receive = (value: unknown) => {
      process.off("disconnect", disconnected);
      resolve(value);
    };
    process.once("disconnect", disconnected);
    process.once("message", receive);
    process.send({ type: REQUEST_CONVERSATION });
  });
  return importConversation(new SessionStore(cwd, root), input);
}

/** Acknowledge only after the exact imported session has been selected. */
export function bindConversation(
  loop: { getSessionId(): string },
  arrival: ReturnType<typeof importConversation>,
) {
  if (loop.getSessionId() !== arrival.id) throw new Error("Could not open the moved conversation.");
  arrivals.set(loop, arrival);
}

/** Identify the imported conversation when the new workspace reports readiness. */
export function movedFrom(loop: object) {
  return arrivals.get(loop)?.sourceId;
}

/** Deliver unsent text only to the matching authenticated conversation, once. */
export function takeMovedDraft(loop?: { getSessionId?: () => string }) {
  if (!loop) return;
  const arrival = arrivals.get(loop);
  if (!arrival || arrival.id !== loop.getSessionId?.()) return;
  arrivals.delete(loop);
  return arrival.draft;
}
