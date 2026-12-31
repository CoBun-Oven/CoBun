import { SessionStore, type SessionMetadataPatch } from "./SessionStore.js";
import type { Session, SessionModels, SessionRecoveryReport } from "./types.js";

/** Own the active writer and carry composer choices from a private draft to a stored session. */
export class SessionLifecycle {
  protected readonly store: SessionStore;
  protected currentSession?: Session;
  protected draft?: Session;
  protected historyRevision = 0;
  private recoveryReport?: SessionRecoveryReport;

  constructor(
    cwd: string,
    sessionRootPath = ".cobun/sessions",
    protected readonly claimOwnership = false,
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
    options?: { beforeCompaction?: boolean; upToMessageIndex?: number },
  ): Session | undefined {
    const id = this.currentSession?.id;
    return id ? this.forkSessionById(id, title, options) : undefined;
  }

  /** Branch any stored session (optionally sliced up to an inclusive history index) into a new session. */
  public forkSessionById(
    sourceSessionId: string,
    title?: string,
    options?: { beforeCompaction?: boolean; upToMessageIndex?: number },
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

  /** Read only routing metadata, including unpublished drafts. */
  public getSessionModels(): SessionModels {
    const { autoModel, imageModel, videoModel } = this.draft ?? this.currentSession ?? {};
    return structuredClone({ autoModel, imageModel, videoModel });
  }

  /** Keep a draft private until submission and never edit another conversation. */
  public setSessionMedia(
    id: string,
    key: "imageModel" | "videoModel",
    choice: SessionModels["imageModel"],
  ): boolean {
    if (this.draft?.id === id) {
      this.draft[key] = structuredClone(choice);
      return true;
    }
    return this.currentSession?.id === id && this.updateMetadata(id, { [key]: choice });
  }

  /** Describe conservative repairs made while resuming an interrupted run. */
  public getRecoveryReport(): SessionRecoveryReport | undefined {
    return this.recoveryReport && { ...this.recoveryReport };
  }
}
