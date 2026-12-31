import { dataPath } from "@cobun-oven/shared";
import { z } from "zod";
import fs from "fs";
import { eventBus } from "../events/EventBus.js";
import { CheckpointManager } from "@cobun-oven/sandbox";
import {
  verificationLog,
  compileChangedFilePattern,
  readBoundedRegularFile,
  redactSecrets,
  resolveSafePath,
  replacePrivateFileAtomically,
} from "@cobun-oven/shared";

import { SessionIdSchema } from "@cobun-oven/session";
import type { ProjectCommandRunner } from "../agent/ProjectCommandExecutor.js";
import {
  captureWorkspaceMutationSnapshot,
  compareWorkspaceMutationSnapshots,
  type WorkspaceMutationSnapshot,
} from "../agent/WorkspaceMutationTracker.js";
const VERIFICATION_CONTRACT_MAX_BYTES = 1_048_576;
const VERIFICATION_BASELINE_MAX_BYTES = 16 * 1024 * 1024;
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);
const VerificationBaselineSchema = z.object({
  instructionId: z.string().min(1).max(500),
  snapshot: z.object({
    fingerprint,
    paths: z.array(z.string()),
    pathFingerprints: z.record(z.string(), fingerprint),
  }),
});

const VerificationSuitesSchema = z
  .record(z.string().min(1).max(200), z.string().max(20_000))
  .refine((suites) => Object.keys(suites).length <= 100, {
    message: "Verification contracts may define at most 100 suites.",
  });
const VerificationFileListSchema = z
  .array(z.string().min(1).max(4_096))
  .max(10_000);

function safeFailureOutput(error: unknown): string {
  const record = typeof error === "object" && error !== null
    ? (error as Record<string, unknown>)
    : {};
  const output = [record.stdout, record.stderr]
    .filter((value): value is string => typeof value === "string" && !!value)
    .join("\n")
    .trim();
  const message = error instanceof Error ? error.message : String(error);
  return verificationLog(output || message);
}

export const VerificationContractSchema = z.object({
  suites: VerificationSuitesSchema.prefault({}),
  allowedModifiedFiles: VerificationFileListSchema.optional(),
  requiredFiles: VerificationFileListSchema.optional(),
  requireChanges: z.boolean().optional(),
  maxRepairAttempts: z.number().int().min(0).max(10).prefault(3),
});

export type VerificationContract = z.infer<typeof VerificationContractSchema>;

export class VerificationContractManager {
  private contract: VerificationContract | null = null;
  private loadError: string | undefined;
  private baseline?: { snapshot: WorkspaceMutationSnapshot | undefined };

  constructor(
    private cwd: string,
    private sessionId: string,
    private checkpointManager: CheckpointManager | undefined,
    private trusted = false,
    private commandTimeoutMs = 120000,
  ) {}

  public initialize(): void {
    this.contract = null;
    this.loadError = undefined;
    this.baseline = undefined;
    if (this.trusted) this.loadContract();
  }

  private loadContract(): void {
    const contractPath = dataPath(this.cwd, "verification.json");
    try {
      const content = readBoundedRegularFile(contractPath, VERIFICATION_CONTRACT_MAX_BYTES);
      if (content === undefined) return;
      this.contract = VerificationContractSchema.parse(JSON.parse(content));
    } catch (error: unknown) {
      this.loadError = `Verification contract could not be loaded: ${safeFailureOutput(error)}`;
      eventBus.emitEvent("warning", { message: this.loadError });
    }
  }

  /** File-only constraints cannot independently validate a mission's behavior. */
  public hasVerificationSuite(): boolean {
    return !this.loadError && !!this.contract
      && Object.values(this.contract.suites).some(command => !!command.trim());
  }

  /** Only explicit file rules can supplement project tests. Invalid contracts still block. */
  public hasFileRulesOnly(): boolean {
    return !this.loadError && this.hasContract() && !this.hasVerificationSuite();
  }

  /** Only a trusted, explicit delivery contract can require an edit on an otherwise read-only turn. */
  public get requiresChanges(): boolean {
    return this.contract?.requireChanges === true;
  }

  public hasContract(): boolean {
    const contract = this.contract;
    return this.loadError !== undefined || Boolean(
      contract && (
        Object.values(contract.suites).some((command) => command.trim())
        || contract.allowedModifiedFiles?.length || contract.requiredFiles?.length
      ),
    );
  }

  /** Reuse only the trusted caller's pinned rules. Intermediate commits are part of the full delta. */
  public forIntegration(
    cwd: string,
    changed: readonly string[],
    tests: readonly string[] = [],
  ): VerificationContractManager {
    const manager = new VerificationContractManager(
      cwd,
      this.sessionId,
      undefined,
      this.trusted,
      this.commandTimeoutMs,
    );
    manager.contract = this.contract;
    manager.loadError = this.loadError;
    manager.integrationDelta = [...changed];
    if (this.trusted && !manager.loadError && !manager.hasVerificationSuite() && tests.length) {
      manager.contract = VerificationContractSchema.parse({
        ...manager.contract,
        suites: Object.fromEntries(
          tests.map((command, index) => ["integration-" + (index + 1), command]),
        ),
      });
    }
    return manager;
  }

  private integrationDelta?: readonly string[];

