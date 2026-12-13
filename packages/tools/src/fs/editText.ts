/** Bound approximate matching to small prose edits. Source and data use strict matching. */
export function replaceProse(
  path: string,
  source: string,
  before: string,
  after: string,
  replaceAll = false,
) {
  const lines = source.split("\n");
  const old = before.split("\n");
  const fresh = after.split("\n");
  const count = old.length;
  const starts = lines.length - count + 1;
  if (starts < 1 || starts * count > 1_000_000) return null;
  const normalized = old.map(line => line.trim());
  const trimmed = lines.map(line => line.trim());
  const hits: number[] = [];
  for (let i = 0; i < starts; i++) {
    if (normalized.every((line, j) => line === trimmed[i + j])) {
      if (hits.length && (!replaceAll || i < hits[hits.length - 1] + count))
        throw Error("Multiple or overlapping matches. Use a unique exact block.");
      hits.push(i);
    }
  }
  let similarity = 0;
  if (!hits.length && !replaceAll) {
    let remaining = 4_000_000;
    for (let i = 0; i < starts; i++) {
      let score = 0;
      for (let j = 0; j < count; j++) {
        const a = trimmed[i + j], b = normalized[j];
        if (a !== b) remaining -= a.length * b.length;
        if (remaining < 0) return null;
        score += lineSimilarity(a, b);
      }
      if (score / count < 0.8) continue;
      if (hits.length) throw Error("Fuzzy match is ambiguous. Use a unique exact block.");
      hits.push(i);
      similarity = score / count;
    }
  }
  if (!hits.length || hits.length * after.length > 5_000_000) return null;
  const parts: string[] = [];
  let offset = 0;
  for (const index of hits) {
    parts.push(lines.slice(offset, index).join("\n"));
    if (index > offset) parts.push("\n");
    parts.push(adjustIndentation(fresh, lines.slice(index, index + count), old).join("\n"));
    offset = index + count;
    if (offset < lines.length) parts.push("\n");
  }
  parts.push(lines.slice(offset).join("\n"));
  const start = hits[0];
  return {
    updated: parts.join(""),
    display: similarity
      ? [
        `Fuzzy-matched replacement in ${path} at lines ${start + 1}-${start + count} (${
          (similarity * 100).toFixed(1)
        }% similarity).`,
        "Replaced original block:",
        boundReplacedSnippet(lines.slice(start, start + count).join("\n")),
        "Verify this targeted the intended location.",
      ].join("\n")
      : `Replaced ${hits.length} indentation-adjusted block(s) in ${path}.`,
  };
}

function adjustIndentation(
  newLines: string[],
  matchedFileLines: string[],
  oldLines: string[],
): string[] {
  let fileIndentLen = 0;
  let oldIndentLen = 0;
  let hasIndentation = false;

  for (let j = 0; j < oldLines.length; j++) {
    const oLine = oldLines[j];
    const fLine = matchedFileLines[j];
    if (oLine.trim() && fLine && fLine.trim()) {
      const oInd = oLine.match(/^\s*/)?.[0] || "";
      const fInd = fLine.match(/^\s*/)?.[0] || "";
      if (oInd.length > 0 && fInd.length > 0) {
        oldIndentLen = oInd.length;
        fileIndentLen = fInd.length;
        hasIndentation = true;
        break;
      }
    }
  }

  if (!hasIndentation || oldIndentLen === 0) {
    return newLines;
  }

  const scale = fileIndentLen / oldIndentLen;
  if (scale > 8) throw Error("Inconsistent indentation. Supply the exact oldText.");

  let indentChar = " ";
  for (const line of matchedFileLines) {
    if (line.startsWith("\t")) {
      indentChar = "\t";
      break;
    }
  }

  return newLines.map((line) => {
    if (!line.trim()) return "";
    const currentIndent = line.match(/^\s*/)?.[0] || "";
    const newIndentLen = Math.round(currentIndent.length * scale);
    return indentChar.repeat(newIndentLen) + line.trimStart();
  });
}

function levenshteinDistance(s1: string, s2: string): number {
  const m = s1.length;
  const n = s2.length;
  if (m === 0) return n;
  if (n === 0) return m;

  let prevRow = Array(n + 1);
  let currRow = Array(n + 1);

  for (let j = 0; j <= n; j++) prevRow[j] = j;

  for (let i = 1; i <= m; i++) {
    currRow[0] = i;
    for (let j = 1; j <= n; j++) {
      if (s1[i - 1] === s2[j - 1]) {
        currRow[j] = prevRow[j - 1];
      } else {
        currRow[j] = Math.min(
          prevRow[j] + 1, // Deletion
          currRow[j - 1] + 1, // Insertion
          prevRow[j - 1] + 1, // Substitution
        );
      }
    }
    const temp = prevRow;
    prevRow = currRow;
    currRow = temp;
  }
  return prevRow[n];
}

function lineSimilarity(l1: string, l2: string): number {
  const t1 = l1.trim();
  const t2 = l2.trim();
  if (t1 === t2) return 1.0;
  if (!t1 || !t2) return 0.0;

  const maxLen = Math.max(t1.length, t2.length);
  // Math Pruning: If difference in lengths is > 20% of maxLen, similarity is guaranteed to be < 80%
  if (Math.abs(t1.length - t2.length) > 0.2 * maxLen) {
    return 0.0;
  }

  const dist = levenshteinDistance(t1, t2);
  return 1.0 - dist / maxLen;
}

const REPLACED_SNIPPET_MAX_LINES = 10;
const REPLACED_SNIPPET_MAX_CHARS = 600;

/** Quote the replaced block for the tool result, bounded for context budget. */
function boundReplacedSnippet(replacedText: string): string {
  const lines = replacedText.split("\n");
  const kept = lines.slice(0, REPLACED_SNIPPET_MAX_LINES);
  let snippet = kept.map((line) => `> ${line}`).join("\n");
  if (snippet.length > REPLACED_SNIPPET_MAX_CHARS) {
    snippet = `${snippet.slice(0, REPLACED_SNIPPET_MAX_CHARS)}…`;
  }
  const omitted = lines.length - kept.length;
  return omitted > 0 ? `${snippet}\n> … (+${omitted} more lines)` : snippet;
}
