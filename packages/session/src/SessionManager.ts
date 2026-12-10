import { SessionStore } from "./SessionStore.js";
import { recoverToolHistory } from "./history/ToolHistoryRecovery.js";
import { serializeAuditValue } from "./auditSerialization.js";
import {
  AgentInputQueueSchema,
  QueuedAgentInputSchema,
  SessionRecoveryReportSchema,
  TaskPlanSchema,
} from "./types.js";
import type {
  AgentInputQueue,
  QueuedAgentInput,
  RunJournal,
  Session,
  SessionMetrics,
  SessionRecoveryReport,
  StoredHistoryMessage,
  TaskPlan,
  TaskPlanItem,
} from "./types.js";

export type SessionStatus = Session["status"];

function getToolCallId(input: unknown): string {
  try {
    if (
      typeof input === "object"
      && input !== null
      && "id" in input
      && typeof input.id === "string"
      && input.id.trim().length > 0
    ) {
      return input.id;
    }
  } catch {
    // Hostile proxies and getters must not break session bookkeeping.
  }
  return "tc_unknown";
}

export class SessionManager {
  private store: SessionStore;
  private currentSession?: Session;
  private recoveryReport?: SessionRecoveryReport;

  constructor(
    cwd: string,
    sessionRootPath = ".cobun/sessions",
    private readonly claimOwnership = false,
  ) {
    this.store = new SessionStore(cwd, sessionRootPath);
  }

  public startNewSession(provider: string, model: string): Session {
    const session = this.store.createSession(provider, model, this.claimOwnership);
    return this.switchToSession(session.id, () => {
      this.currentSession = session;
      this.recoveryReport = undefined;
      this.logEvent("session_start", { provider, model });
      return session;
    });
  }

  /** Branch the active session into an independent copy with its history, title, and goal. */
  public forkCurrentSession(
    title?: string,
    options?: { upToMessageIndex?: number },
  ): Session | undefined {
    const source = this.currentSession;
    if (!source) return undefined;
    return this.forkSessionById(source.id, title, options);
  }

  /** Branch any stored session (optionally sliced up to an inclusive history index) into a new session. */
  public forkSessionById(
    sourceSessionId: string,
    title?: string,
    options?: { upToMessageIndex?: number },
  ): Session | undefined {
    const source = this.store.getSession(sourceSessionId);
    if (!source) return undefined;
    const rawHistory = this.store.getHistory(source.id);
    const hasCutoff = typeof options?.upToMessageIndex === "number"
      && Number.isInteger(options.upToMessageIndex)
      && options.upToMessageIndex >= 0;
    const cutoff = hasCutoff
      ? Math.min(rawHistory.length - 1, options!.upToMessageIndex!)
      : undefined;
    const slicedHistory = cutoff !== undefined && cutoff >= 0
      ? rawHistory.slice(0, cutoff + 1)
      : cutoff !== undefined
      ? []
      : rawHistory;
    const created = this.store.createSession(
      source.provider,
      source.model,
      this.claimOwnership,
    );
    const customTitle = title?.trim();
    const baseTitle = source.title && source.title !== "New CoBun Session"
      ? source.title
      : "Session";
    const forkedTitle = (customTitle || `${baseTitle} (fork)`).slice(0, 120);
    const forkedSession: Session = {
      ...created,
      title: forkedTitle,
      goal: source.goal,
      forkedFrom: {
        sessionId: source.id,
        ...(source.title ? { title: source.title.slice(0, 120) } : {}),
        ...(cutoff !== undefined && cutoff >= 0 ? { messageIndex: cutoff } : {}),
      },
    };
    this.store.updateSession(forkedSession);
    this.store.saveHistory(created.id, slicedHistory);
    return this.switchToSession(created.id, () => {
      this.currentSession = forkedSession;
      this.recoveryReport = undefined;
      this.logEvent("session_fork", {
        sourceSessionId: source.id,
        ...(cutoff !== undefined && cutoff >= 0 ? { messageIndex: cutoff } : {}),
        title: forkedSession.title,
      });
      return forkedSession;
    });
  }

  public resumeSession(id: string, activate = true): Session | undefined {
    if (!this.store.getSession(id)) return undefined;
    if (this.claimOwnership) {
      this.store.ownership.claimSession(id);
      return this.switchToSession(id, () => this.restoreSession(id, activate));
    }
    return this.store.ownership.withSessionOwnership(id, () => this.restoreSession(id, activate));
  }