  private async changedPaths(signal?: AbortSignal): Promise<readonly string[] | undefined> {
    if (this.integrationDelta) return this.integrationDelta;
    const after = await captureWorkspaceMutationSnapshot(this.cwd, {
      signal,
      timeoutMs: this.commandTimeoutMs,
      ignoreCoBunState: true,
    });
    if (!after || (this.baseline && !this.baseline.snapshot)) return;
    return this.baseline
      ? compareWorkspaceMutationSnapshots(this.baseline.snapshot, after)?.paths ?? []
      : after.paths;
  }

  /** Keep the original boundary across a pause or crash; older sessions use the full diff. */
  public async captureRunBaseline(
    signal?: AbortSignal,
    instructionId?: string,
    continuing = false,
  ): Promise<void> {
    if (!this.contract?.allowedModifiedFiles?.length) return;
    const baselinePath = instructionId && resolveSafePath(
      this.cwd,
      dataPath(
        this.cwd,
        "checkpoints",
        SessionIdSchema.parse(this.sessionId),
        "verification-baseline.json",
      ),
    );
    if (continuing) {
      if (baselinePath) {
        try {
          const saved = readBoundedRegularFile(baselinePath, VERIFICATION_BASELINE_MAX_BYTES);
          const parsed = saved && VerificationBaselineSchema.parse(JSON.parse(saved));
          if (parsed && parsed.instructionId === instructionId)
            this.baseline = { snapshot: parsed.snapshot };
        } catch {
          // A missing or damaged baseline cannot exempt any changed path.
        }
      }
      return;
    }

    const snapshot = await captureWorkspaceMutationSnapshot(this.cwd, {
      signal,
      timeoutMs: this.commandTimeoutMs,
      ignoreCoBunState: true,
    });
    this.baseline = { snapshot };
    if (baselinePath) {
      const serialized = snapshot ? JSON.stringify({ instructionId, snapshot }) : "";
      replacePrivateFileAtomically(
        baselinePath,
        Buffer.byteLength(serialized) <= VERIFICATION_BASELINE_MAX_BYTES ? serialized : "",
      );
    }
  }

  public get requiredFiles(): readonly string[] {
    return this.contract?.requiredFiles ?? [];
  }

  public getMaxRepairAttempts(): number {
    return this.contract?.maxRepairAttempts ?? 0;
  }

  public async runVerification(
    execute?: ProjectCommandRunner,
    signal?: AbortSignal,
    confirmInputs?: () => Promise<string | undefined>,
  ): Promise<{
    success: boolean;
    error?: string;
  }> {
    if (this.loadError) return { success: false, error: this.loadError };
    if (!this.contract || !this.hasContract()) {
      return { success: true };
    }

    eventBus.emitEvent("verification_started", { type: "contract" });

    try {
      // 1. Run configured suites
      const suites = this.contract.suites;
      for (const [name, command] of Object.entries(suites)) {
        signal?.throwIfAborted();
        if (command.trim()) {
          eventBus.emitEvent("info", {
            message: redactSecrets(
              `Running verification suite: ${name} (${command})...`,
            ),
          });
          try {
            if (!execute)
              throw new Error(
                "Verification requires a policy-controlled project command executor.",
              );
            await execute({ command });
          } catch (error: unknown) {
            const output = safeFailureOutput(error);
            eventBus.emitEvent("verification_ended", {
              success: false,
              results: { suite: name, error: output },
            });
            return {
              success: false,
              error: `Verification suite "${name}" failed with output:\n${output}`,
            };
          }
        }
      }

      // 2. Check allowed modified files bounds
      if (
        this.contract.allowedModifiedFiles
        && this.contract.allowedModifiedFiles.length > 0
      ) {
        eventBus.emitEvent("info", {
          message: "Checking modified files bounds...",
        });
        const modifiedFiles = await this.changedPaths(signal);
        if (!modifiedFiles) {
          const message =
            "Unable to verify modified-file bounds because Git workspace state could not be captured.";
          eventBus.emitEvent("verification_ended", { success: false, results: { error: message } });
          return { success: false, error: message };
        }
        const patterns = this.contract.allowedModifiedFiles;
        const rules = patterns.map(compileChangedFilePattern);
        for (const file of modifiedFiles) {
          if (file === ".cobun" || file.startsWith(".cobun/")) continue;
          if (!rules.some(match => match(file))) {
            eventBus.emitEvent("verification_ended", {
              success: false,
              results: { fileBoundsViolation: file },
            });
            return {
              success: false,
              error: `Modified file "${file}" violates the allowed bounds pattern(s): ${
                patterns.join(", ")
              }`,
            };
          }
        }
      }

      // 3. Verify required files are produced
      if (
        this.contract.requiredFiles
        && this.contract.requiredFiles.length > 0
      ) {
        eventBus.emitEvent("info", {
          message: "Verifying required files existence...",
        });
        for (const requiredFile of this.contract.requiredFiles) {
          const filePath = resolveSafePath(this.cwd, requiredFile);
          if (!fs.statSync(filePath, { throwIfNoEntry: false })?.isFile()) {
            eventBus.emitEvent("verification_ended", {
              success: false,
              results: { missingRequiredFile: requiredFile },
            });
            return {
              success: false,
              error: `Required file "${requiredFile}" was not produced/found.`,
            };
          }
        }
      }

      signal?.throwIfAborted();
      const stale = await confirmInputs?.();
      if (stale) throw new Error(stale);
      eventBus.emitEvent("verification_ended", { success: true });
      return { success: true };
    } catch (error: unknown) {
      const message = safeFailureOutput(error);
      eventBus.emitEvent("verification_ended", {
        success: false,
        results: { error: message },
      });
      return { success: false, error: message };
    }
  }
}
