/** The host owns each recipe. Clients only select an existing task and its observed snapshot. */
export type WebUiTaskAction =
  | { action: "plan" | "parallel-improve" | "parallel-staged" }
  | {
    action: "resume-run";
    runId: string;
    revision?: string;
    selection?: { files: string[]; apply: boolean };
  }
  | { action: "resume-agent"; runId: string; agentId: string; revision: string };

/** Keep the retry key and durable fingerprint in sync, including distinct recovery attempts. */
export function taskIdentity(task: WebUiTaskAction): string[] {
  if (task.action === "resume-agent")
    return ["task", task.action, task.runId, task.agentId, task.revision];
  if (task.action === "resume-run")
    return [
      "task",
      task.action,
      task.runId,
      ...(task.revision ? [task.revision] : []),
      ...(task.selection
        ? [task.selection.apply ? "apply" : "check", ...task.selection.files]
        : []),
    ];
  return ["task", task.action];
}

/** Translate existing task buttons and palette items without copying arbitrary DOM fields. */
export function taskFromDataset(dataset: DOMStringMap): WebUiTaskAction | undefined {
  const { taskAction: action, runId, agentId, revision } = dataset;
  if (action === "plan" || action === "parallel-improve" || action === "parallel-staged")
    return { action };
  if (!runId) return;
  if (action === "resume-run") {
    if (!dataset.selection) return { action, runId, revision };
    try {
      const files: unknown = JSON.parse(dataset.selection);
      if (
        revision && Array.isArray(files) && files.length && files.every(f => typeof f === "string")
      )
        return { action, runId, revision, selection: { files, apply: dataset.apply === "true" } };
    } catch {
      return;
    }
    return;
  }
  if (action === "resume-agent" && agentId && revision) return { action, runId, agentId, revision };
}
