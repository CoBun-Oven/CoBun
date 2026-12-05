import { existsSync, unlinkSync } from "fs";
import { join } from "path";
import { tryAcquireLocalWriterLock } from "@cobun-oven/session";
import { z } from "zod";
import {
  ensurePrivateDirectory,
  readBoundedRegularFile,
  replacePrivateFileAtomically,
  resolveSafePath,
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
    return WorkflowRunSchema.parse(JSON.parse(raw));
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

  private recoverLegacyOwner(directory: string, recover: boolean): void {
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
    if (alive || !recover) {
      throw new Error(
        "A workflow owner is active or interrupted. Wait for it, or explicitly resume after its process exits.",
      );
    }
    if (readBoundedRegularFile(path, 4096) !== raw)
      throw new Error("Workflow owner changed; retry resume.");
    unlinkSync(path);
  }
}
