import { MediaJobs } from "./runs/MediaJobs.js";
import { CompactionCopy } from "./history/CompactionCopy.js";
import { BackgroundTaskJournal } from "./runs/BackgroundTaskJournal.js";
import { InstructionChanges } from "./runs/InstructionChanges.js";
import { recoverSession } from "./runs/SessionRecovery.js";
import { SessionInputQueue } from "./runs/SessionInputQueue.js";
import { SessionIdSchema } from "./types.js";
import type {
  FileChangeRecord,
  AgentInputQueue,
  RunJournal,
  Session,
  SessionEvent,
  SessionMetrics,
  SessionUsage,
  SessionTraceBundle,
  StoredHistoryMessage,
  TaskPlan,
  ToolCallRecord,
} from "./types.js";

import type { TranscriptMessage } from "./history/SessionTranscript.js";
import type {
  StreamingReplyIdentity,
  StreamingReplyJournal,
} from "./history/StreamingReplyJournal.js";
import { SessionHistory } from "./history/SessionHistory.js";
import { SessionStorage } from "./storage/SessionStorage.js";
import { SessionCatalog, type SessionMetadataPatch } from "./storage/SessionCatalog.js";
import { SessionRunState, type RunStateOptions } from "./runs/SessionRunState.js";
import { SessionAudit } from "./audit/SessionAudit.js";
import { sessionMetrics, buildSessionTrace } from "./audit/SessionTrace.js";
export type { SessionMetadataPatch } from "./storage/SessionCatalog.js";

/** Session persistence facade. All repositories share the same workspace and writer ownership. */
export class SessionStore {
  private readonly storage: SessionStorage;
  private readonly catalog: SessionCatalog;
  private readonly history: SessionHistory;
  public readonly media: MediaJobs;
  public readonly compaction: CompactionCopy;
  private readonly runs: SessionRunState;
  private readonly audit: SessionAudit;
  public readonly ownership: SessionStorage["ownership"];

  constructor(cwd: string, sessionRootPath = ".cobun/sessions") {
    this.storage = new SessionStorage(cwd, sessionRootPath);
    this.media = new MediaJobs(this.storage);
    this.ownership = this.storage.ownership;
    this.history = new SessionHistory(this.storage);
    this.compaction = new CompactionCopy(this.storage);
    this.catalog = new SessionCatalog(this.storage, id => this.history.getHistory(id));
    this.runs = new SessionRunState(this.storage);
    this.audit = new SessionAudit(this.storage);
  }

  public createSession(provider: string, model: string, claimOwnership = false): Session {
    return this.catalog.createSession(provider, model, claimOwnership);
  }

  /** Prepare a new composer with no durable history or inventory entry. */
  public prepareDraft(provider: string, model: string): Session {
    return this.catalog.prepareDraft(provider, model);
  }

  /** Atomically publish a prepared composer, never overwriting a stored session. */
  public publishDraft(draft: Session, claimOwnership = false): Session {
    return this.catalog.publishDraft(draft, claimOwnership);
  }

  public forkSession(
    sourceId: string,
    options: Parameters<SessionCatalog["forkSession"]>[1],
  ): Session | undefined {
    return this.catalog.forkSession(sourceId, options);
  }

  /** Repair and optionally reactivate a session while the caller holds ownership. */
  public restoreSession(id: string, activate: boolean) {
    const stored = this.getSession(id);
    if (!stored) return undefined;
    const { report, recoverable } = recoverSession(this, id, this.inputQueue(id));
    this.appendEvent(id, "session_resume", { id, recoverable, recovery: report ?? null });
    const session = activate ? this.updateMetadata(id, { status: "active" }) : stored;
    return { session, report };
  }
  public getSession(id: string): Session | undefined {
    return this.catalog.getSession(id);
  }
  public listSessions(options: { strict?: boolean } = {}): Session[] {
    return this.catalog.listSessions(options);
  }

  public updateMetadata(id: string, patch: SessionMetadataPatch): Session | undefined {
    return this.catalog.updateMetadata(id, patch);
  }

  public updateUsage(id: string, usage: SessionUsage): Session | undefined {
    return this.catalog.updateUsage(id, usage);
  }

  public updateSession(session: Session): Session {
    return this.catalog.updateSession(session);
  }
  /** Compute the next state from the latest committed journal while holding the writer lease. */
  public transitionRun(
    id: string,
    state: RunJournal["state"],
    phase: string,
    options: RunStateOptions,
  ): RunJournal {
    return this.runs.transition(id, state, phase, options);
  }

  public saveRunJournal(sessionId: string, journal: RunJournal): RunJournal {
    return this.runs.saveRunJournal(sessionId, journal);
  }

