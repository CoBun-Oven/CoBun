import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  AgentInputQueueSchema,
  MAX_QUEUED_INPUTS,
  QueuedAgentInputSchema,
  queuedInputSize,
  type QueuedAgentInput,
} from "../types.js";

const HeaderSchema = QueuedAgentInputSchema.omit({ attachments: true }).extend({
  attachmentCount: z.number().int().min(0).max(4),
});
export type QueuedInputHeader = z.infer<typeof HeaderSchema>;
export type QueueSelection = "all" | "first" | "steer";

export function queueHeader(item: QueuedAgentInput): QueuedInputHeader {
  const { id, sessionId, mode, source, text, createdAt, attachments } = item;
  return { id, sessionId, mode, source, text, createdAt, attachmentCount: attachments.length };
}

/** Read pre-split databases without upgrading them during observation. */
export function legacyQueueRows(db: DatabaseSync, sessionId: string) {
  const rows = db.prepare(
    "SELECT inputId, mode, size, payload FROM queue_items ORDER BY position LIMIT ?",
  ).all(MAX_QUEUED_INPUTS + 1);
  if (rows.length > MAX_QUEUED_INPUTS) throw Error("Invalid queued input count.");
  return rows.map(row => {
    const item = QueuedAgentInputSchema.parse(JSON.parse(String(row.payload)));
    if (
      item.sessionId !== sessionId || item.id !== row.inputId || item.mode !== row.mode
      || queuedInputSize(item) !== row.size
    )
      throw Error("Invalid queued input binding.");
    return item;
  });
}

type HeaderRow = Record<string, unknown>;

function decodeHeader(row: HeaderRow, sessionId: string) {
  const header = HeaderSchema.parse(JSON.parse(String(row.header)));
  if (header.sessionId !== sessionId || header.id !== row.inputId || header.mode !== row.mode)
    throw Error("Invalid queued input binding.");
  return header;
}

/** Fetch cheap ordered metadata without joining the image table. */
export function queueHeaders(db: DatabaseSync, sessionId: string) {
  const rows = db.prepare(
    "SELECT inputId, mode, size, header FROM queue_items ORDER BY position LIMIT ?",
  ).all(MAX_QUEUED_INPUTS + 1);
  if (rows.length > MAX_QUEUED_INPUTS) throw Error("Invalid queued input count.");
  return rows.map(row => decodeHeader(row, sessionId));
}

/** Materialize only the items the next execution boundary can actually consume. */
export function queueRows(
  db: DatabaseSync,
  sessionId: string,
  selection: QueueSelection,
  id?: string,
  mode?: QueuedAgentInput["mode"],
) {
  if (selection === "steer") mode = "steer";
  const rows = db.prepare(`SELECT q.inputId,q.mode,q.size,q.header,i.images FROM queue_items q
    LEFT JOIN queue_images i ON q.inputId=i.inputId
    WHERE (? IS NULL OR q.mode=?) AND (? IS NULL OR q.inputId=?) ORDER BY q.position LIMIT ?`)
    .all(
      mode ?? null,
      mode ?? null,
      id ?? null,
      id ?? null,
      selection === "first" ? 1 : MAX_QUEUED_INPUTS + 1,
    );
  if (rows.length > MAX_QUEUED_INPUTS) throw Error("Invalid queued input count.");
  return rows.map(row => {
    const { attachmentCount, ...header } = decodeHeader(row, sessionId);
    const attachments = QueuedAgentInputSchema.shape.attachments.parse(
      row.images === null ? [] : JSON.parse(String(row.images)),
    );
    const input = { ...header, attachments };
    if (attachmentCount !== attachments.length || queuedInputSize(input) !== row.size)
      throw Error("Queued input attachments do not match the stored message.");
    return input;
  });
}

/** Insert a validated item and any image bodies inside the caller's transaction. */
export function insertQueueRow(db: DatabaseSync, item: QueuedAgentInput, position: number) {
  db.prepare("INSERT INTO queue_items(inputId,position,size,header,mode) VALUES(?,?,?,?,?)")
    .run(item.id, position, queuedInputSize(item), JSON.stringify(queueHeader(item)), item.mode);
  if (item.attachments.length)
    db.prepare("INSERT INTO queue_images(inputId,images) VALUES(?,?)").run(
      item.id,
      JSON.stringify(item.attachments),
    );
}

/** Split bodies only under a writer reservation. Preserve queue_state and all admission receipts. */
export function initializeQueueRows(db: DatabaseSync, sessionId: string, version: 0 | 1) {
  let prior: QueuedAgentInput[] = [];
  if (version === 1) {
    prior = legacyQueueRows(db, sessionId);
    if (prior.length)
      AgentInputQueueSchema.parse({
        sessionId,
        items: prior,
        updatedAt: db.prepare("SELECT updatedAt FROM queue_state WHERE id=1").get()?.updatedAt,
      });
    db.exec("DROP TABLE queue_items");
  } else {
    db.exec(
      `CREATE TABLE queue_state(id INTEGER PRIMARY KEY CHECK(id=1), sessionId TEXT NOT NULL, updatedAt TEXT);
      CREATE TABLE queue_receipts(requestId TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, inputId TEXT, createdAt TEXT NOT NULL) WITHOUT ROWID`,
    );
    db.prepare("INSERT INTO queue_state VALUES(1,?,NULL)").run(sessionId);
  }
  db.exec(
    `CREATE TABLE queue_items(inputId TEXT PRIMARY KEY, position INTEGER NOT NULL, size INTEGER NOT NULL, header TEXT NOT NULL, mode TEXT NOT NULL) WITHOUT ROWID;
    CREATE INDEX queue_order ON queue_items(position);
    CREATE TABLE queue_images(inputId TEXT PRIMARY KEY REFERENCES queue_items(inputId) ON DELETE CASCADE, images TEXT NOT NULL) WITHOUT ROWID;
    PRAGMA user_version=2`,
  );
  for (const [position, item] of prior.entries()) insertQueueRow(db, item, position);
}
