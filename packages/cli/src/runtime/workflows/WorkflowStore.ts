import { existsSync, unlinkSync } from "fs";
import { join } from "path";
import { z } from "zod";
import {
  ensurePrivateDirectory,
  readBoundedRegularFile,
  replacePrivateFileAtomically,
  resolveSafePath,
  tryAcquireLocalLock,
  tryAcquireLocalWriterLock,
} from "@cobun-oven/shared";
import { WorkflowRunSchema, type WorkflowRun } from "./WorkflowSchema.js";

const Owner = z.object({
  pid: z.number().int().positive(),
  token: z.string().uuid(),
});
/** Atomic local state. Constructors do not touch disk. */
export class WorkflowStore {
  constructor(private readonly cwd: string) {}

  private directory(): string {
    return resolveSafePath(this.cwd, ".cobun/workflow-runs");
  }
  private path(id: string): string {
    WorkflowRunSchema.shape.id.parse(id);
    return resolveSafePath(this.cwd, `${this.directory()}/${id}.json`);
  }
  read(id: string): WorkflowRun {
    const raw = readBoundedRegularFile(this.path(id), 1024 * 1024);
    if (!raw) throw new Error(`Workflow run ${id} was not found.`);
    const run = WorkflowRunSchema.parse(JSON.parse(raw));
    if (run.id !== id) throw new Error("Workflow record does not match its requested run ID.");
    return run;
  }
  /** Report a stopped writer without changing the saved evidence or retrying a stage. */
  status(id: string): WorkflowRun {
    const run = this.read(id);
    if (run.status !== "running") return run;
    const directory = this.directory();
    const guard = this.runGuardPath(id);
    // Snapshots from older versions and restored backups have only the workspace-wide guard.
    const release = existsSync(guard)
      ? tryAcquireLocalLock(guard, "read")
      : tryAcquireLocalWriterLock(join(directory, "owner.sqlite"));
    if (!release) return run;
    try {
      const current = this.read(id);
      if (current.status === "running" && !this.legacyOwner(directory)?.alive) {
        current.status = "interrupted";
        for (const stage of current.stages)
          if (stage.status === "running") stage.status = "interrupted";
      }
      return current;
    } finally {
      release();
    }
  }

  /** Permanently cancel an inactive run. Replayed requests preserve its original terminal record. */
  cancel(id: string): void {
    if (this.read(id).status === "cancelled") return;
    const release = this.acquire(true);
    try {
      const run = this.read(id);
      if (run.status === "cancelled") return;
      if (run.status === "completed") throw new Error("Completed workflows cannot be cancelled.");
      run.status = "cancelled";
      run.updatedAt = new Date().toISOString();
      for (const stage of run.stages)
        if (stage.status === "running") stage.status = "interrupted";
      this.save(run);
    } finally {
      release();
    }
  }

  private runGuardPath(id: string): string {
    WorkflowRunSchema.shape.id.parse(id);
    return resolveSafePath(this.directory(), `.ownership/${id}.sqlite`);
  }

  /** Bind the workspace writer to its run so observers can distinguish other active workflows. */
  acquireRun(id: string, recover: boolean): () => void {
    const releaseWorkspace = this.acquire(recover);
    try {
      ensurePrivateDirectory(resolveSafePath(this.directory(), ".ownership"));
      const releaseRun = tryAcquireLocalLock(this.runGuardPath(id), "exclusive", 1000);
      if (!releaseRun) throw new Error("The workflow run is busy.");
      return () => {
        try {
          releaseRun();
        } finally {
          releaseWorkspace();
        }
      };
    } catch (error) {
      releaseWorkspace();
      throw error;
    }
  }

  save(run: WorkflowRun): void {
    const checked = WorkflowRunSchema.parse(run);
    ensurePrivateDirectory(this.directory());
    replacePrivateFileAtomically(
      this.path(run.id),
      JSON.stringify(checked, null, 2),
    );
  }
  /** Hold one workspace-wide owner across asynchronous stages and release it on process exit. */
  acquire(recover: boolean): () => void {
    const directory = this.directory();
    ensurePrivateDirectory(directory);
    const release = tryAcquireLocalWriterLock(join(directory, "owner.sqlite"));
    if (!release) throw new Error("A workflow owner is already active in this workspace.");
    try {
      this.recoverLegacyOwner(directory, recover);
      return release;
    } catch (error) {
      release();
      throw error;
    }
  }

  private legacyOwner(directory: string): { raw: string; alive: boolean } | undefined {
    // Earlier releases can still be running in another terminal.
    if (existsSync(join(directory, "recovery.lock"))) {
      throw new Error(
        "A previous workflow recovery left a guard file. Check that its process stopped before removing recovery.lock.",
      );
    }
    const path = join(directory, "owner.json");
    const raw = readBoundedRegularFile(path, 4096);
    if (raw === undefined) return;

    let owner: z.infer<typeof Owner>;
    try {
      owner = Owner.parse(JSON.parse(raw));
    } catch {
      throw new Error(
        "Workflow lock is unreadable; inspect .cobun/workflow-runs/owner.json before manual recovery.",
      );
    }
    let alive = true;
    try {
      process.kill(owner.pid, 0);
    } catch (error: unknown) {
      alive = typeof error !== "object" || error === null || !("code" in error)
        || error.code !== "ESRCH";
    }
    return { raw, alive };
  }

  private recoverLegacyOwner(directory: string, recover: boolean): void {
    const owner = this.legacyOwner(directory);
    if (!owner) return;
    if (owner.alive || !recover) {
      throw new Error(
        "A workflow owner is active or interrupted. Wait for it, or explicitly resume after its process exits.",
      );
    }
    const path = join(directory, "owner.json");
    if (readBoundedRegularFile(path, 4096) !== owner.raw)
      throw new Error("Workflow owner changed; retry resume.");
    unlinkSync(path);
  }
}
