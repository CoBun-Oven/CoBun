import { splitsPair, textCost } from "./contextKernel.js";

// 5/16 for ASCII (3.2 characters per token), one token for each other code point.
// Accumulate before rounding so splitting a projection never inflates the estimate.
/** Estimate plain prompt text without tokenizing against a specific provider. */
export function estimateTokenCount(text: string): number {
  return Math.ceil(textCost(text, 0, text.length, false) / 16);
}

/** Exact cost in sixteenths of a token for a JSON projection. Keep large
 * strings out of the intermediate JSON while still counting their escapes.
 */
export function jsonTokenWeight(value: unknown): number {
  if (typeof value === "string") return textCost(value, 0, value.length, true) + 10;
  let weight = 0;
  const envelope = JSON.stringify(value, (_, field: unknown) => {
    if (typeof field !== "string" || field.length < 512) return field;
    weight += textCost(field, 0, field.length, true);
    return "";
  });
  return envelope === undefined ? 0 : weight + textCost(envelope, 0, envelope.length, false);
}

function fit(text: string, tokens: number, marker: string, json: boolean): string {
  const limit = tokens * 16 - (json ? 10 : 0);
  // Even a surrogate pair costs more than two ASCII units. Skip the middle of
  // oversized inputs entirely when a fit is impossible.
  const capacity = Math.floor(limit / 5);
  if (text.length <= capacity && textCost(text, 0, text.length, json) <= limit) return text;
  const separator = textCost(marker, 0, marker.length, json);
  if (separator >= limit) {
    if (json) return "";
    const stop = Math.min(tokens, marker.length);
    return marker.slice(0, splitsPair(marker, stop) ? stop - 1 : stop);
  }
  // Only charge newly included spans. Each probe halves the unexamined range.
  // Construct the final string once, preserving the existing 4:1 head/tail split.
  let remaining = limit - separator;
  let low = 1, high = Math.min(text.length, Math.floor(remaining / 5));
  let head = 0, tail = text.length;
  while (low <= high) {
    const count = Math.floor((low + high) / 2);
    let left = Math.floor(count * 0.8);
    let right = text.length - count + left;
    if (splitsPair(text, left)) left--;
    if (splitsPair(text, right)) right++;
    const delta = textCost(text, head, left, json) + textCost(text, right, tail, json);
    if (delta <= remaining) {
      head = left;
      tail = right;
      remaining -= delta;
      low = count + 1;
    } else high = count - 1;
  }
  return text.slice(0, head) + marker + text.slice(tail);
}

/** Retains the beginning and end of text within a conservative token budget. */
export function truncateTextToTokenBudget(
  text: string,
  maxTokens: number,
  marker = "\n\n... [truncated to fit token budget] ...\n\n",
): string {
  return fit(text, Math.max(1, Math.floor(maxTokens)), marker, false);
}

/** Clip a JSON field with exact escape costs. An empty field is the minimum representation. */
export function fitJsonString(text: string, available: number): string {
  return available > 0
    ? fit(text, Math.floor(available), "\n... [truncated to fit token budget] ...\n", true)
    : "";
}
