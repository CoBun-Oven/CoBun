import type { IndexWorkOptions } from "./IndexPolicy.js";
import { basename } from "node:path";
import { ConfigLoader } from "@cobun-oven/config";
import {
  currentIndexDirectory,
  indexWorkspaceScope,
  type IndexWorkspaceScope,
  readBoundedRegularFileAsync,
  resolveSafePath,
  tryAcquireLocalWriterLock,
} from "@cobun-oven/shared";
import { getCoBunCachePath, withIndexDirectory } from "../cachePaths.js";
import { JSVectorStore, type Document } from "../search/VectorStore.js";
import { EmbeddingCache } from "./EmbeddingCache.js";
import { resolveEmbeddingProfile } from "./EmbeddingProfile.js";
import { publishIndex, type IndexRunResult } from "./IndexPublication.js";
import { readIndexFreshness, writeIndexFreshness } from "./IndexFreshness.js";
import {
  embeddingReadyAt,
  parseSymbolIndex,
  SYMBOL_INDEX_MAX_BYTES,
  writeSymbols,
} from "./SymbolIndexSnapshot.js";

const EMBEDDING_BATCH_MAX_ITEMS = 64;
const EMBEDDING_BATCH_MAX_CHARS = 120_000;
const EMBEDDING_RETRY_DELAY_MS = 30_000;
const EMBEDDING_REQUEST_TIMEOUT_MS = 3_000;
const EMBEDDING_BATCHES_PER_PASS = 8;

function embeddingBatches(texts: string[]): string[][] {
  const batches: string[][] = [];
  let current: string[] = [];
  let characters = 0;
  for (const text of texts) {
    if (
      current.length > 0
      && (current.length >= EMBEDDING_BATCH_MAX_ITEMS
        || characters + text.length > EMBEDDING_BATCH_MAX_CHARS)
    ) {
      batches.push(current);
      current = [];
      characters = 0;
    }
    current.push(text);
    characters += text.length;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/** Fill a bounded set of vectors for an already searchable generation. */
export async function enrichIndexSnapshot(
  cwd: string,
  scope: IndexWorkspaceScope,
  generationId: string,
  options: IndexWorkOptions,
): Promise<IndexRunResult> {
  const directory = currentIndexDirectory(scope);
  if (directory === scope.root || basename(directory) !== generationId)
    return { status: "unchanged", generationId, completedAt: Date.now() };

  // Coalesce paid work across processes without blocking a lexical publisher.
  const release = tryAcquireLocalWriterLock(resolveSafePath(scope.root, "index-embeddings.sqlite"));
  if (!release)
    return {
      status: "unchanged",
      generationId,
      completedAt: Date.now(),
      embeddingReadyAt: Date.now() + 1_000,
    };
  try {
    return await enrichLockedSnapshot(cwd, scope, generationId, directory, options);
  } finally {
    release();
  }
}

async function enrichLockedSnapshot(
  cwd: string,
  scope: IndexWorkspaceScope,
  generationId: string,
  directory: string,
  options: IndexWorkOptions,
): Promise<IndexRunResult> {
  const { signal } = options;
  const unchanged = (): IndexRunResult => ({
    status: "unchanged",
    generationId,
    completedAt: Date.now(),
  });
  const isCurrent = () =>
    indexWorkspaceScope(cwd).checkout === scope.checkout
    && currentIndexDirectory(scope) === directory;
  signal?.throwIfAborted();
  if (!isCurrent()) return unchanged();
  const embedding = options.policy
    ? options.policy.embedding
    : resolveEmbeddingProfile(ConfigLoader.loadSync(cwd));
  if (!embedding?.provider.embed) return unchanged();

  const store = new JSVectorStore(cwd, embedding.model, embedding.space);
  const index = await withIndexDirectory(cwd, directory, async () => {
    if ((await readIndexFreshness(cwd)).state === "damaged") return undefined;
    const raw = await readBoundedRegularFileAsync(
      getCoBunCachePath(cwd, "symbols.json"),
      SYMBOL_INDEX_MAX_BYTES,
    );
    const index = raw && parseSymbolIndex(cwd, raw);
    if (
      !index || index.embeddingSpace !== embedding.space
      || (index.embeddingRetryAt ?? 0) > Date.now()
    ) return undefined;
    await store.load();
    return index;
  });
  signal?.throwIfAborted();
  if (!index || !store.hasValidCache()) return unchanged();

  // Request vectors from the published chunks without holding the index writer lock.
  const documents = store.getDocuments().filter(doc =>
    Object.hasOwn(index.files, doc.metadata.filePath)
  );
  const missing = documents.filter(doc => !doc.vector);
  let dimension = documents.find(doc => doc.vector)?.vector?.length;
  const vectorsByText = new Map<string, number[]>();
  let failed = false;
  const batches = embeddingBatches([...new Set(missing.map(doc => doc.text))]);
  for (const batch of batches.slice(0, EMBEDDING_BATCHES_PER_PASS)) {
    signal?.throwIfAborted();
    if (!isCurrent()) return unchanged();
    const timeout = AbortSignal.timeout(EMBEDDING_REQUEST_TIMEOUT_MS);
    const abortSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      const vectors = await embedding.provider.embed(batch, {
        model: embedding.model,
        abortSignal,
      });
      dimension ??= vectors[0]?.length;
      if (
        !dimension || vectors.length !== batch.length
        || vectors.some(vector => vector.length !== dimension)
      )
        throw Error("Embedding response does not match the requested batch.");
      for (const [i, vector] of vectors.entries()) vectorsByText.set(batch[i], vector);
    } catch {
      signal?.throwIfAborted();
      failed = true;
      break;
    }
  }
  const enriched: Document[] = [];
  const stillPending = new Set<string>();
  for (const doc of missing) {
    const vector = vectorsByText.get(doc.text);
    if (vector) enriched.push({ ...doc, vector });
    else stillPending.add(doc.metadata.filePath);
  }
  let changed = enriched.length > 0 || failed;
  for (const [file, metadata] of Object.entries(index.files)) {
    if (metadata.pendingEmbedding && !stillPending.has(file)) {
      delete metadata.pendingEmbedding;
      changed = true;
    } else if (!metadata.pendingEmbedding && stillPending.has(file)) {
      metadata.pendingEmbedding = true;
      changed = true;
    }
  }
  if (!changed) return unchanged();
  if (failed) index.embeddingRetryAt = Date.now() + EMBEDDING_RETRY_DELAY_MS;
  else delete index.embeddingRetryAt;

  // Compare the generation under the writer lock before touching any staged files.
  const result = await publishIndex(
    cwd,
    async () => {
      const prior = await withIndexDirectory(cwd, directory, () => readIndexFreshness(cwd));
      if (prior.state === "damaged") return false;
      if (enriched.length > 0) {
        const writer = new JSVectorStore(cwd, embedding.model, embedding.space);
        await writer.addDocuments(enriched);
        const cache = new EmbeddingCache(cwd, embedding.model, embedding.space);
        cache.initialize();
        for (const [key, vector] of vectorsByText) cache.set(key, vector);
        cache.save();
      }
      await writeSymbols(cwd, index);
      if (prior.state === "valid")
        await writeIndexFreshness(cwd, prior.receipt.inputFingerprint, embeddingReadyAt(index));
      return true;
    },
    options,
    scope,
    generationId,
  );
  return {
    ...result,
    completedAt: Date.now(),
    ...(result.status === "published" ? { embeddingReadyAt: embeddingReadyAt(index) } : {}),
  };
}