  /** Release a writable Task session after its runtime is disposed. */
  public releaseOwnership(): void {
    if (this.claimOwnership && this.currentSession)
      this.store.ownership.releaseSession(this.currentSession.id);
  }

  /** Detach the active session (releasing its ownership lock) before deleting it. */
  public clearCurrentSession(sessionId?: string): void {
    if (!this.currentSession) return;
    if (sessionId && this.currentSession.id !== sessionId) return;
    if (this.claimOwnership) {
      this.store.ownership.releaseSession(this.currentSession.id);
    }
    this.currentSession = undefined;
    this.recoveryReport = undefined;
  }

  private switchToSession<T extends Session | undefined>(id: string, activate: () => T): T {
    const previous = this.currentSession;
    const previousReport = this.recoveryReport;
    let committed = false;
    try {
      const current = activate();
      committed = current !== undefined;
      return current;
    } finally {
      if (!committed) {
        this.currentSession = previous;
        this.recoveryReport = previousReport;
        if (this.claimOwnership && previous?.id !== id) this.store.ownership.releaseSession(id);
      } else if (this.claimOwnership && previous && previous.id !== id) {
        this.store.ownership.releaseSession(previous.id);
      }
    }
  }

  private restoreSession(id: string, activate: boolean): Session | undefined {
    const session = this.store.getSession(id);
    if (!session) return undefined;
    this.recoveryReport = undefined;
    this.currentSession = activate ? { ...session, status: "active" } : session;
    if (activate) this.store.updateSession(this.currentSession);
    const previousRun = this.store.getRunJournal(id);
    const recoverable = previousRun?.state === "running"
      || previousRun?.state === "awaiting_approval"
      || previousRun?.state === "verifying";
    const recoveredAt = new Date().toISOString();
    const repairedToolCalls = this.repairInterruptedToolCalls(recoveredAt);
    this.reconcileAcceptedQueuedInputs();
    if ((recoverable || repairedToolCalls > 0) && previousRun) {
      const resetPlanItems = this.resetInterruptedPlanItems(recoveredAt);
      const recoveryCount = previousRun.recoveryCount + 1;
      this.store.saveRunJournal(id, {
        ...previousRun,
        state: "interrupted",
        phase: `Recovered after interruption during ${previousRun.phase}`.slice(0, 200),
        activeToolCallId: undefined,
        updatedAt: recoveredAt,
        recoveryCount,
      });
      this.recoveryReport = SessionRecoveryReportSchema.parse({
        sessionId: id,
        previousState: previousRun.state,
        previousPhase: previousRun.phase,
        attempt: previousRun.attempt,
        recoveryCount,
        repairedToolCalls,
        resetPlanItems,
        recoveredAt,
      });
    }
    this.logEvent("session_resume", {
      id,
      recoverable,
      recovery: this.recoveryReport || null,
    });
    return this.currentSession;
  }

  public getActiveSession(): Session | undefined {
    return this.currentSession;
  }

  /** Persist or clear the active session's durable objective. */
  public setGoal(goal?: string): void {
    if (!this.currentSession) return;
    const normalized = goal?.trim() || undefined;
    this.currentSession = { ...this.currentSession, goal: normalized };
    this.store.updateSession(this.currentSession);
    this.logEvent("session_goal", { goal: normalized || null });
  }

  /** Rename the active session without changing its history. */
  public setTitle(title: string): void {
    if (!this.currentSession) return;
    this.currentSession = { ...this.currentSession, title: title.trim() };
    this.store.updateSession(this.currentSession);
    this.logEvent("session_title", { title: this.currentSession.title });
  }

  /** Persists the lifecycle status for the current session. */
  public setStatus(status: SessionStatus): void {
    if (!this.currentSession || this.currentSession.status === status) return;
    this.currentSession = { ...this.currentSession, status };
    this.store.updateSession(this.currentSession);
    this.logEvent("session_status", { status });
  }

