import { randomUUID } from "node:crypto";
import type { CoBunMessage, CoBunToolCall, ModelEvent } from "@cobun-oven/model-providers";
import { AssistantReplyContent, type SessionManager, type SessionStore } from "@cobun-oven/session";
import { AgentLoopExecutionError, safeAgentLoopErrorMessage } from "./AgentRunOutcome.js";

/** One in-flight assistant message. Only a committed response may introduce tool calls into history. */
export class AgentReplyDraft {
  public text = "";
  public thinking = "";
  private readonly reply = new AssistantReplyContent();
  private readonly toolIndices = new Map<string, number>();
  private readonly replayBlocks = new Map<number, CoBunMessage["content"][number]>();

  private constructor(
    private readonly session: SessionManager,
    private readonly journal: ReturnType<SessionStore["streamingReply"]>,
    private readonly identity: Pick<CoBunMessage, "id" | "createdAt">,
    private readonly model: string,
  ) {}

  public get messageId(): string {
    return this.identity.id;
  }

  /** Bind this attempt to the last message in the owned session. */
  public static begin(
    session: SessionManager,
    sessionId: string,
    model: string,
    parent?: CoBunMessage,
  ): AgentReplyDraft {
    if (!parent) throw Error("Cannot stream a task reply without a parent message.");
    const identity = { id: "msg_asst_" + randomUUID(), createdAt: new Date().toISOString() };
    const journal = session.getSessionStore().streamingReply(sessionId, {
      ...identity,
      model,
      parentId: parent.id,
      parentRole: parent.role,
    });
    return new AgentReplyDraft(session, journal, identity, model);
  }

  /** Retain each delta before any subscriber can observe it. */
  public append(
    event: Extract<ModelEvent, { type: "text_delta" | "thinking_delta" }>,
  ): void {
    try {
      if (event.type === "text_delta") {
        this.journal.append(event.text, event.blockIndex);
        this.text += event.text;
      } else {
        this.journal.appendThinking(event.text, event.signature, event.blockIndex);
        this.thinking += event.text;
      }
      this.reply.append(event);
    } catch (error) {
      throw new AgentLoopExecutionError(
        "execution_error",
        "Could not persist the streamed reply: " + safeAgentLoopErrorMessage(error),
      );
    }
  }

  /** Record proposal position without making it recoverable before commit. */
  public noteTool(event: Extract<ModelEvent, { type: "tool_call" }>): void {
    if (event.blockIndex !== undefined) this.toolIndices.set(event.toolCall.id, event.blockIndex);
  }

  /** Stage provider replay data in memory until the response commits. */
  public noteRedactedThinking(event: Extract<ModelEvent, { type: "redacted_thinking" }>): void {
    this.replayBlocks.set(event.blockIndex, { type: "redacted_thinking", data: event.data });
  }

  /** Stop collecting deltas. Recovery remains possible until the history write succeeds. */
  public close(): void {
    this.journal.close();
  }

  /** Commit a partial answer without admitting queued tool proposals. */
  public interrupt(history: CoBunMessage[], metadata: NonNullable<CoBunMessage["metadata"]>): void {
    if (this.text || this.thinking)
      this.commit(history, { ...metadata, incomplete: true, completionStatus: "interrupted" });
    else this.journal.discard();
  }

  /** Replace the recoverable draft only after the full history write succeeds. */
  public commit(
    history: CoBunMessage[],
    metadata: NonNullable<CoBunMessage["metadata"]>,
    calls: readonly CoBunToolCall[] = [],
  ): CoBunMessage {
    const entries: Array<{ block: CoBunMessage["content"][number]; blockIndex?: number }> = this
      .reply.entries();
    for (const toolCall of calls)
      entries.push({
        block: { type: "tool_call", toolCall },
        blockIndex: this.toolIndices.get(toolCall.id),
      });
    if (!metadata.incomplete && metadata.completionStatus !== "interrupted") {
      for (const [blockIndex, block] of this.replayBlocks) entries.push({ block, blockIndex });
    }
    if (this.toolIndices.size || this.replayBlocks.size)
      entries.sort(
        (left, right) => (left.blockIndex ?? Infinity) - (right.blockIndex ?? Infinity),
      );
    const content = entries.map(({ block }) => block);
    const message: CoBunMessage = {
      ...this.identity,
      role: "assistant",
      content,
      metadata: { model: this.model, ...metadata },
    };
    this.session.saveHistory([...history, message]);
    history.push(message);
    this.journal.discard();
    return message;
  }
}
