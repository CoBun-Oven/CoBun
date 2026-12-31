import { lstatSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { replacePrivateFileAtomically } from "@cobun-oven/shared";
import { StoredHistorySchema } from "../types.js";
import type { SessionStorage } from "../storage/SessionStorage.js";
import { readValidatedSessionSnapshot } from "../storage/SessionSnapshot.js";

/** Keep one private, replaceable copy with the source session, never in the chat catalog. */
export class CompactionCopy {
  constructor(private readonly storage: SessionStorage) {}
  private path(id: string) {
    return join(this.storage.directory(id), "pre-compact.json");
  }
  available(id: string) {
    return lstatSync(this.path(id), { throwIfNoEntry: false })?.isFile() === true;
  }
  save(id: string, history: unknown) {
    const content = JSON.stringify(StoredHistorySchema.parse(history));
    if (Buffer.byteLength(content) > 256 * 1024 * 1024)
      throw Error("Conversation exceeds the recovery copy limit.");
    this.storage.ownership.withSessionOwnership(
      id,
      () => replacePrivateFileAtomically(this.path(id), content),
    );
  }
  load(id: string) {
    const messages = readValidatedSessionSnapshot(this.path(id), StoredHistorySchema);
    if (!messages?.length) throw Error("The pre-compaction conversation is unavailable.");
    return messages;
  }
  clear(id: string) {
    this.storage.ownership.withSessionOwnership(id, () => {
      if (this.available(id)) unlinkSync(this.path(id));
    });
  }
}
