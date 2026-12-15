import { redactSecrets } from "@cobun-oven/shared";
import type { ReadFileInput } from "./readFile.js";

// Leave room for navigation hints inside the model's 24k character budget.
const maxChars = 23_000;
const radius = 5;

/** Locate a bounded set of lines without splitting a large file into an array. */
export function fileWindow(text: string, { startLine = 1, endLine, query }: ReadFileInput) {
  if (endLine !== undefined && endLine < startLine)
    throw Error("endLine must be at least startLine.");
  let total = 1;
  let from = 0;
  let hit = -1;
  let match = 0;
  for (let offset = 0;; total++) {
    if (total === startLine) {
      from = offset;
      if (query) hit = text.indexOf(query, offset);
    }
    const newline = text.indexOf("\n", offset);
    if (hit >= offset && (newline < 0 || hit < newline)) {
      match = total;
      from = offset;
    }
    if (newline < 0) break;
    offset = newline + 1;
  }
  if (startLine > total) throw Error(`startLine exceeds the file's ${total} lines.`);
  if (query && (!match || match > (endLine ?? total))) {
    throw Error(
      "No literal match in the requested lines. Try a shorter query or a different range.",
    );
  }

  let start = match || startLine;
  let end = start;
  let to = text.indexOf("\n", from);
  if (to < 0) to = text.length;
  const clipped = to - from > maxChars;
  const last = Math.min(
    total,
    endLine ?? (query ? total : startLine + 399),
    query ? match + radius : total,
  );
  // Include the matched line first, even if its immediate neighbors are very long.
  while (start > startLine && start > match - radius) {
    const previous = from <= 1 ? 0 : text.lastIndexOf("\n", from - 2) + 1;
    if (to - previous > maxChars) break;
    from = previous;
    start--;
  }
  while (end < last) {
    const next = text.indexOf("\n", to + 1);
    const stop = next < 0 ? text.length : next;
    if (stop - from > maxChars) break;
    to = stop;
    end++;
  }

  let data = text.slice(from, to);
  if (clipped) {
    // Redact before slicing a long line so a boundary cannot expose part of a credential.
    const safe = redactSecrets(data);
    const center = query ? safe.indexOf(query) : 0;
    const left = Math.max(0, center - Math.floor(maxChars / 2));
    data = (left ? "... " : "") + safe.slice(left, left + maxChars)
      + "\n... [truncated by read_file]";
  }
  const visible = redactSecrets(data);
  const obscured = clipped || visible !== data;
  const partial = start > 1 || end < total || obscured;
  const range = `lines ${start}-${end} of ${total}`;
  const hint = [
    partial ? "Partial read, " + range + ". Use exact edit_file or a targeted patch." : "",
    match ? `Match at line ${match}.` : "",
  ].filter(Boolean).join(" ");
  const continuation = end < total ? `Continue with startLine=${end + 1}.` : "";
  return { data: visible, coverage: { start, end, total, obscured }, range, hint, continuation };
}
