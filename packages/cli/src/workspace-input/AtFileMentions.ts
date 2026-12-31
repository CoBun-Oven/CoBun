/** Quote a workspace path as one token when the plain mention syntax is ambiguous. */
export function formatFileMention(path: string): string {
  return "@" + (/[\s@"\\]/.test(path) ? JSON.stringify(path) : path);
}

/** Extract an active trailing `@path` mention unless preceded by a non-space character (e.g. email). */
export function extractTrailingAtMention(
  input: string,
): { start: number; query: string } | null {
  const match = /(^|\s)@(?:"((?:[^"\\\r\n]|\\.)*)|([^\s@"]*))$/.exec(input);
  if (!match) return null;
  const start = match.index + match[1]!.length;
  return {
    start,
    query: match[2] !== undefined ? match[2].replace(/\\(["\\])/g, "$1") : match[3]!,
  };
}

/** Rank workspace-relative paths against an inline `@` mention query. */
export function rankAtFileCandidates(
  files: readonly string[],
  rawQuery: string,
  limit = 12,
): string[] {
  const query = rawQuery.trim().toLocaleLowerCase();
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const file of files) {
    if (!file || seen.has(file)) continue;
    seen.add(file);
    unique.push(file);
  }
  const matches = query
    ? unique.filter((file) => file.toLocaleLowerCase().includes(query))
    : unique;

  const score = (file: string): number => {
    if (!query) return 0;
    const lower = file.toLocaleLowerCase();
    const base = lower.split("/").pop() ?? lower;
    if (base === query) return 0;
    if (base.startsWith(query)) return 1;
    if (base.includes(query)) return 2;
    if (lower.startsWith(query)) return 3;
    return 4;
  };

  return matches
    .sort((a, b) => score(a) - score(b) || a.length - b.length || a.localeCompare(b))
    .slice(0, Math.max(1, limit));
}

/** Extract existing workspace files explicitly referenced via `@path` tokens in user text. */
export function extractReferencedWorkspaceFiles(
  text: string,
  availableFiles: readonly string[],
): string[] {
  if (!text.includes("@") || availableFiles.length === 0) return [];
  const available = new Set(availableFiles);
  const found: string[] = [];
  const seen = new Set<string>();
  // Consume an entire quoted token even if incomplete. A space before another
  // @ inside the filename must never attach a second, unrelated workspace file.
  const regex = /(?:^|\s)@("(?:[^"\\\r\n]|\\.)*"?|[^\s@"]+)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const raw = match[1]!;
    let candidate: string | undefined;
    if (raw.startsWith('"')) {
      if (!/^[.,:;!?)\]，。！？、；：）]*(?:\s|$)/.test(text.slice(regex.lastIndex))) continue;
      try {
        const path: unknown = JSON.parse(raw);
        if (typeof path === "string" && available.has(path)) candidate = path;
      } catch {
        continue;
      }
    } else {
      const trimmed = raw.replace(/[.,:;!?)\]，。！？、；：）]+$/, "");
      candidate = available.has(raw) ? raw : available.has(trimmed) ? trimmed : undefined;
    }
    if (candidate && !seen.has(candidate)) {
      seen.add(candidate);
      found.push(candidate);
    }
  }
  return found;
}
