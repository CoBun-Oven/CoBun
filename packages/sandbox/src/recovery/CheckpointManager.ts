import { dataPath, DATA_DIRECTORY_NAME } from "@cobun-oven/shared";
import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync } from "fs";
import { join } from "path";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "crypto";
import { z } from "zod";
import {
  ensurePrivateDirectory,
  generateId,
  readBoundedRegularFile,
  readBoundedRegularFileBuffer,
  replacePrivateFileAtomically,
  resolveSafePath,
  writePrivateFile,
} from "@cobun-oven/shared";
import { FileBackup, Checkpoint } from "../types.js";

const contentDigest = z.string().regex(/^[a-f0-9]{64}$/);
const FileWriteReceiptSchema = z.object({
  beforeHash: contentDigest.nullable(),
  afterHash: contentDigest,
});

const SafePathSegmentSchema = z
  .string()
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/);
const CheckpointIdSchema = z.string().regex(/^cp_[a-f0-9]{32}$/);
const PatchCheckpointSchema = z.object({
  group: z.uuid(),
  originalMode: z.number().int().min(0).max(0o777).optional(),
  expectedMode: z.number().int().min(0).max(0o777).optional(),
}).strict();
const PersistedCheckpointMetadataSchema = z
  .object({
    id: CheckpointIdSchema,
    timestamp: z.string().datetime(),
    toolCallId: z.string().min(1).max(256),
    filePath: z.string().min(1).max(4096),
    exists: z.boolean(),
    guarded: z.literal(true).optional(),
    patch: PatchCheckpointSchema.optional(),
  })
  .strict();

/** `backup_content.enc` layout: 12-byte IV ‖ 16-byte GCM tag ‖ ciphertext. */
const ENCRYPTED_BACKUP_IV_BYTES = 12;
const ENCRYPTED_BACKUP_TAG_BYTES = 16;
const CHECKPOINT_METADATA_MAX_BYTES = 64 * 1024;
const CHECKPOINT_CONTENT_MAX_BYTES = 16 * 1024 * 1024;

export interface CheckpointManagerOptions {
  /** Encrypt backup contents at rest when a key is available. */
  encrypt?: boolean;
  /** Supplies the 32-byte key; null disables encryption for this session. */
  keyProvider?: () => Buffer | null;
}

export class CheckpointManager {
  private checkpoints: Checkpoint[] = [];
  private checkpointRoot: string | undefined;
  private initialized = false;
  private encryptionKey: Buffer | null | undefined;

  constructor(
    private cwd: string,
    private sessionId: string,
    private readonly options: CheckpointManagerOptions = {},
  ) {
    if (!SafePathSegmentSchema.safeParse(sessionId).success) {
      throw new Error(`Invalid checkpoint session id: ${sessionId}`);
    }
    this.checkpointRoot = dataPath(cwd, "checkpoints", sessionId);
  }

  /** Validate and load durable state explicitly, keeping construction I/O-free. */
  public initialize(): this {
    if (this.initialized) return this;
    this.checkpointRoot = resolveSafePath(
      this.cwd,
      join(DATA_DIRECTORY_NAME, "checkpoints", this.sessionId),
    );
    this.initialized = true;
    try {
      this.loadPersistedCheckpoints();
    } catch (error) {
      this.initialized = false;
      throw error;
    }
    return this;
  }

  private resolveEncryptionKey(): Buffer | null {
    if (this.encryptionKey !== undefined) return this.encryptionKey;
    this.encryptionKey = this.options.encrypt && this.options.keyProvider
      ? this.options.keyProvider()
      : null;
    if (this.encryptionKey && this.encryptionKey.length !== 32) {
      this.encryptionKey = null;
    }
    return this.encryptionKey;
  }

  private encryptBackup(content: string, key: Buffer): Buffer {
    const iv = randomBytes(ENCRYPTED_BACKUP_IV_BYTES);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const ciphertext = Buffer.concat([
      cipher.update(content, "utf8"),
      cipher.final(),
    ]);
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
  }

  private decryptBackup(payload: Buffer, key: Buffer): string {
    const iv = payload.subarray(0, ENCRYPTED_BACKUP_IV_BYTES);
    const tag = payload.subarray(
      ENCRYPTED_BACKUP_IV_BYTES,
      ENCRYPTED_BACKUP_IV_BYTES + ENCRYPTED_BACKUP_TAG_BYTES,
    );
    const ciphertext = payload.subarray(
      ENCRYPTED_BACKUP_IV_BYTES + ENCRYPTED_BACKUP_TAG_BYTES,
    );
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString("utf8");
  }

  private getSessionCheckpointDir(): string {
    if (!this.initialized) this.initialize();
    if (!this.checkpointRoot)
      throw new Error("Checkpoint root is unavailable.");
    return this.checkpointRoot;
  }