  public getRunJournal(sessionId: string): RunJournal | undefined {
    return this.runs.getRunJournal(sessionId);
  }

  public saveTaskPlan(sessionId: string, plan: unknown): TaskPlan {
    return this.runs.saveTaskPlan(sessionId, plan);
  }

  public getTaskPlan(sessionId: string): TaskPlan | undefined {
    return this.runs.getTaskPlan(sessionId);
  }

  public backgroundTasks(sessionId: string): BackgroundTaskJournal {
    return new BackgroundTaskJournal(
      this.storage.database(sessionId, true),
      sessionId,
      () => this.getEvents(sessionId),
    );
  }

  public instructionChanges(sessionId: string): InstructionChanges {
    return new InstructionChanges(this.storage.database(sessionId), sessionId);
  }

  public inputQueue(sessionId: string): SessionInputQueue {
    return new SessionInputQueue(this.storage.database(sessionId), sessionId);
  }

  public saveAgentInputQueue(sessionId: string, queue: unknown): AgentInputQueue {
    return this.inputQueue(sessionId).replace(queue);
  }

  public getAgentInputQueue(sessionId: string): AgentInputQueue | undefined {
    if (!SessionIdSchema.safeParse(sessionId).success) return undefined;
    return this.inputQueue(sessionId).get();
  }

  public saveHistory(sessionId: string, history: unknown): void {
    return this.history.saveHistory(sessionId, history);
  }

  public streamingReply(
    sessionId: string,
    identity: StreamingReplyIdentity,
  ): StreamingReplyJournal {
    return this.history.streamingReply(sessionId, identity);
  }
  /** Read saved conversation text without claiming ownership or replaying an interrupted reply. */
  public peekTranscript(sessionId: string): TranscriptMessage[] {
    return this.history.peekTranscript(sessionId);
  }

  public recoverStreamingReply(sessionId: string): void {
    return this.history.recoverStreamingReply(sessionId);
  }

  public getHistoryRevision(sessionId: string): string | undefined {
    return this.history.getHistoryRevision(sessionId);
  }

  public getHistory(sessionId: string): StoredHistoryMessage[] {
    return this.history.getHistory(sessionId);
  }

  public getTranscript(sessionId: string, indices?: readonly number[]): TranscriptMessage[] {
    return this.history.getTranscript(sessionId, indices);
  }

  public appendEvent(
    sessionId: string,
    type: string,
    payload: unknown,
  ): SessionEvent {
    return this.audit.appendEvent(sessionId, type, payload);
  }

  public getEvents(sessionId: string): SessionEvent[] {
    return this.audit.getEvents(sessionId);
  }

  public recordToolCall(record: Parameters<SessionAudit["recordToolCall"]>[0]): ToolCallRecord {
    return this.audit.recordToolCall(record);
  }

  public getToolCalls(sessionId: string): ToolCallRecord[] {
    return this.audit.getToolCalls(sessionId);
  }

  /** Read just the file audit without loading a full session trace or transcript. */
  public getFileChanges(sessionId: string): FileChangeRecord[] {
    return this.audit.readFileChanges(sessionId);
  }

  public recordFileChange(
    record: Omit<FileChangeRecord, "createdAt" | "id">,
  ): FileChangeRecord {
    return this.audit.recordFileChange(record);
  }

  public getMetrics(sessionId: string): SessionMetrics {
    return sessionMetrics(sessionId, this.getEvents(sessionId));
  }
  /** Project a support trace without reading history unless explicitly requested. */
  public exportTrace(
    sessionId: string,
    options: { includeHistory?: boolean } = {},
  ): SessionTraceBundle {
    const session = this.getSession(sessionId);
    if (!session) throw new Error(`CoBun session not found: ${sessionId}`);
    return buildSessionTrace(this.storage.cwd, {
      session,
      plan: this.getTaskPlan(sessionId),
      journal: this.getRunJournal(sessionId),
      events: this.getEvents(sessionId),
      toolCalls: this.getToolCalls(sessionId),
      fileChanges: this.getFileChanges(sessionId),
      history: options.includeHistory ? this.getHistory(sessionId) : undefined,
    });
  }

  public deleteSession(id: string): void {
    this.deleteSessionIf(id, () => true);
  }
  /** Run the final eligibility check while both the session and web turn writers are excluded. */
  public deleteSessionIf(id: string, eligible: () => boolean): boolean {
    SessionIdSchema.parse(id);
    const dir = this.storage.directory(id);
    if (!this.ownership.deleteSessionDirectory(id, dir, eligible)) return false;

    this.audit.invalidate(id);
    this.history.invalidate(id, dir);
    return true;
  }
}
