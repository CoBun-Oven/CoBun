import {
  initializeQueueRows,
  insertQueueRow,
  legacyQueueRows,
  queueHeader,
  queueHeaders,
  queueRows,
  type QueueSelection,
} from "./QueueRows.js";
import { createHash } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  sessionTransaction,
  openSessionDatabase,
  databaseAccess,
  type SessionDatabaseAccess,
} from "../storage/SessionDatabase.js";
import { readValidatedSessionSnapshot } from "../storage/SessionSnapshot.js";
import { TurnIdSchema } from "./TurnReceiptStore.js";
import {
  AgentInputQueueSchema,
  QueuedAgentInputSchema,
  MAX_QUEUED_INPUTS,
  MAX_QUEUED_INPUT_CHARS,
  queuedInputSize,
  type AgentInputQueue,
  type QueuedAgentInput,
} from "../types.js";

export const QueueRequestSchema = z.object({
  requestId: TurnIdSchema,
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
export interface QueueUpdate {
  text?: string;
  mode?: QueuedAgentInput["mode"];
  expectedTextRevision?: string;
  expectedQueueRevision?: string;
}

export type QueueRequest = z.infer<typeof QueueRequestSchema>;
const ReceiptSchema = QueueRequestSchema.extend({
  inputId: QueuedAgentInputSchema.shape.id.nullable(),
  createdAt: z.iso.datetime(),
});
export type QueueReceipt = z.infer<typeof ReceiptSchema>;

/** A text revision allows a mode change to proceed independently of a text edit. */
export function queueTextRevision(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** Bind a UI action to the observed order and full text without loading image bodies. */
export function queueRevision(
  items: readonly Pick<QueuedAgentInput, "id" | "mode" | "text" | "createdAt">[],
): string {
  const digest = createHash("sha256");
  // Frame each body by its UTF-16 length instead of allocating a full queue-sized JSON string.
  for (const { id, mode, text, createdAt } of items) {
    digest.update(JSON.stringify([id, mode, createdAt, text.length]));
    digest.update(text, "utf16le");
  }
  return digest.digest("hex");
}

export class QueueSnapshotConflict extends Error {
  constructor() {
    super("The queue changed. Review the current messages and try again.");
  }
}

export class QueueEditConflict extends Error {
  constructor() {
    super("The queued message changed. Reopen it before saving your edit.");
  }
}

function receipt(db: DatabaseSync, requestId: string): QueueReceipt | undefined {
  const row = db.prepare(
    "SELECT requestId, fingerprint, inputId, createdAt FROM queue_receipts WHERE requestId=?",
  ).get(requestId);
  return row && ReceiptSchema.parse(row);
}

/** Current bounded queue and immutable submission receipts commit in the same transaction. */
export class SessionInputQueue {
  private readonly access: SessionDatabaseAccess;
  constructor(location: string | SessionDatabaseAccess, private readonly sessionId: string) {
    this.access = databaseAccess(location);
  }

  private legacy(): AgentInputQueue | undefined {
    const file = join(this.access.directory, "input-queue.json");
    let present = false;
    for (const candidate of [file, file + ".bak"]) {
      if (!existsSync(candidate)) continue;
      present = true;
      const parsed = readValidatedSessionSnapshot(candidate, AgentInputQueueSchema);
      if (parsed?.sessionId === this.sessionId) return parsed;
    }
    if (present) throw Error("Cannot read the existing session input queue.");
    return undefined;
  }

  private version(db: DatabaseSync) {
    const version = db.prepare("PRAGMA user_version").get()?.user_version;
    if (version === 0) return 0 as const;
    if (version !== 1 && version !== 2)
      throw Error("Unsupported session input queue database version.");
    if (
      db.prepare("SELECT sessionId FROM queue_state WHERE id=1").get()?.sessionId !== this.sessionId
    ) {
      throw Error("Queue belongs to another session.");
    }
    return version;
  }

  private read<T>(query: (db: DatabaseSync, version: 1 | 2) => T): T | undefined {
    const db = openSessionDatabase(this.access.directory, "input-queue.sqlite", false);
    if (!db) return undefined;
    try {
      return sessionTransaction(db, "read", () => {
        const version = this.version(db);
        return version ? query(db, version) : undefined;
      });
    } finally {
      db.close();
    }
  }

  public get(): AgentInputQueue | undefined {
    const stored = this.read((db, version) => {
      const updatedAt = db.prepare("SELECT updatedAt FROM queue_state WHERE id=1").get()?.updatedAt;
      const items = version === 1
        ? legacyQueueRows(db, this.sessionId)
        : queueRows(db, this.sessionId, "all");
      if (updatedAt === null && !items.length) return null;
      return AgentInputQueueSchema.parse({ sessionId: this.sessionId, updatedAt, items });
    });
    return stored === undefined ? this.legacy() : stored ?? undefined;
  }

  /** Select without consuming. History must commit before the caller acknowledges the items. */
  public pending(selection: QueueSelection) {
    const filter = (items: QueuedAgentInput[]) =>
      selection === "first"
        ? items.slice(0, 1)
        : selection === "steer"
        ? items.filter(item => item.mode === "steer")
        : items;
    return this.read((db, version) =>
      version === 1
        ? filter(legacyQueueRows(db, this.sessionId))
        : queueRows(db, this.sessionId, selection)
    ) ?? filter(this.legacy()?.items ?? []);
  }

  /** No encoded image data crosses the status or queue-list boundary. */
  public headers() {
    return this.read((db, version) =>
      version === 1
        ? legacyQueueRows(db, this.sessionId).map(queueHeader)
        : queueHeaders(db, this.sessionId)
    ) ?? (this.legacy()?.items ?? []).map(queueHeader);
  }

  /** Count pending items without decoding image payloads. */
  public count(): number {
    return this.read(db => Number(db.prepare("SELECT count(*) AS n FROM queue_items").get()!.n))
      ?? this.legacy()?.items.length ?? 0;
  }

  public lookup(requestId: string): QueueReceipt | undefined {
    const id = TurnIdSchema.parse(requestId);
    return this.read(db => receipt(db, id));
  }

  private transaction<T>(change: (db: DatabaseSync) => T): T {
    return this.access.write(() => this.commit(change));
  }

  private commit<T>(change: (db: DatabaseSync) => T): T {
    const db = openSessionDatabase(this.access.directory, "input-queue.sqlite", true)!;
    try {
      db.exec("PRAGMA secure_delete=ON; PRAGMA foreign_keys=ON");
      const value = sessionTransaction(db, "write", () => {
        const version = this.version(db);
        if (version !== 2) {
          const old = version === 0 ? this.legacy() : undefined;
          initializeQueueRows(db, this.sessionId, version);
          if (old) this.write(db, old);
        }
        return change(db);
      });
      // Old snapshots may still be present if a previous process died just after migration.
      for (const suffix of ["", ".bak"]) {
        const file = join(this.access.directory, "input-queue.json" + suffix);
        if (existsSync(file)) {
          try {
            rmSync(file);
          } catch { /* Retry cleanup on a later write. */ }
        }
      }
      return value;
    } finally {
      db.close();
    }
  }

  private write(db: DatabaseSync, queue: AgentInputQueue): AgentInputQueue {
    db.exec("DELETE FROM queue_items");
    for (const [position, item] of queue.items.entries()) insertQueueRow(db, item, position);
    db.prepare("UPDATE queue_state SET updatedAt=? WHERE id=1").run(queue.updatedAt);
    return queue;
  }

  public replace(queue: unknown): AgentInputQueue {
    const validated = AgentInputQueueSchema.parse({
      ...(queue && typeof queue === "object" ? queue : {}),
      sessionId: this.sessionId,
    });
    return this.transaction(db => this.write(db, validated));
  }

  private touch(db: DatabaseSync) {
    db.prepare("UPDATE queue_state SET updatedAt=? WHERE id=1").run(new Date().toISOString());
  }

  /** Compare inside the same write transaction as the mutation, including after migration. */
  private checkRevision(db: DatabaseSync, expected?: string) {
    if (expected !== undefined && queueRevision(queueHeaders(db, this.sessionId)) !== expected) {
      throw new QueueSnapshotConflict();
    }
  }

  /** Select and consume a matching item under the same writer lock. */
  public take(
    mode?: QueuedAgentInput["mode"],
    id?: string,
    expectedQueueRevision?: string,
  ): QueuedAgentInput | undefined {
    return this.transaction(db => {
      this.checkRevision(db, expectedQueueRevision);
      const [item] = queueRows(db, this.sessionId, "first", id, mode);
      if (!item) return undefined;
      const deleted = db.prepare("DELETE FROM queue_items WHERE inputId=?").run(item.id);
      if (deleted.changes !== 1) throw Error("Queued input was not consumed.");
      this.touch(db);
      return item;
    });
  }

  /** Retire only the text actually committed. A mode change alone must not replay it. */
  public reconcileCommitted(revisions: ReadonlyMap<string, string>): Set<string> {
    if (!revisions.size) return new Set();
    return this.transaction(db => {
      const removed = new Set<string>();
      const remove = db.prepare("DELETE FROM queue_items WHERE inputId=?");
      for (const item of queueHeaders(db, this.sessionId)) {
        const revision = revisions.get(item.id);
        if (
          revision !== undefined && revision === queueTextRevision(item.text)
          && remove.run(item.id).changes
        ) removed.add(item.id);
      }
      if (removed.size) this.touch(db);
      return removed;
    });
  }

  /** Acknowledge a history commit as one batch, without reading the image bodies again. */
  public acknowledge(inputs: readonly QueuedAgentInput[]) {
    if (!inputs.length) return [];
    return this.transaction(db => {
      const remove = db.prepare(
        "DELETE FROM queue_items WHERE inputId=? AND mode=? AND header=? AND size=?",
      );
      const present = db.prepare("SELECT 1 FROM queue_items WHERE inputId=?");
      const consumed: QueuedAgentInput[] = [];
      for (const input of inputs) {
        if (input.sessionId !== this.sessionId)
          throw Error("Queued input belongs to another session.");
        if (
          remove.run(
            input.id,
            input.mode,
            JSON.stringify(queueHeader(input)),
            queuedInputSize(input),
          ).changes
        )
          consumed.push(input);
        else if (present.get(input.id)) throw new QueueEditConflict();
      }
      if (consumed.length) this.touch(db);
      return consumed;
    });
  }

  /** Remove the specified IDs, or the entire current queue, while retaining its admission receipts. */
  public remove(ids?: readonly string[], expectedQueueRevision?: string): number {
    return this.transaction(db => {
      this.checkRevision(db, expectedQueueRevision);
      let count = 0;
      if (ids) {
        const removeOne = db.prepare("DELETE FROM queue_items WHERE inputId=?");
        for (const id of ids) count += Number(removeOne.run(id).changes);
      } else {
        count = Number(db.prepare("DELETE FROM queue_items").run().changes);
      }
      if (count) this.touch(db);
      return count;
    });
  }

  public text(id: string): string | undefined {
    return this.headers().find(item => item.id === id)?.text;
  }

  public update(
    id: string,
    patch: QueueUpdate,
  ) {
    return this.transaction(db => {
      this.checkRevision(db, patch.expectedQueueRevision);
      const [previous] = queueRows(db, this.sessionId, "first", id);
      if (!previous) return undefined;
      if (
        patch.expectedTextRevision
        && queueTextRevision(previous.text) !== patch.expectedTextRevision
      ) throw new QueueEditConflict();
      const item = QueuedAgentInputSchema.parse({
        ...previous,
        ...(patch.text !== undefined ? { text: patch.text } : {}),
        ...(patch.mode !== undefined ? { mode: patch.mode } : {}),
      });
      const size = queuedInputSize(item);
      const others = db.prepare(
        "SELECT coalesce(sum(size),0) AS n FROM queue_items WHERE inputId<>?",
      ).get(id)!;
      if (Number(others.n) + size > MAX_QUEUED_INPUT_CHARS)
        throw Error("The queued-input snapshot exceeds the 64 MB limit.");
      db.prepare("UPDATE queue_items SET header=?, mode=?, size=? WHERE inputId=?").run(
        JSON.stringify(queueHeader(item)),
        item.mode,
        size,
        id,
      );
      this.touch(db);
      return item;
    });
  }

  public move(id: string, direction: "up" | "down", expectedQueueRevision?: string) {
    return this.transaction(db => {
      this.checkRevision(db, expectedQueueRevision);
      const order = db.prepare("SELECT inputId,position FROM queue_items ORDER BY position").all();
      const fromIndex = order.findIndex(row => row.inputId === id);
      if (fromIndex < 0) return undefined;
      const toIndex = fromIndex + (direction === "up" ? -1 : 1);
      const next = order[toIndex];
      if (!next) return undefined;
      const move = db.prepare("UPDATE queue_items SET position=? WHERE inputId=?");
      move.run(next.position, id);
      move.run(order[fromIndex].position, next.inputId);
      const [input] = queueRows(db, this.sessionId, "first", id);
      if (!input) throw Error("Queued input disappeared during reorder.");
      this.touch(db);
      return { input, fromIndex, toIndex };
    });
  }

  /** Resolve an ambiguous enqueue before sending normally. Late arrivals cannot revive a retired ID. */
  public settle(identity: QueueRequest): QueueReceipt {
    const request = QueueRequestSchema.parse(identity);
    return this.transaction(db => {
      const prior = receipt(db, request.requestId);
      if (prior) {
        if (prior.fingerprint !== request.fingerprint)
          throw Error("Queue request ID was used for different input.");
        return prior;
      }
      const retired = { ...request, inputId: null, createdAt: new Date().toISOString() };
      db.prepare("INSERT INTO queue_receipts VALUES(?,?,NULL,?)").run(
        request.requestId,
        request.fingerprint,
        retired.createdAt,
      );
      return retired;
    });
  }

  public enqueue(input: Omit<QueuedAgentInput, "sessionId">, identity?: QueueRequest) {
    const item = QueuedAgentInputSchema.parse({ ...input, sessionId: this.sessionId });
    const request = identity && QueueRequestSchema.parse(identity);
    return this.transaction(db => {
      const prior = request && receipt(db, request.requestId);
      if (prior) {
        if (prior.fingerprint !== request!.fingerprint)
          throw Error("Queue request ID was used for different input.");
        if (prior.inputId === null) throw Error("This queue request was retired.");
        return { item: { ...item, id: prior.inputId, createdAt: prior.createdAt }, replayed: true };
      }
      const counts = db.prepare(
        "SELECT count(*) AS n, coalesce(sum(size),0) AS size, coalesce(max(position),-1)+1 AS next FROM queue_items",
      ).get()!;
      if (Number(counts.n) >= MAX_QUEUED_INPUTS)
        throw Error("The follow-up queue is full (12 messages).");
      const size = queuedInputSize(item);
      if (Number(counts.size) + size > MAX_QUEUED_INPUT_CHARS)
        throw Error("The queued-input snapshot exceeds the 64 MB limit.");
      insertQueueRow(db, item, Number(counts.next));
      db.prepare("UPDATE queue_state SET updatedAt=? WHERE id=1").run(item.createdAt);
      if (request)
        db.prepare("INSERT INTO queue_receipts VALUES(?,?,?,?)").run(
          request.requestId,
          request.fingerprint,
          item.id,
          item.createdAt,
        );
      return { item, replayed: false };
    });
  }
}
