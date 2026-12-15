import type { QueueRequest } from "./runs/SessionInputQueue.js";
import { SessionStore, type SessionMetadataPatch } from "./SessionStore.js";
import type { RunStateOptions } from "./runs/SessionRunState.js";
import { getToolCallId, serializeAuditValue } from "./audit/auditSerialization.js";
import type {
  AgentInputQueue,
  QueuedAgentInput,
  RunJournal,
  Session,
  SessionMetrics,
  SessionRecoveryReport,
  SessionUsage,
  StoredHistoryMessage,
  TaskPlan,
  TaskPlanItem,
} from "./types.js";

export type SessionStatus = Session["status"];

export class SessionManager {
  private readonly store: SessionStore;
  private currentSession?: Session;
  private draft?: Session;
  private historyRevision = 0;
  private recoveryReport?: SessionRecoveryReport;

  constructor(
    cwd: string,
    sessionRootPath = ".cobun/sessions",
    private readonly claimOwnership = false,
  ) {
    this.store = new SessionStore(cwd, sessionRootPath);
  }

  /** Keep an empty composer detached from history, audit and accounting writes. */
  public startDraft(provider: string, model: string): Session {
    if (!this.draft) {
      const draft = this.store.prepareDraft(provider, model);
      this.clearCurrentSession();
      this.draft = draft;
    }
    return structuredClone(this.draft);
  }

  public isDraft(): boolean {
    return !!this.draft;
  }

  /** Bind the first accepted turn to the same identity as its draft. */
  public publishDraft(): void {
    if (!this.draft) return;
    this.activateNew(this.store.publishDraft(this.draft, this.claimOwnership));
  }

  public startNewSession(provider: string, model: string): Session {
    return this.activateNew(this.store.createSession(provider, model, this.claimOwnership));
  }

  private activateNew(session: Session): Session {
    const { provider, model } = session;
    return this.switchToSession(session.id, () => {
      this.store.appendEvent(session.id, "session_start", { provider, model });
      return session;
    });
  }

  /** Branch the active session into an independent copy with its history, title, and goal. */
  public forkCurrentSession(
    title?: string,
    options?: { upToMessageIndex?: number },
  ): Session | undefined {
    const id = this.currentSession?.id;
    return id ? this.forkSessionById(id, title, options) : undefined;
  }

  /** Branch any stored session (optionally sliced up to an inclusive history index) into a new session. */
  public forkSessionById(
    sourceSessionId: string,
    title?: string,
    options?: { upToMessageIndex?: number },
  ): Session | undefined {
    const forkedSession = this.store.forkSession(sourceSessionId, {
      ...options,
      title,
      claimOwnership: this.claimOwnership,
      surface: "task",
    });
    if (!forkedSession) return undefined;
    return this.switchToSession(forkedSession.id, () => {
      this.store.appendEvent(forkedSession.id, "session_fork", {
        sourceSessionId,
        ...(forkedSession.forkedFrom?.messageIndex !== undefined
          ? { messageIndex: forkedSession.forkedFrom.messageIndex }
          : {}),
        title: forkedSession.title,
      });
      return forkedSession;
    });
  }

  public resumeSession(id: string, activate = true): Session | undefined {
    if (!this.store.getSession(id)) return undefined;
    this.store.ownership.reclaimDeletedSessions();
    const resume = () => this.switchToSession(id, () => {
      const restored = this.store.restoreSession(id, activate);
      this.recoveryReport = restored?.report;
      return restored?.session;
    });
    if (!this.claimOwnership) return this.store.ownership.withSessionOwnership(id, resume);
    this.store.ownership.claimSession(id);
    return resume();
  }

  /** Release a writable Task session after its runtime is disposed. */
  public releaseOwnership(): void {
    if (this.claimOwnership && this.currentSession)
      this.store.ownership.releaseSession(this.currentSession.id);
  }

