import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  mockTools as vi,
} from "../../../../scripts/testing/support.mjs";
import {
  existsSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  rmSync,
  mkdirSync,
  truncateSync,
  chmodSync,
  statSync,
} from "fs";
import { createHash } from "node:crypto";
import { join } from "path";
import { tmpdir } from "os";
import { CheckpointManager } from "./CheckpointManager.js";
import { RollbackManager } from "./RollbackManager.js";

describe("Sandbox Checkpoints and Rollbacks", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = join(tmpdir(), `cobun-sandbox-test-${Date.now()}`);
    mkdirSync(tempDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("should capture JIT snapshot before edit and rollback successfully", async () => {
    const filePath = "test.txt";
    const absPath = join(tempDir, filePath);

    writeFileSync(absPath, "initial-content", "utf8");

    const cpManager = new CheckpointManager(tempDir, "session-123");
    const rbManager = new RollbackManager(tempDir);

    const checkpoint = await cpManager.captureBeforeState("call-1", filePath);

    writeFileSync(absPath, "modified-content", "utf8");
    expect(readFileSync(absPath, "utf8")).toBe("modified-content");

    rbManager.rollback(checkpoint);
    expect(readFileSync(absPath, "utf8")).toBe("initial-content");
  });

  it("should delete newly created files on rollback", async () => {
    const filePath = "new-file.txt";
    const absPath = join(tempDir, filePath);

    const cpManager = new CheckpointManager(tempDir, "session-123");
    const rbManager = new RollbackManager(tempDir);

    const checkpoint = await cpManager.captureBeforeState("call-1", filePath);

    writeFileSync(absPath, "brand-new-file", "utf8");
    expect(existsSync(absPath)).toBe(true);

    rbManager.rollback(checkpoint);
    expect(existsSync(absPath)).toBe(false);
  });

  it("reports an unsafe rollback path without throwing", () => {
    const result = new RollbackManager(tempDir).rollback({
      id: "cp_22222222222222222222222222222222",
      sessionId: "session-safe-rollback",
      timestamp: new Date().toISOString(),
      toolCallId: "call-unsafe-rollback",
      backups: [{ path: "../outside.txt", originalContent: "before" }],
    });

    expect(result.success).toBe(false);
    expect(result.restored).toEqual([]);
    expect(result.error).toContain("outside workspace boundary");
  });

  it("protects edits made after preflight even for legacy backups and compensates earlier files", () => {
    const a = join(tempDir, "first.txt"), b = join(tempDir, "second.txt");
    writeFileSync(a, "latest");
    writeFileSync(b, "latest");
    const checkpoint = {
      id: "cp_1",
      sessionId: "s",
      timestamp: new Date().toISOString(),
      toolCallId: "call",
    };
    let pass = 0;
    const result = new RollbackManager(tempDir).rollbackMany([
      { ...checkpoint, backups: [{ path: "first.txt", originalContent: "old" }] },
      {
        ...checkpoint,
        id: "cp_2",
        get backups() {
          if (++pass === 2) writeFileSync(b, "concurrent");
          return [{ path: "second.txt", originalContent: "old" }];
        },
      },
    ]);
    expect(result.success).toBe(false);
    expect(result.restored).toEqual([]);
    expect(readFileSync(a, "utf8")).toBe("latest");
    expect(readFileSync(b, "utf8")).toBe("concurrent");
  });

  it("preserves existing permissions when a backup does not specify a mode", () => {
    if (process.platform === "win32") return;
    const file = join(tempDir, "build.sh");
    writeFileSync(file, "latest");
    chmodSync(file, 0o775);
    const result = new RollbackManager(tempDir).rollback({
      id: "cp_1",
      sessionId: "s",
      timestamp: new Date().toISOString(),
      toolCallId: "call",
      backups: [{ path: "build.sh", originalContent: "old" }],
    });
    expect(result.success).toBe(true);
    expect(statSync(file).mode & 0o777).toBe(0o775);
  });

  it("preflights a multi-file rewind before changing any file", () => {
    writeFileSync(join(tempDir, "safe.txt"), "after", "utf8");
    mkdirSync(join(tempDir, "not-a-file"));
    const result = new RollbackManager(tempDir).rollback({
      id: "cp_33333333333333333333333333333333",
      sessionId: "session-preflight",
      timestamp: new Date().toISOString(),
      toolCallId: "call-preflight",
      backups: [
        { path: "safe.txt", originalContent: "before" },
        { path: "not-a-file", originalContent: "before" },
      ],
    });

    expect(result.success).toBe(false);
    expect(result.restored).toEqual([]);
    expect(result.error).toContain("preflight");
    expect(readFileSync(join(tempDir, "safe.txt"), "utf8")).toBe("after");
  });

  it("rewinds multiple checkpoints as one ordered operation", () => {
    writeFileSync(join(tempDir, "sequence.txt"), "latest", "utf8");
    const manager = new RollbackManager(tempDir);
    const result = manager.rollbackMany([
      {
        id: "cp_44444444444444444444444444444444",
        sessionId: "session-sequence",
        timestamp: new Date().toISOString(),
        toolCallId: "call-later",
        backups: [{ path: "sequence.txt", originalContent: "middle" }],
      },
      {
        id: "cp_55555555555555555555555555555555",
        sessionId: "session-sequence",
        timestamp: new Date().toISOString(),
        toolCallId: "call-earlier",
        backups: [{ path: "sequence.txt", originalContent: "initial" }],
      },
    ]);

    expect(result.success).toBe(true);
    expect(readFileSync(join(tempDir, "sequence.txt"), "utf8")).toBe("initial");
    expect(
      readdirSync(tempDir).filter((name) => name.includes(".cobun-rollback-")),
    ).toEqual([]);
  });

  it("reopens guarded checkpoints and preserves user edits before an all-or-nothing rewind", async () => {
    const manager = new CheckpointManager(tempDir, "guarded");
    const files = ["first.txt", "second.txt"];
    for (const file of files) {
      writeFileSync(join(tempDir, file), "before", "utf8");
      const checkpoint = await manager.captureBeforeState(file, file, true);
      writeFileSync(join(tempDir, file), "after", "utf8");
      manager.recordAfterContent(checkpoint, "after");
    }
    const reloaded = new CheckpointManager(tempDir, "guarded").getCheckpoints();
    writeFileSync(join(tempDir, files[1]), "user edit", "utf8");

    const rollback = new RollbackManager(tempDir);
    expect(rollback.rollbackMany(reloaded)).toMatchObject({
      success: false,
      restored: [],
      error: expect.stringContaining("Newer changes in second.txt"),
    });
    expect(readFileSync(join(tempDir, files[0]), "utf8")).toBe("after");
    expect(readFileSync(join(tempDir, files[1]), "utf8")).toBe("user edit");
    writeFileSync(join(tempDir, files[1]), "after", "utf8");
    expect(rollback.rollbackMany(reloaded).success).toBe(true);
    expect(readFileSync(join(tempDir, files[1]), "utf8")).toBe("before");
  });

  it("keeps a checkpoint pending when the tool edited a different starting version", async () => {
    const file = join(tempDir, "draft.txt");
    writeFileSync(file, "original");
    const manager = new CheckpointManager(tempDir, "changed-before-edit");
    const checkpoint = await manager.captureBeforeState("write", "draft.txt", true);
    writeFileSync(file, "tool output");
    expect(() => manager.recordWriteReceipt(checkpoint, {
      beforeHash: createHash("sha256").update("intervening edit").digest("hex"),
      afterHash: createHash("sha256").update("tool output").digest("hex"),
    })).toThrow(/between checkpoint capture and editing/);
    const [reopened] = new CheckpointManager(tempDir, "changed-before-edit").getCheckpoints();
    expect(reopened.backups[0].expectedHash).toBeNull();
    expect(new RollbackManager(tempDir).rollback(reopened).success).toBe(false);
    expect(readFileSync(file, "utf8")).toBe("tool output");
  });

  it("refuses to checkpoint invalid UTF-8 as lossy text and preserves a UTF-8 BOM", async () => {
    const file = join(tempDir, "bytes");
    writeFileSync(file, Buffer.from([0xff, 0xfe]));
    const manager = new CheckpointManager(tempDir, "utf8");
    await expect(manager.captureBeforeState("binary", "bytes", true)).rejects.toThrow();
    expect(manager.getCheckpoints()).toEqual([]);
    writeFileSync(file, "\ufeffbefore");
    const checkpoint = await manager.captureBeforeState("text", "bytes", true);
    expect(checkpoint.backups[0].originalContent).toBe("\ufeffbefore");
  });

  it("keeps rollback guarded if the edit fingerprint is lost on restart", async () => {
    const session = "guard-marker-lost";
    const file = join(tempDir, "draft.txt");
    writeFileSync(file, "original");
    const manager = new CheckpointManager(tempDir, session);
    const checkpoint = await manager.captureBeforeState("edit", "draft.txt", true);
    manager.recordAfterContent(checkpoint, "agent edit");
    rmSync(join(tempDir, ".cobun", "checkpoints", session, checkpoint.id, "after.json"));
    writeFileSync(file, "new user edit");
    const [restored] = new CheckpointManager(tempDir, session).getCheckpoints();
    expect(restored.backups[0].expectedHash).toBeNull();
    expect(new RollbackManager(tempDir).rollback(restored)).toMatchObject({
      success: false,
      restored: [],
    });
    expect(readFileSync(file, "utf8")).toBe("new user edit");
  });

  it("leaves an interrupted edit intact while its final state is unverified", async () => {
    const filePath = join(tempDir, "pending.txt");
    const manager = new CheckpointManager(tempDir, "pending");
    const checkpoint = await manager.captureBeforeState("pending", "pending.txt", true);
    writeFileSync(filePath, "unverified", "utf8");

    const result = new RollbackManager(tempDir).rollback(checkpoint);
    expect(result.error).toContain("Cannot verify the edit completed");
    expect(readFileSync(filePath, "utf8")).toBe("unverified");
  });

  it("publishes restored content without leaving rollback temporary files", () => {
    const filePath = join(tempDir, "atomic.txt");
    writeFileSync(filePath, "after", "utf8");

    const result = new RollbackManager(tempDir).rollback({
      id: "cp_66666666666666666666666666666666",
      sessionId: "session-atomic-restore",
      timestamp: new Date().toISOString(),
      toolCallId: "call-atomic-restore",
      backups: [{ path: "atomic.txt", originalContent: "before" }],
    });

    expect(result.success).toBe(true);
    expect(readFileSync(filePath, "utf8")).toBe("before");
    expect(
      readdirSync(tempDir).filter((name) => name.includes(".cobun-rollback-")),
    ).toEqual([]);
  });

  it("should reload persisted checkpoints after process restart", async () => {
    const filePath = "persistent.txt";
    const absPath = join(tempDir, filePath);
    writeFileSync(absPath, "before", "utf8");

    const firstManager = new CheckpointManager(tempDir, "session-persisted");
    const checkpoint = await firstManager.captureBeforeState(
      "call-persisted",
      filePath,
    );
    writeFileSync(absPath, "after", "utf8");

    const reloadedManager = new CheckpointManager(tempDir, "session-persisted");
    const reloaded = reloadedManager.getCheckpoints();
    expect(reloaded).toHaveLength(1);
    expect(reloaded[0].id).toBe(checkpoint.id);

    new RollbackManager(tempDir).rollback(reloaded[0]);
    expect(readFileSync(absPath, "utf8")).toBe("before");
  });

  it("publishes only complete checkpoint directories", async () => {
    const manager = new CheckpointManager(tempDir, "session-atomic");
    const checkpoint = await manager.captureBeforeState(
      "call-atomic",
      "new-file.txt",
    );
    const checkpointRoot = join(
      tempDir,
      ".cobun",
      "checkpoints",
      "session-atomic",
    );

    expect(existsSync(join(checkpointRoot, checkpoint.id, "meta.json"))).toBe(
      true,
    );
    expect(
      readdirSync(checkpointRoot).filter((name) => name.startsWith(".pending-")),
    ).toEqual([]);
  });

  it("should remove consumed checkpoints from memory and disk", async () => {
    const manager = new CheckpointManager(tempDir, "session-remove");
    const checkpoint = await manager.captureBeforeState("call-remove", "x.ts");
    manager.removeCheckpoint(checkpoint.id);

    expect(manager.getCheckpoints()).toHaveLength(0);
    const reloaded = new CheckpointManager(tempDir, "session-remove");
    expect(reloaded.getCheckpoints()).toHaveLength(0);
  });

  it("rejects paths outside the workspace instead of recording a false missing-file snapshot", async () => {
    const manager = new CheckpointManager(tempDir, "session-safe-path");

    await expect(
      manager.captureBeforeState("call-unsafe", "../outside.txt"),
    ).rejects.toThrow("outside workspace boundary");
    expect(manager.getCheckpoints()).toHaveLength(0);
  });

  it("rejects checkpoint targets too large to retain safely in memory", async () => {
    const filePath = join(tempDir, "oversized.txt");
    writeFileSync(filePath, "");
    truncateSync(filePath, 16 * 1024 * 1024 + 1);
    const manager = new CheckpointManager(tempDir, "session-size-bound");

    await expect(
      manager.captureBeforeState("call-oversized", "oversized.txt"),
    ).rejects.toThrow("byte limit");
    expect(manager.getCheckpoints()).toHaveLength(0);
  });

  it("ignores tampered checkpoint metadata and cannot delete outside its checkpoint root", () => {
    const sessionId = "session-tampered";
    const checkpointRoot = join(tempDir, ".cobun", "checkpoints", sessionId);
    const forgedDirectory = join(
      checkpointRoot,
      "cp_00000000000000000000000000000000",
    );
    const protectedDirectory = join(
      tempDir,
      ".cobun",
      "checkpoints",
      "protected",
    );
    mkdirSync(forgedDirectory, { recursive: true });
    mkdirSync(protectedDirectory, { recursive: true });
    writeFileSync(join(protectedDirectory, "keep.txt"), "keep", "utf8");
    writeFileSync(
      join(forgedDirectory, "meta.json"),
      JSON.stringify({
        id: "../../protected",
        timestamp: new Date().toISOString(),
        toolCallId: "call-forged",
        filePath: "target.ts",
        exists: false,
      }),
      "utf8",
    );

    const manager = new CheckpointManager(tempDir, sessionId);
    expect(manager.getCheckpoints()).toHaveLength(0);
    expect(() => manager.removeCheckpoint("../../protected")).toThrow(
      "Invalid checkpoint id",
    );
    expect(readFileSync(join(protectedDirectory, "keep.txt"), "utf8")).toBe(
      "keep",
    );
  });

  it("ignores incomplete snapshots instead of treating an existing file as newly created", () => {
    const sessionId = "session-incomplete";
    const checkpointId = "cp_11111111111111111111111111111111";
    const checkpointDirectory = join(
      tempDir,
      ".cobun",
      "checkpoints",
      sessionId,
      checkpointId,
    );
    mkdirSync(checkpointDirectory, { recursive: true });
    writeFileSync(
      join(checkpointDirectory, "meta.json"),
      JSON.stringify({
        id: checkpointId,
        timestamp: new Date().toISOString(),
        toolCallId: "call-incomplete",
        filePath: "existing.ts",
        exists: true,
      }),
      "utf8",
    );

    const manager = new CheckpointManager(tempDir, sessionId);
    expect(manager.getCheckpoints()).toHaveLength(0);
  });

  it("rejects session ids that can escape the checkpoint directory", () => {
    expect(() => new CheckpointManager(tempDir, "../../outside")).toThrowError(
      "Invalid checkpoint session id",
    );
  });

  it("keeps construction side-effect free and initializes idempotently", () => {
    const keyProvider = vi.fn(() => Buffer.alloc(32, 1));
    const manager = new CheckpointManager(tempDir, "session-lifecycle", {
      encrypt: true,
      keyProvider,
    });

    expect(existsSync(join(tempDir, ".cobun"))).toBe(false);
    expect(keyProvider).not.toHaveBeenCalled();
    expect(manager.initialize()).toBe(manager);
    expect(manager.initialize()).toBe(manager);
    expect(manager.getCheckpoints()).toEqual([]);
    expect(keyProvider).not.toHaveBeenCalled();
    expect(existsSync(join(tempDir, ".cobun"))).toBe(false);
  });

  describe("encrypted checkpoint backups", () => {
    const key = Buffer.alloc(32, 7);
    const encryptedOptions = { encrypt: true, keyProvider: () => key };

    it("stores ciphertext on disk and round-trips through a reload", async () => {
      const filePath = "secret.txt";
      writeFileSync(join(tempDir, filePath), "API_KEY=plain-secret", "utf8");

      const manager = new CheckpointManager(
        tempDir,
        "session-enc",
        encryptedOptions,
      );
      const checkpoint = await manager.captureBeforeState("call-enc", filePath);

      const checkpointDir = join(
        tempDir,
        ".cobun",
        "checkpoints",
        "session-enc",
        checkpoint.id,
      );
      expect(existsSync(join(checkpointDir, "backup_content.enc"))).toBe(true);
      expect(existsSync(join(checkpointDir, "backup_content.txt"))).toBe(false);
      expect(
        readFileSync(join(checkpointDir, "backup_content.enc")).includes(
          "plain-secret",
        ),
      ).toBe(false);

      const reloaded = new CheckpointManager(
        tempDir,
        "session-enc",
        encryptedOptions,
      );
      expect(reloaded.getCheckpoints()[0]?.backups[0]?.originalContent).toBe(
        "API_KEY=plain-secret",
      );
    });

    it("skips tampered ciphertext instead of restoring corrupted data", async () => {
      const filePath = "tamper.txt";
      writeFileSync(join(tempDir, filePath), "before", "utf8");
      const manager = new CheckpointManager(
        tempDir,
        "session-tamper-enc",
        encryptedOptions,
      );
      const checkpoint = await manager.captureBeforeState("call-t", filePath);
      const backupPath = join(
        tempDir,
        ".cobun",
        "checkpoints",
        "session-tamper-enc",
        checkpoint.id,
        "backup_content.enc",
      );
      const payload = readFileSync(backupPath);
      payload[payload.length - 1] ^= 0xff;
      writeFileSync(backupPath, payload);

      const reloaded = new CheckpointManager(
        tempDir,
        "session-tamper-enc",
        encryptedOptions,
      );
      expect(reloaded.getCheckpoints()).toHaveLength(0);
    });

    it("still reads legacy plaintext backups and falls back without a key", async () => {
      const filePath = "legacy.txt";
      writeFileSync(join(tempDir, filePath), "legacy-content", "utf8");
      const plaintextManager = new CheckpointManager(tempDir, "session-legacy");
      const checkpoint = await plaintextManager.captureBeforeState(
        "call-l",
        filePath,
      );
      expect(
        existsSync(
          join(
            tempDir,
            ".cobun",
            "checkpoints",
            "session-legacy",
            checkpoint.id,
            "backup_content.txt",
          ),
        ),
      ).toBe(true);

      const encryptedReader = new CheckpointManager(
        tempDir,
        "session-legacy",
        encryptedOptions,
      );
      expect(
        encryptedReader.getCheckpoints()[0]?.backups[0]?.originalContent,
      ).toBe("legacy-content");

      const keylessWriter = new CheckpointManager(tempDir, "session-keyless", {
        encrypt: true,
        keyProvider: () => null,
      });
      const keylessCheckpoint = await keylessWriter.captureBeforeState(
        "call-k",
        filePath,
      );
      expect(
        existsSync(
          join(
            tempDir,
            ".cobun",
            "checkpoints",
            "session-keyless",
            keylessCheckpoint.id,
            "backup_content.txt",
          ),
        ),
      ).toBe(true);
    });
  });
});
