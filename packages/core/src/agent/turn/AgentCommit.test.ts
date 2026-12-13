import { DEFAULT_CONFIG } from "@cobun-oven/config";
import { expect, it } from "../../../../../scripts/testing/support.mjs";
import { generateCommitMessage } from "./AgentCommit.js";

const diff = [
  "diff --git a/lib/task.ts b/lib/task.ts",
  "--- a/lib/task.ts",
  "+++ b/lib/task.ts",
  "@@ -1 +1 @@",
  "-private_before",
  "+private_after",
].join("\n");

for (const source of ["commit", "auto_commit"] as const) {
  it(`limits the ${source} request to file and line summaries`, async () => {
    const signal = new AbortController().signal;
    const message = await generateCommitMessage(
      {
        config: DEFAULT_CONFIG,
        signal,
        async *chatModel(input) {
          expect(input.abortSignal).toBe(signal);
          expect(input.tools).toEqual([]);
          expect(input.model).toBe(DEFAULT_CONFIG.models.fast || DEFAULT_CONFIG.models.default);
          const prompt = JSON.stringify(input.messages);
          expect(prompt).toContain("Files changed (1): lib/task.ts");
          expect(prompt).toContain("Line changes: +1 / -1");
          expect(prompt).not.toContain("private_");
          yield { type: "text_delta", text: ' "fix: ' };
          yield { type: "text_delta", text: 'update task" ' };
        },
      },
      diff,
      source,
    );
    expect(message).toBe("fix: update task");
  });
}

it("stops a commit message request before dispatch if already cancelled", async () => {
  const controller = new AbortController();
  controller.abort();
  let dispatched = false;
  await expect(generateCommitMessage(
    {
      config: DEFAULT_CONFIG,
      signal: controller.signal,
      async *chatModel() {
        dispatched = true;
        yield { type: "done" };
      },
    },
    diff,
    "commit",
  )).rejects.toMatchObject({ name: "AbortError" });
  expect(dispatched).toBe(false);
});