  private loadPersistedCheckpoints(): void {
    const sessionDir = this.getSessionCheckpointDir();
    if (!existsSync(sessionDir)) return;

    const loaded: Checkpoint[] = [];
    for (const entry of readdirSync(sessionDir, { withFileTypes: true })) {
      if (
        !entry.isDirectory()
        || !CheckpointIdSchema.safeParse(entry.name).success
      ) {
        continue;
      }
      const checkpointDir = resolveSafePath(sessionDir, entry.name);
      const metaPath = resolveSafePath(checkpointDir, "meta.json");
      if (!existsSync(metaPath)) continue;
      try {
        const parsed = PersistedCheckpointMetadataSchema.safeParse(
          JSON.parse(
            readBoundedRegularFile(metaPath, CHECKPOINT_METADATA_MAX_BYTES)
              ?? "",
          ) as unknown,
        );
        if (!parsed.success || parsed.data.id !== entry.name) {
          continue;
        }
        const meta = parsed.data;
        resolveSafePath(this.cwd, meta.filePath);
        const originalContent = meta.exists
          ? this.readPersistedBackup(checkpointDir)
          : null;
        if (meta.exists && originalContent === null) continue;
        const afterState = readBoundedRegularFile(
          resolveSafePath(checkpointDir, "after.json"),
          128,
        );
        const expectedHash = afterState === undefined
          ? (meta.guarded || meta.patch ? null : undefined)
          : meta.patch && afterState === '"absent"'
          ? "absent"
          : this.parseExpectedHash(afterState);
        loaded.push({
          id: meta.id,
          sessionId: this.sessionId,
          timestamp: meta.timestamp,
          toolCallId: meta.toolCallId,
          patchGroup: meta.patch?.group,
          backups: [
            {
              path: meta.filePath,
              originalContent,
              originalMode: meta.patch?.originalMode,
              expectedMode: meta.patch?.expectedMode,
              ...(expectedHash !== undefined ? { expectedHash } : {}),
            },
          ],
        });
      } catch {
        // Ignore incomplete checkpoints instead of blocking session recovery.
      }
    }
    loaded.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
    this.checkpoints = loaded;
  }

  /**
   * Read one persisted backup, whichever representation exists. Encrypted
   * backups that no longer authenticate (tampering, key rotation) are treated
   * as missing so session recovery continues without them.
   */
  private readPersistedBackup(checkpointDir: string): string | null {
    const encryptedPath = resolveSafePath(checkpointDir, "backup_content.enc");
    if (existsSync(encryptedPath)) {
      const key = this.resolveEncryptionKey();
      if (!key) return null;
      try {
        const payload = readBoundedRegularFileBuffer(
          encryptedPath,
          CHECKPOINT_CONTENT_MAX_BYTES
            + ENCRYPTED_BACKUP_IV_BYTES
            + ENCRYPTED_BACKUP_TAG_BYTES,
        );
        return payload ? this.decryptBackup(payload, key) : null;
      } catch {
        return null;
      }
    }
    const plaintextPath = resolveSafePath(checkpointDir, "backup_content.txt");
    if (!existsSync(plaintextPath)) return null;
    return (
      readBoundedRegularFile(plaintextPath, CHECKPOINT_CONTENT_MAX_BYTES)
        ?? null
    );
  }

  public async captureBeforeState(
    toolCallId: string,
    filePath: string,
    guardRollback = false,
  ): Promise<Checkpoint> {
    return this.captureFile(toolCallId, filePath, guardRollback);
  }

  /** Persist the preimage before a patch step and bind its receipt only after publication. */
  public async preparePatchFile(
    toolCallId: string,
    group: string,
    filePath: string,
    before: { text: string; mode: number } | null,
    after: { text: string; mode: number } | null,
  ): Promise<{ confirm(): void; discard(): void }> {
    const patch = PatchCheckpointSchema.parse({
      group,
      originalMode: before?.mode,
      expectedMode: after?.mode,
    });
    const checkpoint = await this.captureFile(toolCallId, filePath, true, patch);
    const discard = () => this.removeCheckpoint(checkpoint.id);
    if (checkpoint.backups[0].originalContent !== (before?.text ?? null)) {
      discard();
      throw new Error(`File changed before the patch checkpoint: ${filePath}`);
    }
    const hash = after ? createHash("sha256").update(after.text).digest("hex") : "absent";
    return { confirm: () => this.recordAfterHash(checkpoint, hash), discard };
  }

