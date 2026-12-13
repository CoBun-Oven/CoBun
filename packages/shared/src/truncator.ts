import { redactSecrets } from "./redaction.js";

export class LogTruncator {
  public static truncate(
    output: string,
    maxLines = 150,
    maxChars = 20000,
  ): string {
    if (!output) return "";

    let truncated = false;
    let result = output;

    if (result.length > maxChars) {
      result = result.substring(0, maxChars);
      truncated = true;
    }

    const lines = result.split(/\r?\n/);
    if (lines.length > maxLines) {
      const keepHalf = Math.floor(maxLines / 2);
      const firstPart = lines.slice(0, keepHalf);
      const lastPart = lines.slice(lines.length - keepHalf);

      result = [
        ...firstPart,
        `\n... [Truncated ${
          lines.length - maxLines
        } lines of output to prevent token overflow] ...\n`,
        ...lastPart,
      ].join("\n");
    } else if (truncated) {
      result += "\n... [Truncated output due to size limit] ...";
    }

    return result;
  }
}

const diagnostic =
  /(?:\b(?:error(?: TS\d+)?|failed|fail|failure|traceback|expected|received|actual|assertionerror|exception)\b|:\d+:\d+|错误|失败|预期|实际|✖|✘)/i;

/** Keep the command context, diagnostic windows and final summary without a second model request. */
export function verificationLog(raw: string, budget = 8000): string {
  if (!Number.isSafeInteger(budget) || budget < 256)
    throw Error("Invalid verification log budget.");
  const log = redactSecrets(raw.replace(/\x1B\[[0-9;]*[a-zA-Z]/g, ""))
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, " ").trim();
  if (log.length <= budget) return log;
  const gap = "\n… [truncated verification output] …\n";
  const head = Math.floor(budget / 5);
  const tail = Math.floor(budget / 4);
  const middle = log.slice(head, -tail);
  const windows: string[] = [];
  let remaining = budget - head - tail - gap.length;
  let cursor = 0;
  while (remaining > gap.length + 300) {
    const match = diagnostic.exec(middle.slice(cursor));
    if (!match) break;
    const index = cursor + match.index;
    const start = Math.max(cursor, index - 160);
    cursor = Math.min(middle.length, index + 480, start + remaining - gap.length);
    const excerpt = middle.slice(start, cursor);
    windows.push(excerpt);
    remaining -= excerpt.length + gap.length;
  }
  return [log.slice(0, head), ...windows, log.slice(-(tail + (windows.length ? 0 : remaining)))]
    .join(gap);
}
