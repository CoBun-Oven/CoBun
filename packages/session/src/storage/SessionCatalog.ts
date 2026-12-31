import { CompactionCopy } from "../history/CompactionCopy.js";
import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { publishSessionDirectory } from "./SessionPublication.js";
import { syncParentDirectory, writeSessionSnapshot } from "./SessionSnapshot.js";
import {
  SessionSchema,
  SessionModelsSchema,
  type SessionModels,
  SessionUsageSchema,
  StoredHistorySchema,
  type Session,
  type SessionUsage,
  type StoredHistoryMessage,
} from "../types.js";
import type { SessionStorage } from "./SessionStorage.js";
const MetadataPatchSchema = SessionSchema.pick({
  autoModel: true,
  imageModel: true,
  videoModel: true,
  title: true,
  goal: true,
  status: true,
  provider: true,
  model: true,
  pinnedAt: true,
  archivedAt: true,
}).partial().strict();
export type SessionMetadataPatch = Partial<
  Pick<
    Session,
    | keyof SessionModels
    | "title"
    | "goal"
    | "status"
    | "provider"
    | "model"
    | "pinnedAt"
    | "archivedAt"
  >
>;

const SessionCreationInputSchema = SessionSchema.pick({
  provider: true,
  model: true,
});

/** Creation, fork provenance, metadata and inventory share one publication protocol. */
export class SessionCatalog {
  constructor(
    private readonly storage: SessionStorage,
    private readonly getHistory: (id: string) => StoredHistoryMessage[],
  ) {}
  public createSession(provider: string, model: string, claimOwnership = false): Session {
    return this.createWithHistory(provider, model, claimOwnership);
  }

  /** Allocate an identity without creating a directory or publishing a sidebar entry.
   * Concurrent drafts cannot rely on the short name generator or hold a writer lock while idle.
   */
  public prepareDraft(provider: string, model: string): Session {
    const suffix = randomBytes(16).toString("hex").replace(
      /[0-9]/g,
      n => String.fromCharCode(103 + Number(n)),
    );
    return this.metadata("sess_draft-" + suffix + "-001", { provider, model });
  }

  private metadata(
    id: string,
    creation: { provider: string; model: string },
    fork?: Pick<Session, "title" | "goal" | "forkedFrom">,
  ): Session {
    const now = new Date().toISOString();
    return SessionSchema.parse({
      id,
      cwd: this.storage.cwd,
      title: fork?.title ?? "New CoBun Session",
      goal: fork?.goal,
      forkedFrom: fork?.forkedFrom,
      status: "active",
      createdAt: now,
      updatedAt: now,
      ...creation,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalCostEstimate: 0,
      costEstimateKnown: true,
    });
  }

  /** Publish under the identity already bound to the composer and event stream. */
  public publishDraft(draft: Session, claimOwnership: boolean): Session {
    return this.createWithHistory(
      draft.provider,
      draft.model,
      claimOwnership,
      undefined,
      draft.id,
      SessionModelsSchema.parse(draft),
    );
  }

  /** Copy a committed history and its provenance, including an optional inclusive cutoff. */
  public forkSession(sourceId: string, options: {
    title?: string;
    beforeCompaction?: boolean;
    upToMessageIndex?: number;
    claimOwnership?: boolean;
    surface: "chat" | "task";
  }): Session | undefined {
    // History reads already retry across journal rotation. Recheck source metadata around the read
    // so a viewer can fork a live session without acquiring its long-lived writer lock.
    for (let attempt = 0; attempt < 3; attempt++) {
      const source = this.getSession(sourceId);
      if (!source) return undefined;
      const history = options.beforeCompaction
        ? new CompactionCopy(this.storage).load(sourceId)
        : this.getHistory(sourceId);
      const current = this.getSession(sourceId);
      if (!current) return undefined;
      if (JSON.stringify(current) !== JSON.stringify(source)) continue;
      const index = options.upToMessageIndex;
      const cutoff = index !== undefined && Number.isInteger(index) && index >= 0
        ? Math.min(index, history.length - 1)
        : undefined;
      const defaultTitle = options.surface === "chat"
        ? source.title || "Chat"
        : source.title && source.title !== "New CoBun Session"
        ? source.title
        : "Session";
      return this.createWithHistory(
        source.provider,
        source.model,
        options.claimOwnership ?? false,
        {
          title: (options.title?.trim() || defaultTitle + " (fork)").slice(0, 120),
          goal: source.goal,
          forkedFrom: {
            sessionId: sourceId,
            ...(source.title ? { title: source.title.slice(0, 120) } : {}),
            ...(cutoff !== undefined && cutoff >= 0 ? { messageIndex: cutoff } : {}),
          },
          history: cutoff === undefined ? history : history.slice(0, cutoff + 1),
        },
      );
    }
    throw Error("The source session changed while copying. Retry the fork.");
  }

