import {
  readBoundedRegularFileAsync,
  redactSecrets,
  resolveSafePath,
  truncateTextToTokenBudget,
} from "@cobun-oven/shared";

const MAX_SUMMARIZED_FILE_BYTES = 2 * 1024 * 1024;

/** Read one bounded workspace file without blocking the event loop on disk I/O. */
export class FileSummarizer {
  constructor(private readonly cwd: string) {}

  public async summarize(
    filePath: string,
    maxLines = 100,
    options: { signal?: AbortSignal; maxTokens?: number } = {},
  ): Promise<{ summary: string; excerpt: string }> {
    const { signal, maxTokens } = options;
    signal?.throwIfAborted();
    try {
      const safePath = resolveSafePath(this.cwd, filePath);
      const content = await readBoundedRegularFileAsync(safePath, MAX_SUMMARIZED_FILE_BYTES);
      signal?.throwIfAborted();
      if (content === undefined) return { summary: "File not found", excerpt: "" };
      if (content.includes("\0")) return { summary: "Binary file omitted", excerpt: "" };
      let lines = 1, end = content.length;
      for (
        let offset = content.indexOf("\n");
        offset >= 0;
        offset = content.indexOf("\n", offset + 1)
      ) {
        if (lines === maxLines) end = offset;
        lines++;
      }
      const summary = `File size: ${Buffer.byteLength(content)} bytes, total lines: ${lines}`;
      if (!Number.isSafeInteger(maxLines) || maxLines < 1) return { summary, excerpt: "" };
      const excerpt = redactSecrets(content.slice(0, end))
        + (lines > maxLines ? "\n... [TRUNCATED] ..." : "");
      return {
        summary,
        excerpt: maxTokens === undefined ? excerpt : truncateTextToTokenBudget(excerpt, maxTokens),
      };
    } catch (error) {
      signal?.throwIfAborted();
      const reason = error instanceof Error ? error.message : String(error);
      return { summary: "Error reading file: " + redactSecrets(reason).slice(0, 300), excerpt: "" };
    }
  }
}