  /** Update the active runtime without replacing this session or its history. */
  public setRuntime(provider: string, model: string): void {
    if (!this.currentSession) return;
    if (
      this.currentSession.provider === provider
      && this.currentSession.model === model
    ) {
      return;
    }
    this.currentSession = {
      ...this.currentSession,
      provider,
      model,
      updatedAt: new Date().toISOString(),
    };
    this.store.updateSession(this.currentSession);
    this.logEvent("session_runtime", { provider, model });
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

    this.store.recordToolCall({
      sessionId: this.currentSession.id,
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

    this.logEvent("tool_execution", { toolName, status });
  }

  public recordFileModification(
    path: string,
    diff: string,
    beforeHash?: string,
    afterHash?: string,
  ): void {
    if (!this.currentSession) return;

    this.store.recordFileChange({
      sessionId: this.currentSession.id,
      path,
      beforeHash,
      afterHash,
      diff,
    });

    this.logEvent("file_modified", { path });
  }

  public getSessionStore(): SessionStore {
    return this.store;
  }

  public saveHistory(history: unknown): void {
    if (!this.currentSession) return;
    this.store.saveHistory(this.currentSession.id, history);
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

  /** Append one user input without allowing callers to replace queue state. */
  public enqueueAgentInput(
    input: Omit<QueuedAgentInput, "sessionId">,
  ): QueuedAgentInput {
    if (!this.currentSession) {
      throw new Error("No active CoBun session is available.");
    }
    const sessionId = this.currentSession.id;
    const current = this.store.getAgentInputQueue(sessionId)
      || AgentInputQueueSchema.parse({
        sessionId,
        items: [],
        updatedAt: new Date().toISOString(),
      });
    if (current.items.length >= 12) {
      throw new Error("The follow-up queue is full (12 messages).");
    }
    const queued = QueuedAgentInputSchema.parse({ ...input, sessionId });
    this.store.saveAgentInputQueue(sessionId, {
      ...current,
      items: [...current.items, queued],
      updatedAt: new Date().toISOString(),
    });
    this.logEvent("agent_input_queued", {
      id: queued.id,
      mode: queued.mode,
      source: queued.source,
      attachmentCount: queued.attachments.length,
    });
    return queued;
  }

  /** Remove and return the first input matching the mode and optional input ID. */
  public takeAgentInput(
    mode?: QueuedAgentInput["mode"],
    inputId?: string,
  ): QueuedAgentInput | undefined {
    if (!this.currentSession) return undefined;
    const sessionId = this.currentSession.id;
    const current = this.store.getAgentInputQueue(sessionId);
    if (!current?.items.length) return undefined;
    const index = current.items.findIndex((item) =>
      (!mode || item.mode === mode) && (!inputId || item.id === inputId)
    );
    if (index < 0) return undefined;
    const [queued] = current.items.splice(index, 1);
    this.store.saveAgentInputQueue(sessionId, {
      ...current,
      items: current.items,
      updatedAt: new Date().toISOString(),
    });
    this.logEvent("agent_input_consumed", {
      id: queued.id,
      mode: queued.mode,
      source: queued.source,
    });
    return queued;
  }

  /** A crash after history commit can leave an already accepted input in the queue. */
  private reconcileAcceptedQueuedInputs(): void {
    const queue = this.getAgentInputQueue();
    if (!queue?.items.length) return;

    const acceptedIds = new Set(
      this.getHistory().flatMap((message) => {
        const kind = message.metadata?.kind;
        const id = message.metadata?.queueId;
        return message.role === "user"
            && (kind === "mid_turn_interjection" || kind === "queued_follow_up")
            && typeof id === "string"
          ? [id]
          : [];
      }),
    );
    const items = queue.items.filter((input) => !acceptedIds.has(input.id));
    if (items.length < queue.items.length) {
      this.store.saveAgentInputQueue(queue.sessionId, {
        ...queue,
        items,
        updatedAt: new Date().toISOString(),
      });
    }
  }

  public removeAgentInput(id: string): boolean {
    if (!this.currentSession) return false;
    const sessionId = this.currentSession.id;
    const current = this.store.getAgentInputQueue(sessionId);
    if (!current) return false;
    const items = current.items.filter((item) => item.id !== id);
    if (items.length === current.items.length) return false;
    this.store.saveAgentInputQueue(sessionId, {
      ...current,
      items,
      updatedAt: new Date().toISOString(),
    });
    this.logEvent("agent_input_removed", { id });
    return true;
  }

  /** Update user-editable queue fields while retaining ownership and provenance. */
  public updateAgentInput(
    id: string,
    patch: { text?: string; mode?: QueuedAgentInput["mode"] },
  ): QueuedAgentInput | undefined {
    if (!this.currentSession) return undefined;
    const sessionId = this.currentSession.id;
    const current = this.store.getAgentInputQueue(sessionId);
    if (!current) return undefined;
    const index = current.items.findIndex((item) => item.id === id);
    if (index < 0) return undefined;
    const existing = current.items[index];
    const updated = QueuedAgentInputSchema.parse({
      ...existing,
      ...(patch.text !== undefined ? { text: patch.text } : {}),
      ...(patch.mode !== undefined ? { mode: patch.mode } : {}),
    });
    const items = [...current.items];
    items[index] = updated;
    this.store.saveAgentInputQueue(sessionId, {
      ...current,
      items,
      updatedAt: new Date().toISOString(),
    });
    this.logEvent("agent_input_updated", {
      id: updated.id,
      mode: updated.mode,
      source: updated.source,
      attachmentCount: updated.attachments.length,
    });
    return updated;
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
    const sessionId = this.currentSession.id;
    const current = this.store.getAgentInputQueue(sessionId);
    if (!current) return undefined;
    const fromIndex = current.items.findIndex((item) => item.id === id);
    if (fromIndex < 0) return undefined;
    const toIndex = fromIndex + (direction === "up" ? -1 : 1);
    if (toIndex < 0 || toIndex >= current.items.length) return undefined;
    const items = [...current.items];
    const [input] = items.splice(fromIndex, 1);
    items.splice(toIndex, 0, input);
    this.store.saveAgentInputQueue(sessionId, {
      ...current,
      items,
      updatedAt: new Date().toISOString(),
    });
    this.logEvent("agent_input_moved", {
      id: input.id,
      mode: input.mode,
      source: input.source,
      fromIndex,
      toIndex,
    });
    return { input, fromIndex, toIndex };
  }

  public clearAgentInputQueue(): number {
    if (!this.currentSession) return 0;
    const sessionId = this.currentSession.id;
    const current = this.store.getAgentInputQueue(sessionId);
    const count = current?.items.length || 0;
    if (count === 0) return 0;
    this.store.saveAgentInputQueue(sessionId, {
      ...current,
      items: [],
      updatedAt: new Date().toISOString(),
    });
    this.logEvent("agent_input_queue_cleared", { count });
    return count;
  }

  public saveTaskPlan(
    items: TaskPlanItem[],
    goal?: string,
  ): TaskPlan | undefined {
    if (!this.currentSession) return undefined;
    const plan = TaskPlanSchema.parse({
      sessionId: this.currentSession.id,
      goal: goal?.trim() || this.currentSession.goal,
      items,
      updatedAt: new Date().toISOString(),
    });
    const saved = this.store.saveTaskPlan(this.currentSession.id, plan);
    this.logEvent("task_plan_updated", {
      itemCount: saved.items.length,
      completedCount: saved.items.filter((item) => item.status === "completed")
        .length,
    });
    return saved;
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
    options: { attempt?: number; activeToolCallId?: string } = {},
  ): RunJournal | undefined {
    if (!this.currentSession) return undefined;
    const previous = this.store.getRunJournal(this.currentSession.id);
    const now = new Date().toISOString();
    const startsNewRun = state === "running"
      && phase === "initializing"
      && (!previous
        || ["completed", "failed", "aborted", "interrupted"].includes(
          previous.state,
        ));
    return this.store.saveRunJournal(this.currentSession.id, {
      schemaVersion: 1,
      sessionId: this.currentSession.id,
      state,
      phase,
      attempt: options.attempt ?? previous?.attempt ?? 0,
      activeToolCallId: options.activeToolCallId,
      startedAt: startsNewRun ? now : previous?.startedAt || now,
      updatedAt: now,
      recoveryCount: previous?.recoveryCount || 0,
    });
  }

  public getRunJournal(): RunJournal | undefined {
    if (!this.currentSession) return undefined;
    return this.store.getRunJournal(this.currentSession.id);
  }

  /** Describe conservative repairs made while resuming an interrupted run. */
  public getRecoveryReport(): SessionRecoveryReport | undefined {
    return this.recoveryReport;
  }

  private repairInterruptedToolCalls(recoveredAt: string): number {
    const result = recoverToolHistory(this.getHistory(), recoveredAt);
    if (result.repairedToolCalls > 0) this.saveHistory(result.history);
    return result.repairedToolCalls;
  }

  private resetInterruptedPlanItems(recoveredAt: string): number {
    const plan = this.getTaskPlan();
    if (!plan) return 0;
    let resetPlanItems = 0;
    const items = plan.items.map((item) => {
      if (item.status !== "in_progress") return item;
      resetPlanItems++;
      return { ...item, status: "pending" as const, updatedAt: recoveredAt };
    });
    if (resetPlanItems > 0) {
      this.store.saveTaskPlan(this.currentSession!.id, { ...plan, items });
    }
    return resetPlanItems;
  }
}
