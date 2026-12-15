import {
  contextTerms,
  estimateTokenCount,
  redactSecrets,
  truncateTextToTokenBudget,
} from "@cobun-oven/shared";
import type { SearchResult } from "../search/HybridSearch.js";
import { indexedChunkSource } from "../search/ChunkFormat.js";

/** Locate the strongest line, preferring terms that occur on fewer lines of this chunk. */
function focusLine(lines: string[], query: Set<string>) {
  const frequency = new Map<string, number>();
  const candidates: { index: number; matches: string[] }[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const matches = [...contextTerms(lines[i])].filter(term => query.has(term));
    if (!matches.length) continue;
    candidates.push({ index: i, matches });
    for (const term of matches) frequency.set(term, (frequency.get(term) ?? 0) + 1);
  }
  let best = -1;
  let high = 0;
  for (const { index, matches } of candidates) {
    const score = matches.reduce((sum, key) => sum + 1 / frequency.get(key)!, 0);
    if (score > high) {
      best = index;
      high = score;
    }
  }
  return best;
}

/** Preserve provenance while centering a short excerpt on the matching code, never a raw secret. */
export function evidenceWindow(result: SearchResult, query: Set<string>, budget: number): string {
  if (budget < 1) return "";
  const clean = redactSecrets(result.text);
  const prefix = () => truncateTextToTokenBudget(clean, budget);
  if (
    !query.size || budget < 96 || estimateTokenCount(clean) <= budget || clean.length > 128 * 1024
  ) return prefix();
  const source = indexedChunkSource({ ...result, text: clean });
  if (!source) return prefix();
  const lines = source.split("\n");
  if (lines.length > 4096) return prefix();
  const focus = focusLine(lines, query);
  if (focus <= 0) return prefix();
  const { startLine, filePath, symbolName } = result.metadata;
  const header = redactSecrets(JSON.stringify(filePath) + (symbolName ? " · " + symbolName : ""));
  const reserve = estimateTokenCount(header) + 40;
  if (reserve >= budget / 2) return prefix();
  let remaining = budget - reserve - estimateTokenCount(lines[focus]);
  if (remaining <= 0) return prefix();
  let left = focus;
  let right = focus;
  let up = true;
  let down = true;
  while (up || down) {
    if (up) {
      const cost = left > 0 ? estimateTokenCount(lines[left - 1]) + 1 : Infinity;
      if (cost > remaining) up = false;
      else {
        left--;
        remaining -= cost;
      }
    }
    if (down) {
      const cost = right + 1 < lines.length ? estimateTokenCount(lines[right + 1]) + 1 : Infinity;
      if (cost > remaining) down = false;
      else {
        right++;
        remaining -= cost;
      }
    }
  }
  const text = header + " (excerpt, lines " + (startLine + left) + "-" + (startLine + right) + ")\n"
    + lines.slice(left, right + 1).join("\n");
  return estimateTokenCount(text) <= budget ? text : prefix();
}