  /** Detach the active session (releasing its ownership lock) before deleting it. */
  public clearCurrentSession(sessionId?: string): void {
    const id = this.currentSession?.id;
    if (!id || (sessionId && id !== sessionId)) return;
    this.releaseOwnership();
    this.currentSession = undefined;
    this.recoveryReport = undefined;
    this.historyRevision++;
  }

  private switchToSession<T extends Session | undefined>(id: string, activate: () => T): T {
    const previous = this.currentSession;
    const previousReport = this.recoveryReport;
    let committed = false;
    try {
      this.recoveryReport = undefined;
      const current = activate();
      if (!current) return current;
      this.currentSession = structuredClone(current);
      this.draft = undefined;
      this.historyRevision++;
      committed = true;
      return current;
    } finally {
      if (!committed) {
        this.recoveryReport = previousReport;
        if (this.claimOwnership && previous?.id !== id) this.store.ownership.releaseSession(id);
      } else if (this.claimOwnership && previous && previous.id !== id) {
        this.store.ownership.releaseSession(previous.id);
      }
    }
  }

  /** Return a detached view so callers cannot redirect later writes. */
  public getActiveSession(): Session | undefined {
    return this.currentSession && structuredClone(this.currentSession);
  }

  /** Apply edits by ID and keep the active runtime's subsequent writes on the committed metadata. */
  public updateMetadata(id: string, patch: SessionMetadataPatch): boolean {
    const updated = this.store.updateMetadata(id, patch);
    if (!updated) return false;
    if (this.currentSession?.id === id) this.currentSession = updated;
    return true;
  }

  /** Persist a request reservation or receipt and keep the active session current. */
  public updateUsage(usage: SessionUsage): void {
    if (!this.currentSession) return;
    const updated = this.store.updateUsage(this.currentSession.id, usage);
    if (!updated) throw Error("The active session no longer exists.");
    this.currentSession = updated;
  }

  /** Persist or clear the active session's durable objective. */
  public setGoal(goal?: string): void {
    if (!this.currentSession) return;
    const normalized = goal?.trim() || undefined;
    this.editCurrentMetadata({ goal: normalized }, "session_goal", { goal: normalized ?? null });
  }

  /** Rename the active session without changing its history. */
  public setTitle(title: string): void {
    if (!this.currentSession) return;
    this.editCurrentMetadata({ title: title.trim() }, "session_title");
  }

  /** Persist the lifecycle status for the current session. */
  public setStatus(status: SessionStatus): void {
    if (!this.currentSession || (this.claimOwnership && this.currentSession.status === status))
      return;
    this.editCurrentMetadata({ status }, "session_status");
  }

  /** Update the active runtime without replacing this session or its history. */
  public setRuntime(provider: string, model: string): void {
    if (this.draft) this.draft = { ...this.draft, provider, model };
    if (!this.currentSession) return;
    if (
      this.claimOwnership && this.currentSession.provider === provider
      && this.currentSession.model === model
    ) return;
    this.editCurrentMetadata({ provider, model }, "session_runtime");
  }

  private editCurrentMetadata(
    patch: SessionMetadataPatch,
    event: string,
    payload: unknown = patch,
  ): void {
    this.writeWithAudit((id, log) => {
      if (!this.updateMetadata(id, patch)) throw Error("The active session no longer exists.");
      log(event, payload);
    });
  }

  /** Keep the same session and writer through the mutation and its audit append.
   * SQLite and the audit file have independent crash boundaries.
   */
  private writeWithAudit<T>(
    apply: (sessionId: string, log: (type: string, payload: unknown) => void) => T,
  ): T {
    const id = this.currentSession?.id;
    if (!id) throw Error("No active CoBun session is available.");
    return this.store.ownership.withSessionOwnership(
      id,
      () => apply(id, (type, payload) => this.store.appendEvent(id, type, payload)),
    );
  }

  public logEvent(type: string, payload: unknown): void {
    if (!this.currentSession) return;
    this.store.appendEvent(this.currentSession.id, type, payload);
  }

