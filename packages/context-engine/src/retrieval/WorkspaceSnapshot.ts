import {
  currentIndexDirectory,
  readBoundedRegularFileAsync,
  type IndexWorkspaceScope,
} from "@cobun-oven/shared";
import { basename } from "node:path";
import { withIndexDirectory, getCoBunCachePath } from "../cachePaths.js";
import { SYMBOL_INDEX_MAX_BYTES } from "../indexing/SymbolIndexSnapshot.js";
import type { IndexRunResult } from "../indexing/SymbolIndexer.js";
import type { HybridSearchOptions, QueryEmbedding, SearchResult } from "../search/HybridSearch.js";
import type { ReferenceSource } from "../search/IndexedReferenceSource.js";

export interface RetrievalSearch {
  load(): Promise<void>;
  getIndexedReferenceSource?(): ReferenceSource | undefined;
  search(
    query: string,
    embedFn: QueryEmbedding,
    options?: HybridSearchOptions,
  ): Promise<SearchResult[]>;
}

/** All fields come from one immutable publication. Never expose a partially loaded search store. */
export interface WorkspaceSnapshot {
  readonly search: RetrievalSearch;
  readonly symbolSnapshot?: string;
  readonly directory?: string;
  readonly generationId?: string;
}

/** Resolve a publication once, and retry a bounded number of times if another writer replaces it. */
export async function loadWorkspaceSnapshot(options: {
  cwd: string;
  scope?: IndexWorkspaceScope;
  previous?: WorkspaceSnapshot;
  result: IndexRunResult;
  signal: AbortSignal;
  createSearch: () => RetrievalSearch;
  isCurrent: () => boolean;
}): Promise<WorkspaceSnapshot | undefined> {
  const { cwd, scope, previous, result, signal, createSearch, isCurrent } = options;
  signal.throwIfAborted();
  if (
    previous && result.status !== "published"
    && (!scope || currentIndexDirectory(scope) === previous.directory)
  ) return;
  if (!scope) {
    const search = createSearch();
    await search.load();
    signal.throwIfAborted();
    return isCurrent() ? { search, generationId: result.generationId } : undefined;
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    signal.throwIfAborted();
    if (!isCurrent()) return;
    const directory = currentIndexDirectory(scope);
    const search = createSearch();
    const raw = await withIndexDirectory(cwd, directory, async () => {
      await search.load();
      signal.throwIfAborted();
      return readBoundedRegularFileAsync(
        getCoBunCachePath(cwd, "symbols.json"),
        SYMBOL_INDEX_MAX_BYTES,
      );
    });
    signal.throwIfAborted();
    if (!isCurrent()) return;
    if (currentIndexDirectory(scope) !== directory) continue;
    return {
      directory,
      search,
      symbolSnapshot: raw ?? "",
      generationId: directory === scope.root ? undefined : basename(directory),
    };
  }
  throw Error("Workspace index changed repeatedly during snapshot loading.");
}
