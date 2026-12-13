import {
  closeSync,
  constants,
  fdatasyncSync,
  fstatSync,
  lstatSync,
  openSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { z } from "zod";
import { readBoundedRegularFile, replacePrivateFileAtomically } from "@cobun-oven/shared";
import type { StoredHistoryMessage } from "../types.js";
import { AssistantReplyContent } from "./AssistantReplyContent.js";

const ChatHeader = z.object({
  version: z.literal(1),
  userId: z.string().min(1),
  turnId: z.string().min(1).max(100),
  model: z.string().min(1).max(1024),
  id: z.string().uuid(),
  createdAt: z.iso.datetime(),
}).strict();
const AgentHeader = z.object({
  version: z.literal(2),
  parentId: z.string().min(1),
  parentRole: z.enum(["system", "assistant", "user", "tool"]),
  model: z.string().min(1),
  id: z.string().min(1),
  createdAt: z.iso.datetime(),
}).strict();
const Header = z.discriminatedUnion("version", [ChatHeader, AgentHeader]);
const BlockIndex = z.number().int().nonnegative().max(1_000_000);
const AgentDelta = z.union([
  z.object({
    thinking: z.string(),
    signature: z.string().optional(),
    blockIndex: BlockIndex.optional(),
  }).strict(),
  z.object({ text: z.string(), blockIndex: BlockIndex }).strict(),
]);
export type StreamingReplyIdentity =
  | Omit<z.infer<typeof ChatHeader>, "version">
  | Omit<z.infer<typeof AgentHeader>, "version">;
export const STREAMING_REPLY_FILE = "reply.current.jsonl";
const MAX_BYTES = 256 * 1024 * 1024;

/** Append-only recovery file for the single reply being streamed under the session writer lock. */
export class StreamingReplyJournal {
  private descriptor?: number;
  private closed = false;
  private bytes = 0;
  private syncedBytes = 0;
  private syncedAt = 0;
  private opened?: { dev: number; ino: number };
  constructor(
    private readonly file: string,
    private readonly identity: StreamingReplyIdentity,
    private readonly assertWriter: () => void,
  ) {}

  /** Write a whole framed delta before publishing it. The OS retains completed writes on process death. */
  public append(text: string, blockIndex?: number): void {
    if (blockIndex !== undefined && !("parentId" in this.identity))
      throw Error("A chat reply journal accepts only unindexed text.");
    if (text) this.write(blockIndex === undefined ? text : { text, blockIndex });
  }

  /** Preserve the provider's reasoning block and signature in the same order as the live reply. */
  public appendThinking(thinking: string, signature?: string, blockIndex?: number): void {
    if (!("parentId" in this.identity)) throw Error("A chat reply journal accepts only text.");
    if (thinking || signature) this.write({ thinking, signature, blockIndex });
  }

  private write(delta: string | z.infer<typeof AgentDelta>): void {
    this.assertWriter();
    if (this.closed) throw Error("Cannot append to a closed reply journal.");
    if (this.descriptor === undefined) {
      const version = "parentId" in this.identity ? 2 : 1;
      const header = JSON.stringify(Header.parse({ ...this.identity, version })) + "\n";
      replacePrivateFileAtomically(this.file, header);
      const fd = openSync(
        this.file,
        constants.O_WRONLY | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0),
      );
      try {
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.nlink !== 1) throw Error("Invalid streaming reply file.");
        this.opened = { dev: stat.dev, ino: stat.ino };
        this.descriptor = fd;
        this.bytes = stat.size;
      } catch (error) {
        closeSync(fd);
        throw error;
      }
    }
    const line = JSON.stringify(delta) + "\n";
    const nextBytes = this.bytes + Buffer.byteLength(line);
    if (nextBytes > MAX_BYTES) throw Error("The reply exceeded the history journal size limit.");
    writeFileSync(this.descriptor, line, "utf8");
    this.bytes = nextBytes;
    const now = Date.now();
    if (now - this.syncedAt >= 1000 || this.bytes - this.syncedBytes >= 65536) {
      fdatasyncSync(this.descriptor);
      this.syncedAt = now;
      this.syncedBytes = this.bytes;
    }
  }

  public close(): void {
    this.closed = true;
    if (this.descriptor === undefined) return;
    closeSync(this.descriptor);
    this.descriptor = undefined;
  }

  /** The caller has committed the final history snapshot, including any recoverable text. */
  public discard(): void {
    this.close();
    if (this.opened) {
      this.assertWriter();
      const current = lstatSync(this.file, { throwIfNoEntry: false });
      if (current && current.dev === this.opened.dev && current.ino === this.opened.ino)
        rmSync(this.file, { force: true });
      this.opened = undefined;
      this.bytes = 0;
    }
  }

  /** Replay only complete frames belonging to the exact parent message at the end of history. */
  public static read(
    file: string,
    parent: StoredHistoryMessage | undefined,
  ): StoredHistoryMessage | undefined {
    if (!parent) return undefined;
    const raw = readBoundedRegularFile(file, MAX_BYTES);
    if (!raw) return undefined;
    let end = raw.indexOf("\n");
    if (end < 0) return undefined;
    const header = Header.parse(JSON.parse(raw.slice(0, end)));
    if (header.version === 1) {
      if (
        parent.role !== "user" || header.userId !== parent.id
        || header.turnId !== parent.metadata?.turnId
      )
        return undefined;
    } else if (header.parentId !== parent.id || header.parentRole !== parent.role) return undefined;
    const reply = new AssistantReplyContent();
    let start = end + 1;
    while ((end = raw.indexOf("\n", start)) !== -1) {
      const delta: unknown = JSON.parse(raw.slice(start, end));
      if (typeof delta === "string") reply.append({ type: "text_delta", text: delta });
      else if (header.version === 2) {
        const frame = AgentDelta.parse(delta);
        if ("thinking" in frame) {
          reply.append({
            type: "thinking_delta",
            text: frame.thinking,
            signature: frame.signature,
            blockIndex: frame.blockIndex,
          });
        } else {
          reply.append({ type: "text_delta", text: frame.text, blockIndex: frame.blockIndex });
        }
      } else throw Error("Invalid streaming reply record.");
      start = end + 1;
    }
    const content = reply.entries().map(({ block }) => block);
    if (!content.length) return undefined;
    return {
      id: header.id,
      role: "assistant",
      createdAt: header.createdAt,
      content,
      metadata: {
        model: header.model,
        completionStatus: "interrupted",
        ...(header.version === 1 ? { turnId: header.turnId } : { incomplete: true }),
      },
    };
  }
}
