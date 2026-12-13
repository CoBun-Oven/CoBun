const IDENTIFIER_CHARACTER = "[\\p{ID_Continue}$\\u200C\\u200D]";
const identifierStart = new RegExp(`^${IDENTIFIER_CHARACTER}`, "u");
const identifierEnd = new RegExp(`${IDENTIFIER_CHARACTER}$`, "u");
const declarationPrefix =
  /\b(?:class|interface|type|enum|function|fn|func|def|struct|const|let|var)\s+(?:\*\s*)?$/u;
const exportedDeclarationPrefix =
  /\bexport\s+(?:(?:default|declare|abstract|async)\s+)*(?:class|interface|type|enum|function|const|let|var)\s+(?:\*\s*)?$/u;

/** Match literal symbol usages without treating Unicode identifiers as partial names. */
export function createSymbolReferenceMatcher(
  symbol: string,
  options?: { includeLocalDeclarations?: boolean },
): (line: string) => boolean {
  if (!symbol) return () => false;
  const escaped = symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const before = identifierStart.test(symbol) ? `(?<!${IDENTIFIER_CHARACTER})` : "";
  const after = identifierEnd.test(symbol) ? `(?!${IDENTIFIER_CHARACTER})` : "";
  const matcher = new RegExp(before + escaped + after, "gu");
  const declaration = options?.includeLocalDeclarations
    ? exportedDeclarationPrefix
    : declarationPrefix;
  return line => {
    const trimmed = line.trimStart();
    if (
      !trimmed || trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*")
    ) return false;
    matcher.lastIndex = 0;
    for (let match = matcher.exec(line); match; match = matcher.exec(line)) {
      const prefix = line.slice(Math.max(0, match.index - 64), match.index);
      if (!declaration.test(prefix)) return true;
    }
    return false;
  };
}

/** Recognize common test directories and suffixes when ranking usages. */
function isTestSource(path: string): boolean {
  return /(?:^|[\\/])(?:__tests__|tests?|specs?)[\\/]|[._-](?:test|spec)\./i.test(path);
}

/** Prefer a use over the import that introduces it, retaining import-only dependencies. */
export function symbolUsageIndex(
  lines: readonly (string | undefined)[],
  match: (text: string) => boolean,
): number {
  let fallback = -1;
  for (const [index, text] of lines.entries()) {
    if (text === undefined || !match(text)) continue;
    if (!/^\s*(?:import\b|from\s+\S+\s+import\b|(?:const|let|var)\b.*=\s*require\s*\()/.test(text))
      return index;
    if (fallback < 0) fallback = index;
  }
  return fallback;
}

/** Put a production caller and a test in the first two available slots, preserving other order. */
export function prioritizeReferenceFiles<T>(entries: T[], file: (entry: T) => string): void {
  const caller = entries.findIndex(item => !isTestSource(file(item)));
  if (caller > 0) entries.unshift(...entries.splice(caller, 1));
  const test = entries.findIndex(item => isTestSource(file(item)));
  if (test > 1) entries.splice(1, 0, ...entries.splice(test, 1));
}
