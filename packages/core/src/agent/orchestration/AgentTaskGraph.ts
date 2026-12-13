import { z } from "zod";
import { AgentTaskAccessSchema, ownershipKeys, ownershipKeysOverlap } from "./AgentOwnership.js";

const AgentTaskGraphSchema = z
  .array(
    z.object({
      id: z.string().min(1).max(128),
      dependsOn: z.array(z.string().min(1).max(128)).max(64).prefault([]),
      access: AgentTaskAccessSchema.optional(),
      timeoutMs: z.number().finite().optional(),
    }),
  )
  .max(128)
  .superRefine((tasks, context) => {
    const ids = new Set<string>();
    for (const [index, task] of tasks.entries()) {
      if (ids.has(task.id)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: [index, "id"],
          message: `Duplicate task id: ${task.id}`,
        });
      }
      ids.add(task.id);
    }
    for (const [index, task] of tasks.entries()) {
      for (const dependency of task.dependsOn) {
        if (!ids.has(dependency)) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: [index, "dependsOn"],
            message: `Unknown dependency: ${dependency}`,
          });
        }
      }
    }
  });

export interface AgentTaskAccess {
  mode: "read" | "write";
  /** Normalized logical ownership scopes. `*` conflicts with every scope. */
  scopes: string[];
}

export interface AgentTask<T> {
  id: string;
  dependsOn?: string[];
  timeoutMs?: number;
  access?: AgentTaskAccess;
  run(signal: AbortSignal): Promise<T>;
}

/** Snapshot mutable inputs once. An invalid graph must never dispatch a partial batch. */
export function compileTaskGraph<T>(tasks: AgentTask<T>[]) {
  const metadata = AgentTaskGraphSchema.parse(tasks);
  const plan = metadata.map((task, index) => {
    const run = tasks[index].run;
    if (typeof run !== "function") throw Error("Agent task has no runner: " + task.id);
    return {
      ...task,
      keys: ownershipKeys(task.access?.scopes ?? ["*"]),
      run: run.bind(tasks[index]),
    };
  });
  return { plan, blocked: dependencyStages(plan).blocked };
}

/** Partition a validated task list into stable groups whose prerequisites have all settled. */
export function dependencyStages<T extends { id: string; dependsOn?: readonly string[] }>(
  tasks: readonly T[],
) {
  const remaining = new Map(tasks.map(task => [task.id, task]));
  const done = new Set<string>();
  const stages: T[][] = [];
  while (remaining.size) {
    const ready = [...remaining.values()].filter(task =>
      task.dependsOn?.every(id => done.has(id)) ?? true
    );
    if (!ready.length) break;
    stages.push(ready);
    for (const task of ready) {
      remaining.delete(task.id);
      done.add(task.id);
    }
  }
  return { stages, blocked: [...remaining.keys()] };
}

export type ScheduledTask<T> = AgentTask<T> & { keys: string[] };
/** Read-only tasks can share access even if their scope keys intersect. */
export function conflicts<T>(left: ScheduledTask<T>, right: ScheduledTask<T>): boolean {
  return (left.access?.mode === "write" || right.access?.mode === "write")
    && ownershipKeysOverlap(left.keys, right.keys);
}
