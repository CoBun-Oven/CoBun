import { DEFAULT_CONFIG } from "@cobun-oven/config";
import { peekWorkspaceIndexStatus } from "@cobun-oven/context-engine";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "../../../../scripts/testing/support.mjs";
import { createAgentLoopFixture } from "../test-support/AgentLoopFixture.js";

for (const enabled of [true, false]) {
  it(
    "builds a provider request with " + (enabled
      ? "one policy-filtered repository map"
      : "no repository scan after explicit opt-out"),
    async () => {
      const fixture = createAgentLoopFixture();
      const cwd = mkdtempSync(join(tmpdir(), "cobun-context-request-"));
      try {
        writeFileSync(join(cwd, "entry.ts"), "export function VisibleExample(){ return 42; }");
        writeFileSync(join(cwd, "private.ts"), "export function RestrictedExample(){ return 7; }");
        const config = structuredClone(DEFAULT_CONFIG);
        config.providers = {};
        config.context.autoCodebaseRetrieval = !enabled;
        config.permissions.protectedPaths.push("private.ts");
        config.tools.mcp.enabled = false;
        config.skills.enabled = false;
        config.autoCommit = false;
        const requests: string[] = [];
        const agent = fixture.initialize(
          cwd,
          config,
          {
            id: "local",
            type: "openai-compatible",
            capabilities: {
              streaming: true,
              toolCalls: true,
              jsonMode: true,
              thinking: false,
              vision: false,
              promptCaching: true,
            },
            async *chat(input) {
              requests.push(JSON.stringify([input.system, input.messages]));
              yield { type: "text_delta", text: "Inspection complete." };
              yield { type: "done" };
            },
          },
          (enabled ? "@codebase" : "@no-codebase") + " explain the entry point of this repository",
          { askApproval: async () => false, showText: () => undefined, showDiff: () => undefined },
          { nonInteractive: true },
        );
        await agent.run();
        expect(requests).toHaveLength(1);
        expect(requests[0].match(/Codebase Landmark Repo Map/g) ?? []).toHaveLength(
          enabled ? 1 : 0,
        );
        expect(requests[0]).not.toContain("RestrictedExample");
        if (enabled) expect(requests[0]).toContain("VisibleExample");
        expect(peekWorkspaceIndexStatus(cwd)?.hasSnapshot).toBe(enabled);
      } finally {
        await fixture.dispose();
        rmSync(cwd, { recursive: true, force: true });
      }
    },
  );
}
