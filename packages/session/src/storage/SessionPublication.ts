import { lstatSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { generateId } from "@cobun-oven/shared";
import { SessionOwnership, SessionOwnershipError } from "./SessionOwnership.js";
import { SessionIdSchema, type Session } from "../types.js";

/** Publish a complete session directory under a fresh ID. A dead publisher's files stay private. */
export function publishSessionDirectory(
  root: string,
  ownership: SessionOwnership,
  keepOwnership: boolean,
  prepare: (id: string, directory: string) => Session,
  draftId?: string,
): Session {
  if (draftId !== undefined) SessionIdSchema.parse(draftId);
  const staging = join(ownership.directory(), "creating");
  try {
    mkdirSync(staging, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  if (!lstatSync(staging).isDirectory()) throw Error("Invalid session creation directory.");
  // Stage names and destination IDs share the same writer lock, including on Windows.
  for (const entry of readdirSync(staging)) {
    if (!SessionIdSchema.safeParse(entry).success || ownership.ownsSession(entry)) continue;
    try {
      ownership.withSessionOwnership(
        entry,
        () => rmSync(join(staging, entry), { recursive: true, force: true }),
      );
    } catch (error) {
      if (!(error instanceof SessionOwnershipError)) throw error;
    }
  }
  for (let attempt = 0; attempt < (draftId ? 1 : 10); attempt++) {
    const id = draftId ?? generateId("sess"), destination = join(root, id);
    if (lstatSync(destination, { throwIfNoEntry: false }) || ownership.ownsSession(id)) continue;
    let release: () => void;
    try {
      release = ownership.retainSession(id);
    } catch (error) {
      if (error instanceof SessionOwnershipError) continue;
      throw error;
    }
    try {
      if (lstatSync(destination, { throwIfNoEntry: false })) continue;
      const directory = join(staging, id);
      // A different writer could have died on this ID after the cleanup scan.
      if (lstatSync(directory, { throwIfNoEntry: false })) continue;
      mkdirSync(directory, { mode: 0o700 });
      let session: Session;
      try {
        session = prepare(id, directory);
        renameSync(directory, destination);
      } catch (error) {
        rmSync(directory, { recursive: true, force: true });
        throw error;
      }
      if (keepOwnership) ownership.claimSession(id);
      return session;
    } finally {
      release();
    }
  }
  throw Error("Unable to allocate a unique CoBun session id.");
}