  private createWithHistory(
    provider: string,
    model: string,
    claimOwnership: boolean,
    fork?: Pick<Session, "title" | "goal" | "forkedFrom"> & { history: StoredHistoryMessage[] },
    draftId?: string,
    choices?: SessionModels,
  ): Session {
    const creation = SessionCreationInputSchema.parse({ provider, model });
    const root = this.storage.root();
    this.storage.ownership.reclaimDeletedSessions();
    const session = publishSessionDirectory(
      root,
      this.storage.ownership,
      claimOwnership,
      (id, directory) => {
        const created = this.metadata(id, { ...creation, ...choices }, fork);
        if (fork?.history.length)
          writeSessionSnapshot(join(directory, "history.json"), fork.history, StoredHistorySchema);
        writeSessionSnapshot(join(directory, "session.json"), created, SessionSchema);
        return created;
      },
      draftId,
    );
    syncParentDirectory(join(root, session.id));
    return session;
  }

  public getSession(id: string): Session | undefined {
    return this.storage.read(id, "session.json", SessionSchema, session => session.id);
  }

  public updateSession(session: Session): Session {
    const validated = SessionSchema.parse(session);
    return this.storage.ownership.withSessionOwnership(validated.id, () => {
      const sessionFile = join(
        this.storage.directory(validated.id),
        "session.json",
      );
      const updated = SessionSchema.parse({
        ...validated,
        updatedAt: new Date().toISOString(),
      });
      writeSessionSnapshot(sessionFile, updated, SessionSchema);
      return updated;
    });
  }

  /** Merge display and lifecycle fields with the latest stored session under its writer lock. */
  public updateMetadata(id: string, patch: SessionMetadataPatch): Session | undefined {
    return this.patchSession(id, MetadataPatchSchema.parse(patch));
  }

  /** Save accounting fields without rewriting the latest session metadata. */
  public updateUsage(id: string, usage: SessionUsage): Session | undefined {
    return this.patchSession(id, SessionUsageSchema.parse(usage));
  }

  private patchSession(
    id: string,
    patch: SessionMetadataPatch | SessionUsage,
  ): Session | undefined {
    if (!this.storage.ownership.ownsSession(id) && !this.getSession(id)) return undefined;
    return this.storage.ownership.withSessionOwnership(id, () => {
      const current = this.getSession(id);
      if (!current) return undefined;
      return this.updateSession({ ...current, ...patch });
    });
  }

  /** Enumerate readable chats. Destructive bulk operations require a complete inventory. */
  public listSessions(options: { strict?: boolean } = {}): Session[] {
    try {
      const root = this.storage.root();
      if (!lstatSync(root, { throwIfNoEntry: false })) return [];
      const sessions: Session[] = [];
      for (const id of readdirSync(root)) {
        const session = this.getSession(id);
        if (session) sessions.push(session);
        else if (
          options.strict && lstatSync(join(root, id), { throwIfNoEntry: false })
          && (id.startsWith("sess_") || existsSync(join(root, id, "session.json")))
        ) {
          throw new Error(`Could not verify CoBun chat: ${join(root, id)}`);
        }
      }
      return sessions.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    } catch (error) {
      if (options.strict) throw error;
      return [];
    }
  }
}
