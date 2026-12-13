import { DaemonTaskNotFound } from "./DaemonRequestError.js";
import { existsSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, parse, relative, resolve, sep } from "node:path";
import { resolveSafePath } from "@cobun-oven/shared";
import { PublicTaskSchema } from "./DaemonApi.js";
import {
  DaemonSubmissionLookupSchema,
  type DaemonIdentity,
  type DaemonStartTask,
  type DaemonTaskId,
  type DaemonTaskRecord,
} from "./DaemonProtocol.js";
import type { DaemonStore } from "./DaemonStore.js";
import type { DaemonTaskRuntime } from "./DaemonTaskRuntime.js";

type TaskRepository = Pick<
  DaemonStore,
  "admitTask" | "lookupSubmission" | "listTasks" | "getTask" | "removeTask" | "resumeTask"
>;

/** Task operations shared by authorized host adapters. Roots constrain execution on this worker. */
export class DaemonTaskService {
  private readonly roots: readonly string[];

  constructor(
    private readonly store: TaskRepository,
    private readonly runtime: Pick<DaemonTaskRuntime, "wake" | "cancel">,
    roots: readonly string[],
  ) {
    this.roots = roots.map(root => resolve(root));
  }

  public canRun(cwd: string): boolean {
    try {
      canonicalAllowedWorkspace(cwd, this.roots);
      return true;
    } catch {
      return false;
    }
  }

  public admit(input: DaemonStartTask, principal: DaemonIdentity) {
    const cwd = canonicalAllowedWorkspace(input.cwd, this.roots);
    const { task, replayed } = this.store.admitTask({ ...input, cwd }, principal);
    if (task.state === "queued") this.runtime.wake();
    return { task: PublicTaskSchema.parse(task), replayed };
  }

  public lookup(submission: DaemonStartTask, principal: DaemonIdentity) {
    const input = DaemonSubmissionLookupSchema.parse(submission);
    const requested = resolve(input.cwd);
    // A matching receipt remains readable when its original workspace has been removed.
    const cwd = existsSync(requested)
      ? realpathSync.native(requested)
      : resolveSafePath(parse(requested).root, requested, "physical");
    const task = this.store.lookupSubmission({ ...input, cwd }, principal);
    return task && PublicTaskSchema.parse(task);
  }

  /** Freeze selection on the first page. Later reads may see newer states for the same IDs. */
  public list(
    { limit, pageBytes, ids }: { limit: number; pageBytes?: number; ids?: DaemonTaskId[] },
  ) {
    const selected = ids ?? this.store.listTasks(limit);
    const tasks: DaemonTaskRecord[] = [];
    const response = { schemaVersion: 1, ok: true, tasks };
    // Reserve room for every outstanding ID before adding records. IDs are validated ASCII.
    const pending = selected.map(item => typeof item === "string" ? item : item.id);
    let size = Buffer.byteLength(JSON.stringify({ ...response, remainingIds: pending }));
    for (const item of selected) {
      const record = typeof item === "string" ? this.store.getTask(item) : item;
      if (!record) throw new DaemonTaskNotFound(String(item));
      const task = PublicTaskSchema.parse(record);
      if (pageBytes) {
        size += Buffer.byteLength(JSON.stringify(task)) - task.id.length - 2;
        if (size > pageBytes) return { ...response, remainingIds: pending.slice(tasks.length) };
      }
      tasks.push(task);
    }
    return response;
  }

  public get(id: DaemonTaskId) {
    const task = this.store.getTask(id);
    return task && PublicTaskSchema.parse(task);
  }

  public remove(id: DaemonTaskId) {
    const { state, attempt } = this.store.removeTask(id);
    return { id, state, attempt };
  }

  public control(id: DaemonTaskId, action: "resume" | "cancel", expectedAttempt: number) {
    const task = action === "cancel"
      ? this.runtime.cancel(id, expectedAttempt)
      : this.store.resumeTask(id, expectedAttempt);
    this.runtime.wake();
    return PublicTaskSchema.parse(task);
  }
}

function canonicalAllowedWorkspace(input: string, roots: readonly string[]): string {
  const requested = resolve(input);
  if (!existsSync(requested) || !statSync(requested).isDirectory()) {
    throw new Error(`Task workspace does not exist: ${requested}`);
  }
  const canonical = realpathSync.native(requested);
  for (const root of roots) {
    const allowedPath = resolve(root);
    if (!existsSync(allowedPath) || !statSync(allowedPath).isDirectory()) {
      continue;
    }
    const allowed = realpathSync.native(allowedPath);
    const relation = relative(allowed, canonical);
    if (
      relation === ""
      || (relation !== ".." && !relation.startsWith(".." + sep) && !isAbsolute(relation))
    ) {
      return canonical;
    }
  }
  throw new Error("Task workspace is outside the daemon's allowed roots.");
}
