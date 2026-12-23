import { randomUUID } from "node:crypto";
import { promises as fs, constants, existsSync, lstatSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  INDEX_CHECKOUT_FILE,
  indexMatchesCheckout,
  indexWorkspaceScope,
  type IndexWorkspaceScope,
  tryAcquireLocalWriterLock,
  publishedIndexDirectory,
  resolveSafePath,
} from "@cobun-oven/shared";
import { withIndexDirectory } from "../cachePaths.js";
import { INDEX_CACHE_FILES } from "./IndexFreshness.js";

const generationName = /^index-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export type IndexPublicationStatus = "published" | "unchanged" | "skipped" | "aborted" | "failed";

export interface IndexPublicationResult {
  status: IndexPublicationStatus;
  generationId?: string;
  previousGenerationId?: string;
  reason?: string;
}

export interface IndexRunResult extends IndexPublicationResult {
  completedAt: number;
  /** Earliest time at which this generation can request its remaining vectors. */
  embeddingReadyAt?: number;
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

/** Inspect publication metadata without starting an indexer or asserting live freshness. */
export function inspectPublishedIndex(cwd: string):
  | { source: "disk"; state: "published"; publishedGenerationId?: string }
  | { source: "disk"; state: "unavailable"; degradedReason: string }
  | undefined
{
  if (!existsSync(cwd)) return undefined;
  const unavailable = {
    source: "disk",
    state: "unavailable",
    degradedReason: "Workspace index publication metadata is missing or unreadable.",
  } as const;
  try {
    const scope = indexWorkspaceScope(cwd);
    const { root } = scope;
    if (!existsSync(root)) return undefined;
    const directory = publishedIndexDirectory(root);
    const hasPointer = !!lstatSync(resolveSafePath(root, "index-current"), {
      throwIfNoEntry: false,
    });
    if (
      hasPointer
      && (directory === root || !lstatSync(directory, { throwIfNoEntry: false })?.isDirectory())
    ) return unavailable;
    if (!indexMatchesCheckout(scope, directory))
      return { ...unavailable, degradedReason: "Workspace index belongs to a previous checkout." };
    const symbols = lstatSync(resolveSafePath(directory, "symbols.json"), {
      throwIfNoEntry: false,
    });
    if (!symbols && !hasPointer) return undefined;
    if (!symbols?.isFile() || !symbols.size) return unavailable;
    return {
      source: "disk",
      state: "published",
      ...(hasPointer ? { publishedGenerationId: basename(directory) } : {}),
    };
  } catch {
    return unavailable;
  }
}

/** Serialize scans across processes and publish their private output with a single rename. */
export async function publishIndex(
  cwd: string,
  build: () => Promise<boolean>,
  options: PublishIndexOptions & { reusePrevious?: (sameCheckout: boolean) => Promise<boolean> } =
    {},
  expectedScope?: IndexWorkspaceScope,
  expectedGenerationId?: string,
): Promise<IndexPublicationResult> {
  const scope = indexWorkspaceScope(cwd);
  const { root } = scope;
  const changedCheckout = () => indexWorkspaceScope(cwd).checkout !== scope.checkout;
  if (options.signal?.aborted) {
    return {
      status: "aborted",
      previousGenerationId: currentPublishedGenerationId(root),
      reason: "Cancelled before acquiring index write lock.",
    };
  }
  if (expectedScope && expectedScope.checkout !== scope.checkout) {
    return { status: "skipped", reason: "Workspace checkout changed before indexing began." };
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
    if (changedCheckout()) {
      return {
        status: "skipped",
        reason: "Workspace checkout changed while waiting for index write lock.",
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
  let previousGenerationId: string | undefined;
  try {
    const previous = publishedIndexDirectory(root);
    previousGenerationId = currentPublishedGenerationId(root);
    if (options.signal?.aborted) {
      return {
        status: "aborted",
        generationId: previousGenerationId,
        previousGenerationId,
        reason: "Cancelled before building index.",
      };
    }
    const switched = (): IndexPublicationResult => ({
      status: "skipped",
      generationId: previousGenerationId,
      previousGenerationId,
      reason: "Workspace checkout changed during index scan.",
    });
    if (changedCheckout()) return switched();
    if (expectedGenerationId && previousGenerationId !== expectedGenerationId)
      return {
        status: "skipped",
        generationId: previousGenerationId,
        previousGenerationId,
        reason: "A newer index generation was published.",
      };
    const generations = resolveSafePath(root, "index-generations");
    const probe = options.reusePrevious;
    if (previousGenerationId && probe) {
      const sameCheckout = indexMatchesCheckout(scope, previous);
      const reuse = await withIndexDirectory(cwd, previous, () => probe(sameCheckout));
      if (reuse && sameCheckout) {
        options.signal?.throwIfAborted();
        if (changedCheckout() || publishedIndexDirectory(root) !== previous) return switched();
        await reapOldGenerations(generations, previous, previous);
        return { status: "unchanged", generationId: previousGenerationId, previousGenerationId };
      }
    }

    options.signal?.throwIfAborted();
    if (changedCheckout()) return switched();
    await fs.mkdir(generations, { recursive: true, mode: 0o700 });
    const name = "index-" + randomUUID();
    const directory = join(generations, name);
    await fs.mkdir(directory, { mode: 0o700 });
    stage = directory;
    if (previous !== root && (await fs.stat(previous).catch(() => undefined))?.isDirectory()) {
      const targetStage = directory;
      await Promise.all(
        INDEX_CACHE_FILES.map(async (file) => {
          const source = join(previous, file);
          const stat = await fs.lstat(source).catch((error) => {
            if (error.code !== "ENOENT") throw error;
          });
          if (stat?.isFile()) {
            await fs.copyFile(
              resolveSafePath(cwd, source),
              join(targetStage, file),
              constants.COPYFILE_FICLONE,
            );
          }
        }),
      );
    }
    options.signal?.throwIfAborted();
    const changed = await withIndexDirectory(cwd, stage, build, true);
    options.signal?.throwIfAborted();
    if (changedCheckout()) return switched();
    let result: IndexPublicationResult;
    if (changed || !indexMatchesCheckout(scope, previous)) {
      if (scope.git)
        await fs.writeFile(join(stage, INDEX_CHECKOUT_FILE), scope.checkout, {
          flag: "wx",
          mode: 0o600,
          flush: true,
        });
      const pointer = join(stage, "pointer.tmp");
      await fs.writeFile(pointer, name, { flag: "wx", mode: 0o600, flush: true });
      // A sharing violation must leave the old pointer in place. Never move it aside.
      options.signal?.throwIfAborted();
      if (changedCheckout()) return switched();
      await fs.rename(pointer, resolveSafePath(root, "index-current"));
      stage = undefined;
      result = { status: "published", generationId: name, previousGenerationId };
    } else {
      result = {
        status: "unchanged",
        generationId: previousGenerationId,
        previousGenerationId,
      };
    }
    await reapOldGenerations(
      generations,
      previous,
      result.status === "published" ? directory : previous,
      stage,
    );
    return result;
  } catch (error) {
    if (options.signal?.aborted) {
      return {
        status: "aborted",
        generationId: previousGenerationId,
        previousGenerationId,
        reason: "Cancelled before publishing index.",
      };
    }
    throw error;
  } finally {
    try {
      if (stage) await fs.rm(stage, { recursive: true, force: true });
    } finally {
      release();
    }
  }
}

async function reapOldGenerations(
  generations: string,
  previous: string,
  current: string,
  stage?: string,
): Promise<void> {
  // Retention is retried by later scans and must not obscure a committed pointer.
  try {
    for (const entry of await fs.readdir(generations, { withFileTypes: true })) {
      const path = join(generations, entry.name);
      if (
        !entry.isDirectory() || !generationName.test(entry.name)
        || path === previous || path === current || path === stage
      ) continue;
      if (Date.now() - (await fs.stat(path)).mtimeMs > 60000)
        await fs.rm(path, { recursive: true, force: true });
    }
  } catch {
    // An open reader or partial cleanup can leave this directory for a later pass.
  }
}
