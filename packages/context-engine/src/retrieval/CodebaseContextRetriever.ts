import { evidenceWindow } from "./EvidenceWindow.js";
import { queryIdentifiers, querySourcePaths } from "../indexing/ChangeImpact.js";
import type { CoBunConfig } from "@cobun-oven/config";
import type { SearchResult } from "../search/HybridSearch.js";
import {
  contextTerms,
  estimateTokenCount,
  redactSecrets,
  truncateTextToTokenBudget,
} from "@cobun-oven/shared";
import { contextPathFilter } from "../ContextAccess.js";
import { ReferencesRetriever } from "./ReferencesRetriever.js";
import { indexPolicy } from "../indexing/IndexPolicy.js";
import {
  getWorkspaceRetrievalService,
  type WorkspaceRetrievalService,
} from "./WorkspaceRetrievalService.js";

const CODEBASE_FORCE_MARKER = /@codebase\b/i;
const CODEBASE_DISABLE_MARKER = /@no-codebase\b/i;
const CODEBASE_FORCE_MARKER_ALL = /@codebase\b/gi;
const CODEBASE_DISABLE_MARKER_ALL = /@no-codebase\b/gi;
const CODE_INTENT =
  /\b(?:implement|fix|debug|refactor|review|inspect|trace|codebase|repository|repo|function|class|module|dependency|build|test|error|stack\s*trace)\b|(?:实现|修改|修复|调试|重构|审查|检查|代码|项目|仓库|函数|类|模块|依赖|构建|测试|报错|异常|架构)/i;
const FUNCTION_CALL = /\b[A-Za-z_$][\w$]{2,159}\(\s*\)/;
const SOURCE_REFERENCE = /(?:^|[^\w.-])[\w.-]+\.(?:[cm]?[jt]sx?|pyw?)\b/i;

export type CodebaseRetrievalMode = "off" | "explicit" | "automatic";

interface CodebaseContextBudget {
  queryTokens: number;
  searchTokens: number;
  referenceTokens: number;
  repoMapTokens: number;
  totalTokens: number;
  resultLimit: number;
  referencesPerSymbol: number;
  totalReferences: number;
}

const CODEBASE_CONTEXT_BUDGETS: Record<
  Exclude<CodebaseRetrievalMode, "off">,
  CodebaseContextBudget
> = {
  automatic: {
    queryTokens: 256,
    searchTokens: 3_072,
    referenceTokens: 1_024,
    repoMapTokens: 512,
    totalTokens: 6_144,
    resultLimit: 4,
    referencesPerSymbol: 2,
    totalReferences: 6,
  },
  explicit: {
    queryTokens: 512,
    searchTokens: 8_192,
    referenceTokens: 4_096,
    repoMapTokens: 2_048,
    totalTokens: 16_384,
    resultLimit: 8,
    referencesPerSymbol: 3,
    totalReferences: 12,
  },
};

/** Decide whether repository retrieval is relevant without forcing it on chat. */
export function selectCodebaseRetrievalMode(
  userQuery: string | undefined,
  autoEnabled: boolean,
): CodebaseRetrievalMode {
  if (!userQuery || CODEBASE_DISABLE_MARKER.test(userQuery)) return "off";
  if (CODEBASE_FORCE_MARKER.test(userQuery)) {
    return "explicit";
  }
  if (!autoEnabled) return "off";
  return CODE_INTENT.test(userQuery) || SOURCE_REFERENCE.test(userQuery)
      || FUNCTION_CALL.test(userQuery)
    ? "automatic"
    : "off";
}