  public recordToolExecution(
    toolName: string,
    input: unknown,
    output: unknown,
    risk: string,
    decision: string,
    status: "success" | "failed" | "denied",
    timing: { startedAt?: string; endedAt?: string } = {},
  ): void {
    if (!this.currentSession) return;
    return this.writeWithAudit((sessionId, log) => {
      this.store.recordToolCall({
        sessionId,
        id: getToolCallId(input),
        toolName,
        inputJson: serializeAuditValue(input),
        outputJson: serializeAuditValue(output),
        risk,
        permissionDecision: decision,
        status,
        startedAt: timing.startedAt,
        endedAt: timing.endedAt || new Date().toISOString(),
      });

      log("tool_execution", { toolName, status });
    });
  }

  public recordFileModification(
    path: string,
    diff: string,
    beforeHash?: string,
    afterHash?: string,
  ): void {
    if (!this.currentSession) return;
    return this.writeWithAudit((sessionId, log) => {
      this.store.recordFileChange({
        sessionId,
        path,
        beforeHash,
        afterHash,
        diff,
      });

      log("file_modified", { path });
    });
  }

  public getSessionStore(): SessionStore {
    return this.store;
  }

  public saveHistory(history: unknown): void {
    if (!this.currentSession) return;
    this.historyRevision++;
    this.store.saveHistory(this.currentSession.id, history);
  }

  /** Invalidate live history readers even if an attempted save of mutable turn state fails. */
  public getHistoryRevision(): number {
    return this.historyRevision;
  }

  public getHistory(): StoredHistoryMessage[] {
    if (!this.currentSession) return [];
    return this.store.getHistory(this.currentSession.id);
  }

  public getTaskPlan(): TaskPlan | undefined {
    if (!this.currentSession) return undefined;
    return this.store.getTaskPlan(this.currentSession.id);
  }

  /** Read the durable, bounded input queue for the active session. */
  public getAgentInputQueue(): AgentInputQueue | undefined {
    if (!this.currentSession) return undefined;
    return this.store.getAgentInputQueue(this.currentSession.id);
  }

  public getAgentInputText(id: string): string | undefined {
    return this.currentSession ? this.store.inputQueue(this.currentSession.id).text(id) : undefined;
  }

  public getAgentInputCount(): number {
    return this.currentSession ? this.store.inputQueue(this.currentSession.id).count() : 0;
  }

  /** Append one user input without allowing callers to replace queue state. */
  public enqueueAgentInput(
    input: Omit<QueuedAgentInput, "sessionId">,
  ): QueuedAgentInput {
    return this.admitAgentInput(input).item;
  }

  /** Record an input and its optional retry identity together before notifying observers. */
  public admitAgentInput(input: Omit<QueuedAgentInput, "sessionId">, identity?: QueueRequest) {
    return this.writeWithAudit((sessionId, log) => {
      const accepted = this.store.inputQueue(sessionId).enqueue(input, identity);
      if (accepted.replayed) return accepted;
      const queued = accepted.item;
      log("agent_input_queued", {
        id: queued.id,
        mode: queued.mode,
        source: queued.source,
        attachmentCount: queued.attachments.length,
      });
      return accepted;
    });
  }

  /** Remove and return the first input matching the mode and optional input ID. */
  public takeAgentInput(
    mode?: QueuedAgentInput["mode"],
    inputId?: string,
  ): QueuedAgentInput | undefined {
    if (!this.currentSession) return undefined;
    return this.writeWithAudit((sessionId, log) => {
      const queued = this.store.inputQueue(sessionId).take(mode, inputId);
      if (!queued) return undefined;
      const { id, source } = queued;
      log("agent_input_consumed", { id, mode: queued.mode, source });
      return queued;
    });
  }

  /** Record the committed batch before publishing individual queue events. */
  public acknowledgeAgentInputs(inputs: readonly QueuedAgentInput[]) {
    return this.writeWithAudit((sessionId, log) => {
      const consumed = this.store.inputQueue(sessionId).acknowledge(inputs);
      for (const { id, mode, source } of consumed)
        log("agent_input_consumed", { id, mode, source });
      return consumed;
    });
  }

