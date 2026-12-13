import { WorkspaceCommandFence } from "@cobun-oven/shared";
import {
  BackgroundTaskRuntime,
  type BackgroundTaskSnapshot,
  type StartBackgroundCommandRequest,
} from "@cobun-oven/tools";

/** Own a hook's process tree until success, failure, timeout or cancellation has settled. */
export async function executeManagedHookProcess(
  request: StartBackgroundCommandRequest,
  signal?: AbortSignal,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  signal?.throwIfAborted();
  const runtime = new BackgroundTaskRuntime({
    workspaceRoot: request.cwd,
    workspaceFence: new WorkspaceCommandFence(request.cwd),
  });
  let task: BackgroundTaskSnapshot | undefined;
  try {
    task = await runtime.startCommand({
      ...request,
      signal,
      notifyOnCompletion: false,
    });
    while (task.status === "running") {
      signal?.throwIfAborted();
      [task] = await runtime.getTasks(
        request.sessionId,
        { taskIds: [task.id], waitMs: 1000 },
        signal,
      );
    }
    signal?.throwIfAborted();
    if (task.status !== "completed" || task.exitCode !== 0) {
      throw Object.assign(
        new Error(`Hook process ${task.status} (exit ${task.exitCode}).`),
        {
          stdout: task.stdout,
          stderr: task.stderr,
          exitCode: task.exitCode ?? undefined,
        },
      );
    }
    return { stdout: task.stdout, stderr: task.stderr, exitCode: task.exitCode };
  } finally {
    try {
      if (task?.status === "running")
        await runtime.killTask(request.sessionId, task.id);
    } finally {
      await runtime.dispose();
    }
  }
}
