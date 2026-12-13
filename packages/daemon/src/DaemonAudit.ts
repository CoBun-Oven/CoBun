import { resolve } from "node:path";
import { redactSecrets, resolveSafePath } from "@cobun-oven/shared";
import {
  EMPTY_AUDIT_DIGEST,
  MAX_AUDIT_ENTRIES,
  type DaemonAuditEntry,
  type DaemonAuditInput,
  type DaemonAuditVerification,
} from "./DaemonAuditProtocol.js";
import { withDaemonAuditFile } from "./DaemonAuditStorage.js";

export {
  DaemonAuditEntrySchema,
  DaemonAuditOutcomeSchema,
  type DaemonAuditEntry,
  type DaemonAuditInput,
  type DaemonAuditOutcome,
  type DaemonAuditVerification,
} from "./DaemonAuditProtocol.js";

export interface DaemonAuditLogSnapshot {
  verification: DaemonAuditVerification;
  entries: DaemonAuditEntry[];
}

/** Bounded, append-only audit log shared by local daemon and Fleet processes. */
export class DaemonAuditLog {
  public constructor(
    private readonly filePath: string,
    private readonly rootDirectory?: string,
  ) {}

  public initialize(): DaemonAuditVerification {
    return withDaemonAuditFile(this.resolveFilePath(), true, file => {
      const { entries, lastDigest } = file.initialize();
      return { valid: true, entries, lastDigest };
    });
  }

  public append(input: DaemonAuditInput): DaemonAuditEntry {
    return withDaemonAuditFile(this.resolveFilePath(), true, file => file.append(input));
  }

  public read(limit = 500): DaemonAuditEntry[] {
    const snapshot = this.snapshot(Math.max(1, limit));
    if (!snapshot.verification.valid) throw new Error(snapshot.verification.error);
    return snapshot.entries;
  }

  public verify(): DaemonAuditVerification {
    return this.snapshot(0).verification;
  }

  /** Verify the chain and read a recent page at the same committed position. */
  public snapshot(limit = 500): DaemonAuditLogSnapshot {
    try {
      const bounded = Number.isFinite(limit)
        ? Math.max(0, Math.min(Math.trunc(limit), MAX_AUDIT_ENTRIES))
        : 500;
      return withDaemonAuditFile(this.resolveFilePath(), false, file => {
        const { head, entries } = file.snapshot(bounded);
        return {
          verification: { valid: true, entries: head.entries, lastDigest: head.lastDigest },
          entries,
        };
      });
    } catch (error) {
      return {
        verification: {
          valid: false,
          entries: 0,
          lastDigest: EMPTY_AUDIT_DIGEST,
          error: redactSecrets(error instanceof Error ? error.message : String(error)),
        },
        entries: [],
      };
    }
  }

  private resolveFilePath(): string {
    const base = this.rootDirectory ? resolve(this.rootDirectory) : process.cwd();
    const path = resolveSafePath(base, this.filePath);
    if (path === base) throw new Error("Daemon audit log path must be a file.");
    return path;
  }
}