  private async captureFile(
    toolCallId: string,
    filePath: string,
    guardRollback: boolean,
    patch?: z.infer<typeof PatchCheckpointSchema>,
  ): Promise<Checkpoint> {
    const validToolCallId = z.string().min(1).max(256).parse(toolCallId);
    const validFilePath = z.string().min(1).max(4096).parse(filePath);
    const safePath = resolveSafePath(this.cwd, validFilePath);
    let originalContent: string | null = null;
    if (existsSync(safePath)) {
      const stats = lstatSync(safePath);
      if (!stats.isFile() && !stats.isSymbolicLink()) {
        throw new Error(`Checkpoint target must be a file: ${validFilePath}`);
      }
      const bytes = readBoundedRegularFileBuffer(safePath, CHECKPOINT_CONTENT_MAX_BYTES);
      if (bytes === undefined) {
        throw new Error(`Checkpoint target disappeared: ${validFilePath}`);
      }
      originalContent = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    }

    const backup: FileBackup = {
      path: validFilePath,
      originalContent,
      originalMode: patch?.originalMode,
      expectedMode: patch?.expectedMode,
      ...(guardRollback ? { expectedHash: null } : {}),
    };

    const checkpoint: Checkpoint = {
      id: generateId("cp"),
      sessionId: this.sessionId,
      timestamp: new Date().toISOString(),
      toolCallId: validToolCallId,
      backups: [backup],
      patchGroup: patch?.group,
    };

    const sessionDir = this.getSessionCheckpointDir();
    ensurePrivateDirectory(sessionDir);
    const checkpointDir = resolveSafePath(sessionDir, checkpoint.id);
    const stagingDir = resolveSafePath(
      sessionDir,
      `.pending-${checkpoint.id}-${randomBytes(8).toString("hex")}`,
    );
    mkdirSync(stagingDir, { recursive: false, mode: 0o700 });
    try {
      if (guardRollback) writePrivateFile(join(stagingDir, "after.json"), "null");
      if (originalContent !== null) {
        const key = this.resolveEncryptionKey();
        if (key) {
          writePrivateFile(
            join(stagingDir, "backup_content.enc"),
            this.encryptBackup(originalContent, key),
          );
        } else {
          writePrivateFile(
            join(stagingDir, "backup_content.txt"),
            originalContent,
          );
        }
      }
      writePrivateFile(
        join(stagingDir, "meta.json"),
        JSON.stringify({
          id: checkpoint.id,
          timestamp: checkpoint.timestamp,
          toolCallId: validToolCallId,
          filePath: validFilePath,
          exists: originalContent !== null,
          patch,
          ...(guardRollback ? { guarded: true } : {}),
        }),
      );
      renameSync(stagingDir, checkpointDir);
    } catch (error) {
      rmSync(stagingDir, { recursive: true, force: true });
      throw error;
    }

    // Only expose a checkpoint after its complete on-disk representation has
    // been committed. Interrupted writes therefore cannot create false rewind
    // targets in the live session.
    this.checkpoints.push(checkpoint);

    return checkpoint;
  }

  private parseExpectedHash(raw: string): string | null {
    return /^"[a-f0-9]{64}"$/.test(raw) ? raw.slice(1, -1) : null;
  }

  /** Recheck the captured input after hooks and admission waits, just before an editor starts. */
  public assertBeforeEdit(checkpoint: Checkpoint): void {
    for (const backup of checkpoint.backups) {
      const current = readBoundedRegularFileBuffer(
        resolveSafePath(this.cwd, backup.path),
        CHECKPOINT_CONTENT_MAX_BYTES,
      );
      const matches = backup.originalContent === null
        ? current === undefined
        : current?.equals(Buffer.from(backup.originalContent));
      if (!matches)
        throw new Error(
          `The file changed since checkpoint capture: ${backup.path}. Re-read it before editing.`,
        );
    }
  }

  /** Bind rollback to the writer's input and output, even if another writer has since run. */
  public recordWriteReceipt(checkpoint: Checkpoint, receipt: unknown): void {
    const parsed = FileWriteReceiptSchema.parse(receipt);
    const original = checkpoint.backups[0]?.originalContent;
    const before = original == null ? null : createHash("sha256").update(original).digest("hex");
    if (before !== parsed.beforeHash)
      throw new Error(
        "The file changed between checkpoint capture and editing. Automatic rollback is unavailable.",
      );
    this.recordAfterHash(checkpoint, parsed.afterHash);
  }

  /** Record the exact bytes eligible for a guarded restore. */
  public recordAfterContent(checkpoint: Checkpoint, content: string | Buffer): void {
    this.recordAfterHash(checkpoint, createHash("sha256").update(content).digest("hex"));
  }

  private recordAfterHash(checkpoint: Checkpoint, hash: string): void {
    const backup = checkpoint.backups[0];
    if (!backup || backup.expectedHash === undefined) return;
    if (!this.checkpoints.includes(checkpoint)) throw new Error("Checkpoint is no longer active.");
    const marker = resolveSafePath(
      this.getSessionCheckpointDir(),
      join(checkpoint.id, "after.json"),
    );
    replacePrivateFileAtomically(marker, JSON.stringify(hash));
    backup.expectedHash = hash;
  }

  public getCheckpoints(): Checkpoint[] {
    if (!this.initialized) this.initialize();
    return [...this.checkpoints];
  }

  public removeCheckpoint(checkpointId: string): void {
    if (!CheckpointIdSchema.safeParse(checkpointId).success) {
      throw new Error(`Invalid checkpoint id: ${checkpointId}`);
    }
    const checkpointDir = resolveSafePath(
      this.getSessionCheckpointDir(),
      checkpointId,
    );
    if (existsSync(checkpointDir)) {
      rmSync(checkpointDir, { recursive: true, force: true });
    }
    this.checkpoints = this.checkpoints.filter(
      (checkpoint) => checkpoint.id !== checkpointId,
    );
  }
}