export function cleanCodebaseQuery(userQuery: string): string {
  return userQuery
    .replace(CODEBASE_FORCE_MARKER_ALL, "")
    .replace(CODEBASE_DISABLE_MARKER_ALL, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Reserve evidence for distinct files before spending the remaining slots on additional chunks. */
function selectEvidence(
  matches: SearchResult[],
  permitted: (file: string) => boolean,
  limit: number,
  query: string,
) {
  const allowed = new Map<string, boolean>();
  const first: SearchResult[] = [];
  const extra: SearchResult[] = [];
  const names = queryIdentifiers(query);
  const pathQuery = querySourcePaths(query);
  const priority = (hit: SearchResult) => {
    const { filePath, symbolName } = hit.metadata;
    return (pathQuery.has(filePath) ? 2 : 0) + (symbolName && names.has(symbolName) ? 1 : 0);
  };
  const ranked = matches.map(result => ({ result, score: priority(result) })).sort((a, b) =>
    b.score - a.score
  );
  for (const { result } of ranked) {
    const path = result.metadata.filePath;
    if (!allowed.has(path)) {
      allowed.set(path, permitted(path));
      if (allowed.get(path)) first.push(result);
      if (first.length === limit) break;
    } else if (allowed.get(path)) extra.push(result);
  }
  return first.concat(extra).slice(0, limit);
}

/** Divide the remaining budget among remaining matches so one long function cannot bury all callers. */
function renderEvidence(results: SearchResult[], tokens: number, query: string) {
  const terms = contextTerms(query);
  let remaining = tokens;
  return results.map((result, index) => {
    const share = Math.max(0, Math.floor(remaining / (results.length - index)));
    const header = `--- Search Match #${index + 1} (Score: ${result.hybridScore.toFixed(4)}) ---\n`;
    const text = header + evidenceWindow(result, terms, share - estimateTokenCount(header) - 2)
      + "\n";
    remaining -= estimateTokenCount(text) + 1;
    return text;
  }).join("\n");
}

/** Builds bounded repo-map, hybrid-search, and reference context for one turn. */
export class CodebaseContextRetriever {
  public constructor(
    private readonly cwd: string,
    private readonly retrieval: WorkspaceRetrievalService = getWorkspaceRetrievalService(
      cwd,
    ),
  ) {}

  public async retrieve(
    userQuery: string,
    config: CoBunConfig,
    mode: Exclude<CodebaseRetrievalMode, "off">,
    signal?: AbortSignal,
    policy = indexPolicy(config),
  ): Promise<string> {
    signal?.throwIfAborted();
    const budget = CODEBASE_CONTEXT_BUDGETS[mode];
    const cleanQuery = cleanCodebaseQuery(userQuery);
    const searchQuery = truncateTextToTokenBudget(
      redactSecrets(cleanQuery) || "repository architecture and entrypoints",
      budget.queryTokens,
    );
    const { embedding } = policy;
    const embeddingSpace = embedding?.space ?? null;
    const prepared = await this.retrieval.prepare(budget.repoMapTokens, {
      policy,
      embeddingSpace,
      signal,
      requireFresh: true,
    })
      .catch(() => undefined);
    signal?.throwIfAborted();
    if (!prepared) return "(Codebase index unavailable for this request.)";
    let chunksText: string;
    let referencesText = "";
    let impactText = "";
    try {
      const permitted = contextPathFilter(this.cwd, config);
      const matches = await prepared.search.search(
        searchQuery,
        async (texts, abortSignal) =>
          embedding?.provider.embed?.(texts, { model: embedding.model, abortSignal }) ?? [],
        { limit: budget.resultLimit * 3, embeddingSpace, signal },
      );
      signal?.throwIfAborted();
      const results = selectEvidence(matches, permitted, budget.resultLimit, searchQuery);
      impactText = truncateTextToTokenBudget(
        prepared.impact?.(searchQuery, results.map(match => match.metadata.filePath), permitted)
          ?? "",
        mode === "automatic" ? 384 : 768,
      );
      if (results.length > 0) {
        chunksText = renderEvidence(results, budget.searchTokens, searchQuery);
        const referencedSymbols = Array.from(
          new Set(
            results
              .map((result) => result.metadata.symbolName)
              .filter((name): name is string => Boolean(name)),
          ),
        );
        if (referencedSymbols.length > 0) {
          referencesText = await new ReferencesRetriever(
            this.cwd,
            prepared.symbolSnapshot,
            prepared.search.getIndexedReferenceSource?.(),
            permitted,
          ).getReferencesContext(
            referencedSymbols,
            budget.referencesPerSymbol,
            budget.totalReferences,
            signal,
          ).catch(() => {
            signal?.throwIfAborted();
            return "";
          });
          referencesText = truncateTextToTokenBudget(
            referencesText,
            budget.referenceTokens,
          );
        }
      } else {
        chunksText = "(No relevant code matches found in search index.)\n";
      }
    } catch (error: unknown) {
      const message = redactSecrets(
        error instanceof Error ? error.message : String(error),
      )
        .replace(/[\r\n]+/g, " ")
        .slice(0, 500);
      chunksText = `(RAG retrieval failed: ${message})\n`;
    }

    signal?.throwIfAborted();
    if (!prepared.isCurrentCheckout()) return "(Codebase checkout changed during retrieval.)";

    if (!prepared.isCurrentEvidence())
      return "(Workspace changed during retrieval. Re-read files before editing.)";
    const repoMap = truncateTextToTokenBudget(
      prepared.repoMap || "(No landmarks mapped.)",
      budget.repoMapTokens,
    );
    const context =
      `=== ${
        mode === "explicit" ? "Requested" : "Automatic"
      } Codebase Search Context for Query: "${searchQuery}" ===\n`
      + "Use the following repository evidence when it is relevant; verify files before editing.\n\n"
      + `${impactText}\n${chunksText}\n${referencesText}`
      + `=== Codebase Landmark Repo Map ===\n`
      + `${repoMap}\n`
      + "================================================================";
    return truncateTextToTokenBudget(redactSecrets(context), budget.totalTokens);
  }
}
