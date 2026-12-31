import { randomUUID } from "crypto";
import {
  type CoBunContentBlock,
  type CoBunMessage,
  type ModelProvider,
  validateImageAttachments,
} from "@cobun-oven/model-providers";
import {
  queueTextRevision,
  type QueuedAgentInput,
  type QueueUpdate,
  type QueueSelection,
  type QueueRequest,
  type SessionManager,
} from "@cobun-oven/session";
import { eventBus } from "../events/EventBus.js";

export interface EnqueueAgentInputOptions {
  mode: QueuedAgentInput["mode"];
  source: QueuedAgentInput["source"];
  admission?: QueueRequest;
  attachments?: Extract<CoBunContentBlock, { type: "image" }>[];
}

/**
 * Owns the durable, session-authoritative input queue and its event protocol.
 *
 * AgentLoop remains responsible for deciding when a queued instruction is safe
 * to apply; this controller owns queue mutation, ordering, and observability.
 */
export class AgentInputQueueController {
  private unconfirmed?: readonly QueuedAgentInput[];

  /** After a history commit, retry only removal. A reopened session reconciles by queue ID and text revision. */
  private reconcile(): void {
    const batch = this.unconfirmed;
    if (!batch) return;
    if (batch[0].sessionId !== this.sessions.getActiveSession()?.id) {
      this.unconfirmed = undefined;
      return;
    }
    this.acknowledge(batch);
  }

  public constructor(
    private readonly sessions: SessionManager,
    private readonly currentModel?: () => { provider: ModelProvider; model: string },
  ) {}

  public enqueue(
    text: string,
    options: EnqueueAgentInputOptions,
  ): QueuedAgentInput {
    this.reconcile();
    const { item: queued, replayed } = this.sessions.admitAgentInput({
      id: `input_${randomUUID().replace(/-/g, "")}`,
      mode: options.mode,
      source: options.source,
      text: text.trim(),
      attachments: options.attachments ?? [],
      createdAt: new Date().toISOString(),
    }, options.admission);
    if (replayed) return queued;
    eventBus.emitEvent("agent_input_queued", {
      inputId: queued.id,
      sessionId: queued.sessionId,
      mode: queued.mode,
      source: queued.source,
      remaining: this.sessions.getAgentInputCount(),
    });
    return queued;
  }

  private get queue() {
    this.reconcile();
    const session = this.sessions.getActiveSession();
    return session && this.sessions.getSessionStore().inputQueue(session.id);
  }

  public list(selection: QueueSelection = "all"): QueuedAgentInput[] {
    return this.queue?.pending(selection) ?? [];
  }

  private imageError(input: QueuedAgentInput, multi = false) {
    if (!input.attachments.length) return;
    if (!this.currentModel) return "Model capabilities are unavailable.";
    const { provider, model } = this.currentModel();
    return validateImageAttachments(
      model,
      provider.getModelCapabilities?.(model) ?? provider.capabilities,
      input.attachments,
      multi,
    );
  }

  /** A model switch must not silently discard a pending image or reorder its successors. */
  public next(multi: boolean, warn: (message: string) => void) {
    const [item] = this.list("first");
    if (!item) return;
    const issue = this.imageError(item, multi);
    if (!issue) return item;
    warn("⚠️ " + issue + " The message remains queued.");
    return undefined;
  }

  public pendingSteering() {
    const inputs = this.list("steer");
    const index = inputs.findIndex(input => Boolean(this.imageError(input)));
    return index < 0 ? inputs : inputs.slice(0, index);
  }

  public headers() {
    return this.queue?.headers() ?? [];
  }

  public remove(id: string, expectedQueueRevision?: string): boolean {
    this.reconcile();
    const queued = this.sessions.removeAgentInputById(id, expectedQueueRevision);
    if (!queued) return false;
    eventBus.emitEvent("agent_input_removed", {
      inputId: queued.id,
      sessionId: queued.sessionId,
      mode: queued.mode,
      source: queued.source,
      remaining: this.sessions.getAgentInputCount(),
    });
    return true;
  }

  public update(
    id: string,
    patch: QueueUpdate,
  ): QueuedAgentInput | undefined {
    this.reconcile();
    const updated = this.sessions.updateAgentInput(id, patch);
    if (!updated) return undefined;
    eventBus.emitEvent("agent_input_updated", {
      inputId: updated.id,
      sessionId: updated.sessionId,
      mode: updated.mode,
      source: updated.source,
      remaining: this.sessions.getAgentInputCount(),
    });
    return updated;
  }

  public move(id: string, direction: "up" | "down", expectedQueueRevision?: string): boolean {
    this.reconcile();
    const moved = this.sessions.moveAgentInput(id, direction, expectedQueueRevision);
    if (!moved) return false;
    eventBus.emitEvent("agent_input_moved", {
      inputId: moved.input.id,
      sessionId: moved.input.sessionId,
      mode: moved.input.mode,
      source: moved.input.source,
      remaining: this.sessions.getAgentInputCount(),
      fromIndex: moved.fromIndex,
      toIndex: moved.toIndex,
    });
    return true;
  }

  public clear(expectedQueueRevision?: string): number {
    this.reconcile();
    const sessionId = this.sessions.getActiveSession()?.id;
    const removed = this.sessions.clearAgentInputQueue(expectedQueueRevision);
    if (removed > 0 && sessionId) {
      eventBus.emitEvent("agent_input_queue_cleared", { sessionId, removed });
    }
    return removed;
  }

  public takeNext(): QueuedAgentInput | undefined {
    this.reconcile();
    const queued = this.sessions.takeAgentInput();
    if (queued) this.emitConsumed(queued);
    return queued;
  }

  /** Acknowledge inputs together after their history entries are durable. */
  public acknowledge(inputs: readonly QueuedAgentInput[]): QueuedAgentInput[] {
    if (!inputs.length) return [];
    this.unconfirmed = inputs;
    const consumed = this.sessions.acknowledgeAgentInputs(inputs, "historyCommitted");
    this.unconfirmed = undefined;
    const remaining = this.sessions.getAgentInputCount();
    for (const input of consumed) this.emitConsumed(input, remaining);
    return consumed;
  }

  public drainSteering(): QueuedAgentInput[] {
    const inputs = this.pendingSteering();
    if (!inputs.length) return [];
    const consumed = this.sessions.acknowledgeAgentInputs(inputs);
    for (const input of consumed) this.emitConsumed(input);
    return consumed;
  }

  private emitConsumed(
    input: QueuedAgentInput,
    remaining = this.sessions.getAgentInputCount(),
  ): void {
    eventBus.emitEvent("agent_input_consumed", {
      inputId: input.id,
      sessionId: input.sessionId,
      mode: input.mode,
      source: input.source,
      remaining,
    });
  }
}

/** Keep the original queue ID so recovery can reconcile a committed history entry. */
export function steeringMessage(input: QueuedAgentInput): CoBunMessage {
  return {
    id: `msg_user_steer_${randomUUID().replace(/-/g, "")}`,
    role: "user",
    createdAt: new Date().toISOString(),
    content: [{ type: "text", text: input.text }, ...input.attachments],
    metadata: {
      kind: "mid_turn_interjection",
      queueId: input.id,
      queueRevision: queueTextRevision(input.text),
      source: input.source,
    },
  };
}