  public removeAgentInput(id: string): boolean {
    return Boolean(this.removeAgentInputById(id));
  }

  /** Return the exact item removed by this operation for queue event consumers. */
  public removeAgentInputById(id: string): QueuedAgentInput | undefined {
    if (!this.currentSession) return undefined;
    return this.writeWithAudit((sessionId, log) => {
      const removed = this.store.inputQueue(sessionId).take(undefined, id);
      if (removed) log("agent_input_removed", { id });
      return removed;
    });
  }

  /** Update user-editable queue fields while retaining ownership and provenance. */
  public updateAgentInput(
    id: string,
    patch: { text?: string; mode?: QueuedAgentInput["mode"]; expectedTextRevision?: string },
  ): QueuedAgentInput | undefined {
    if (!this.currentSession) return undefined;
    return this.writeWithAudit((sessionId, log) => {
      const updated = this.store.inputQueue(sessionId).update(id, patch);
      if (!updated) return undefined;
      log("agent_input_updated", {
        id: updated.id,
        mode: updated.mode,
        source: updated.source,
        attachmentCount: updated.attachments.length,
      });
      return updated;
    });
  }

  /** Move one input by a single stable step in server-authoritative order. */
  public moveAgentInput(
    id: string,
    direction: "up" | "down",
  ):
    | { input: QueuedAgentInput; fromIndex: number; toIndex: number }
    | undefined
  {
    if (!this.currentSession) return undefined;
    return this.writeWithAudit((sessionId, log) => {
      const moved = this.store.inputQueue(sessionId).move(id, direction);
      if (!moved) return undefined;
      const { input, fromIndex, toIndex } = moved;
      log("agent_input_moved", {
        id: input.id,
        mode: input.mode,
        source: input.source,
        fromIndex,
        toIndex,
      });
      return { input, fromIndex, toIndex };
    });
  }

  public clearAgentInputQueue(): number {
    if (!this.currentSession) return 0;
    return this.writeWithAudit((sessionId, log) => {
      const count = this.store.inputQueue(sessionId).remove();
      if (!count) return 0;
      log("agent_input_queue_cleared", { count });
      return count;
    });
  }

  public saveTaskPlan(
    items: TaskPlanItem[],
    goal?: string,
    binding?: TaskPlan["binding"],
  ): TaskPlan | undefined {
    if (!this.currentSession) return undefined;
    return this.writeWithAudit((sessionId, log) => {
      const saved = this.store.saveTaskPlan(sessionId, {
        goal: goal?.trim() || this.store.getSession(sessionId)?.goal,
        binding,
        items,
        updatedAt: new Date().toISOString(),
      });

      log("task_plan_updated", {
        itemCount: saved.items.length,
        completedCount: saved.items.filter((item) => item.status === "completed")
          .length,
      });
      return saved;
    });
  }

  public getMetrics(): SessionMetrics | undefined {
    if (!this.currentSession) return undefined;
    return this.store.getMetrics(this.currentSession.id);
  }

  public getToolCalls() {
    if (!this.currentSession) return [];
    return this.store.getToolCalls(this.currentSession.id);
  }

  /** Update the durable execution journal used for crash recovery and trace export. */
  public setRunState(
    state: RunJournal["state"],
    phase: string,
    options: RunStateOptions = {},
  ): RunJournal | undefined {
    return this.currentSession
      ? this.store.transitionRun(this.currentSession.id, state, phase, options)
      : undefined;
  }

  public getRunJournal(): RunJournal | undefined {
    if (!this.currentSession) return undefined;
    return this.store.getRunJournal(this.currentSession.id);
  }

  /** Describe conservative repairs made while resuming an interrupted run. */
  public getRecoveryReport(): SessionRecoveryReport | undefined {
    return this.recoveryReport && { ...this.recoveryReport };
  }
}
