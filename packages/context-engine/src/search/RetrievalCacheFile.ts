import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { dirname } from "node:path";

const pending = new Map<string, Promise<void>>();

async function inWriteOrder(path: string, operation: () => Promise<void>): Promise<void> {
  const previous = pending.get(path);
  const current = (previous ?? Promise.resolve()).then(operation, operation);
  pending.set(path, current);
  try {
    await current;
  } finally {
    if (pending.get(path) === current) pending.delete(path);
  }
}

/** Snapshot a retrieval index now and atomically publish it after earlier writes to this path. */
export async function saveRetrievalCache(
  path: string,
  value: object,
  maxBytes: number,
): Promise<void> {
  const snapshot = JSON.stringify(value);
  if (Buffer.byteLength(snapshot) > maxBytes)
    throw new Error("Retrieval cache exceeds its read limit.");
  await inWriteOrder(path, async () => {
    await fs.mkdir(dirname(path), { recursive: true });
    const temporary = path + ".tmp-" + randomUUID();
    try {
      await fs.writeFile(temporary, snapshot, { flag: "wx", mode: 0o600 });
      await fs.rename(temporary, path);
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => undefined);
    }
  });
}

/** Delete the snapshot after any earlier writes by this process have settled. */
export function clearRetrievalCache(path: string): Promise<void> {
  return inWriteOrder(path, () => fs.rm(path, { force: true }));
}
