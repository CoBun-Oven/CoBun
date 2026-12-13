import { z } from "zod";
import { expect, it, mockModule, mockTools as vi } from "../../../../scripts/testing/support.mjs";
import type { WorkspaceMutationSnapshot } from "./WorkspaceMutationTracker.js";

const snapshot = vi.fn(async (): Promise<WorkspaceMutationSnapshot | undefined> => undefined);
await mockModule(import.meta.resolve("./WorkspaceMutationTracker.js"), async original => ({
  ...await original(),
  captureWorkspaceMutationSnapshot: snapshot,
}));
const { trackToolEffects } = await import("./AgentToolEffects.js");

function fixture() {
  const call = {
    id: "write",
    name: "write_file",
    arguments: '{"path":"proposed.txt","content":"v2"}',
  };
  return {
    cwd: process.cwd(),
    call,
    tool: {
      name: call.name,
      risk: "write" as const,
      description: "Fixture writer",
      inputSchema: z.object({}),
      execute: async () => ({ ok: true }),
    },
    turn: { recordLateReturn: vi.fn() },
    session: { logEvent: vi.fn() },
    checkpoints: { recordWriteReceipt: vi.fn(), recordAfterContent: vi.fn() },
    checkpoint: {
      id: "cp",
      sessionId: "session",
      toolCallId: call.id,
      timestamp: "now",
      backups: [],
    },
    normalized: { path: "draft.txt", content: "v2" },
    register: vi.fn(),
    warn: vi.fn(),
  };
}

it("preserves rollback and non-Git write evidence when saving the late result fails", async () => {
  const context = fixture();
  context.turn.recordLateReturn.mockImplementation(() => {
    throw Error("History unavailable");
  });
  const effects = await trackToolEffects(context);
  await effects.onLateResult!({ ok: true });
  expect(context.checkpoints.recordAfterContent).toHaveBeenCalledWith(context.checkpoint, "v2");
  expect(context.register).toHaveBeenCalledWith(["draft.txt"]);
  expect(context.session.logEvent).toHaveBeenCalledWith(
    "tool_reconciliation_failed",
    expect.objectContaining({ toolCallId: "write" }),
  );
});

it("serializes overlapping cancellation and completion scans, preserving both deltas", async () => {
  const context = fixture();
  const state = (fingerprint: string) => ({
    fingerprint,
    paths: ["draft.txt"],
    pathFingerprints: { "draft.txt": fingerprint },
  });
  let finish!: () => void;
  const pending = new Promise<WorkspaceMutationSnapshot>(resolve => {
    finish = () => resolve(state("partial"));
  });
  snapshot.mockResolvedValueOnce(state("original"))
    .mockImplementationOnce(() => pending)
    .mockResolvedValueOnce(state("finished"));
  const effects = await trackToolEffects(context);
  const cancelled = effects.recordChanges({ ok: false });
  const receipt = { beforeHash: "original", afterHash: "finished" };
  const returned = effects.onLateResult!({ ok: true, metadata: { fileWrite: receipt } });
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(context.register).not.toHaveBeenCalled();
  finish();
  await Promise.all([cancelled, returned]);
  expect(context.register.mock.calls).toMatchObject([
    [["draft.txt"], { beforeFingerprint: "original", afterFingerprint: "partial" }],
    [["draft.txt"], { beforeFingerprint: "partial", afterFingerprint: "finished" }],
  ]);
  expect(context.checkpoints.recordWriteReceipt).toHaveBeenCalledWith(context.checkpoint, receipt);
  expect(context.checkpoints.recordAfterContent).not.toHaveBeenCalled();
});
