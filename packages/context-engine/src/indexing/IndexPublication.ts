import { randomUUID } from "node:crypto";
import { promises as fs, constants } from "node:fs";
import { basename, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  indexCacheRoot,
  tryAcquireLocalWriterLock,
  publishedIndexDirectory,
  resolveSafePath,
} from "@cobun-oven/shared";
import { withIndexDirectory } from "../cachePaths.js";

const files = ["symbols.json", "vector_store.json", "bm25_store.json", "embedding_cache.json"];
const generationName = /^index-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export type IndexPublicationStatus = "published" | "unchanged" | "skipped" | "aborted" | "failed";

export interface IndexPublicationResult {
  status: IndexPublicationStatus;
  generationId?: string;
  previousGenerationId?: string;
  reason?: string;
}

export interface PublishIndexOptions {
  signal?: AbortSignal;
  lockTimeoutMs?: number;
  retryDelayMs?: number;
}

/** Extract the published generation directory name if a pointer generation is active. */
export function currentPublishedGenerationId(root: string): string | undefined {
  const dir = publishedIndexDirectory(root);
  if (resolve(dir) === resolve(root)) return undefined;
  const name = basename(dir);
  return generationName.test(name) ? name : undefined;
}

/** Serialize scans across processes and publish their private output with a single rename. */
export async function publishIndex(
  cwd: string,
  build: () => Promise<boolean>,
  options: PublishIndexOptions = {},
): Promise<IndexPublicationResult> {
  const root = indexCacheRoot(cwd);
  if (options.signal?.aborted) {
    return {
      status: "aborted",
      previousGenerationId: currentPublishedGenerationId(root),
      reason: "Cancelled before acquiring index write lock.",
    };
  }
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const lockPath = resolveSafePath(root, "index-writer.sqlite");
  const retryDelayMs = Math.max(5, options.retryDelayMs ?? 50);
  const deadline = options.lockTimeoutMs !== undefined
    ? Date.now() + Math.max(0, options.lockTimeoutMs)
    : undefined;
  let release = tryAcquireLocalWriterLock(lockPath);
  while (!release) {
    if (options.signal?.aborted) {
      return {
        status: "aborted",
        previousGenerationId: currentPublishedGenerationId(root),
        reason: "Cancelled while waiting for index write lock.",
      };
    }
    if (deadline !== undefined && Date.now() >= deadline) {
      return {
        status: "failed",
        previousGenerationId: currentPublishedGenerationId(root),
        reason: "Timed out waiting for index write lock.",
      };
    }
    const waitMs = deadline !== undefined
      ? Math.min(retryDelayMs, Math.max(1, deadline - Date.now()))
      : retryDelayMs;
    try {
      await delay(waitMs, undefined, { signal: options.signal });
    } catch (error: unknown) {
      if (options.signal?.aborted || (error instanceof Error && error.name === "AbortError")) {
        return {
          status: "aborted",
          previousGenerationId: currentPublishedGenerationId(root),
          reason: "Cancelled while waiting for index write lock.",
        };
      }
      throw error;
    }
    release = tryAcquireLocalWriterLock(lockPath);
  }
  let stage: string | undefined;
  try {
    const generations = resolveSafePath(root, "index-generations");
    await fs.mkdir(generations, { recursive: true, mode: 0o700 });
    const previous = publishedIndexDirectory(root);
    const previousGenerationId = currentPublishedGenerationId(root);
    if (options.signal?.aborted) {
      return {
        status: "aborted",
        generationId: previousGenerationId,
        previousGenerationId,
        reason: "Cancelled before building index.",
      };
    }
    const name = "index-" + randomUUID();
    const directory = join(generations, name);
    await fs.mkdir(directory, { mode: 0o700 });
    stage = directory;
    if (previous !== root && (await fs.stat(previous).catch(() => undefined))?.isDirectory()) {
      for (const file of files) {
        const source = resolveSafePath(previous, file);
        const stat = await fs.lstat(source).catch(error => {
          if (error.code !== "ENOENT") throw error;
        });
        if (stat?.isFile()) {
          await fs.copyFile(source, join(stage, file), constants.COPYFILE_FICLONE);
        }
      }
    }
    let result: IndexPublicationResult;
    if (await withIndexDirectory(cwd, stage, build, true)) {
      if (indexCacheRoot(cwd) !== root) {
        result = {
          status: "skipped",
          generationId: previousGenerationId,
          previousGenerationId,
          reason: "Workspace branch changed during index scan.",
        };
      } else {
        const pointer = join(stage, "pointer.tmp");
        await fs.writeFile(pointer, name, { flag: "wx", mode: 0o600, flush: true });
        // A sharing violation must leave the old pointer in place. Never move it aside.
        await fs.rename(pointer, resolveSafePath(root, "index-current"));
        stage = undefined;
        result = {
          status: "published",
          generationId: name,
          previousGenerationId,
        };
      }
    } else {
      result = {
        status: "unchanged",
        generationId: previousGenerationId,
        previousGenerationId,
      };
    }
    // Preserve recent snapshots for readers crossing publication. Reap abandoned stages on later scans.
    const current = publishedIndexDirectory(root);
    for (const entry of await fs.readdir(generations, { withFileTypes: true })) {
      const path = join(generations, entry.name);
      if (
        !entry.isDirectory() || !generationName.test(entry.name)
        || resolve(path) === resolve(previous)
        || resolve(path) === resolve(current) || path === stage
      ) continue;
      if (Date.now() - (await fs.stat(path)).mtimeMs > 60000)
        await fs.rm(path, { recursive: true, force: true });
    }
    return result;
  } finally {
    try {
      if (stage) await fs.rm(stage, { recursive: true, force: true });
    } finally {
      release();
    }
  }
}
