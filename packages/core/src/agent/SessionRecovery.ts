import type { CheckpointManager, RollbackManager } from "@cobun-oven/sandbox";
import { resolveSafePath } from "@cobun-oven/shared";
import type { UserInteraction } from "./AgentInteraction.js";
import { tryWorkspaceWriter } from "./turn/WorkspaceWriter.js";

type Recovery = { kind: "last"; previousIds?: ReadonlySet<string> } | {
  kind: "rewind";
  checkpointId: string;
};
const busy =
  "Another session is editing this workspace. Wait for the edit to finish before restoring files.";

/** Hold the workspace writer from checkpoint selection through rollback and journal cleanup.
 * A user-requested rollback must never wait behind a different interactive edit.
 */
export class SessionRecovery {
  public constructor(
    private readonly cwd: string,
    private readonly checkpointManager: Pick<
      CheckpointManager,
      "getCheckpoints" | "removeCheckpoint"
    >,
    private readonly rollbackManager: Pick<RollbackManager, "rollbackMany">,
  ) {}

  public rollback(action: Recovery, interaction: Pick<UserInteraction, "showText">): boolean {
    const release = tryWorkspaceWriter(this.cwd);
    if (!release) {
      interaction.showText(busy);
      return false;
    }
    try {
      return action.kind === "last"
        ? this.last(interaction, action.previousIds)
        : this.rewind(interaction, action.checkpointId);
    } finally {
      release();
    }
  }

  private last(interaction: Pick<UserInteraction, "showText">, previousIds?: ReadonlySet<string>) {
    const checkpoints = this.checkpointManager.getCheckpoints().reverse();
    const last = checkpoints.find((checkpoint) => !previousIds?.has(checkpoint.id));
    if (!last) {
      interaction.showText(
        previousIds
          ? "This turn has no file checkpoint to roll back."
          : "No file checkpoints found to roll back.",
      );
      return false;
    }
    interaction.showText(
      `Rolling back last changes for tool call ${last.toolCallId}...`,
    );
    const group = last.patchGroup
      ? checkpoints.filter(item => item.patchGroup === last.patchGroup)
      : [last];
    const res = this.rollbackManager.rollbackMany(group);
    if (res.success) {
      for (const item of group) this.checkpointManager.removeCheckpoint(item.id);
      interaction.showText(
        `Successfully rolled back: ${res.restored.join(", ")}`,
      );
    } else {
      interaction.showText(`Rollback failed: ${res.error}`);
    }
    return res.success;
  }

  private rewind(interaction: Pick<UserInteraction, "showText">, checkpointId: string) {
    const checkpoints = this.checkpointManager.getCheckpoints();
    const targetIndex = checkpoints.findIndex(
      (checkpoint) => checkpoint.id === checkpointId,
    );
    if (targetIndex === -1) {
      interaction.showText(`Checkpoint not found: ${checkpointId}`);
      return false;
    }

    const group = checkpoints[targetIndex].patchGroup;
    const first = group ? checkpoints.findIndex(item => item.patchGroup === group) : targetIndex;
    const checkpointsToRollback = checkpoints.slice(first).reverse();
    const restored = new Set<string>();
    const result = this.rollbackManager.rollbackMany(checkpointsToRollback);
    if (!result.success) {
      interaction.showText(
        `Rewind failed: ${result.error || "unknown error"}`,
      );
      return false;
    }
    for (const file of result.restored) restored.add(file);
    for (const checkpoint of checkpointsToRollback) {
      this.checkpointManager.removeCheckpoint(checkpoint.id);
    }
    interaction.showText(
      `Rewound ${checkpointsToRollback.length} checkpoint(s): ${Array.from(restored).join(", ")}`,
    );
    return true;
  }

  public files(filePaths: string[]) {
    const release = tryWorkspaceWriter(this.cwd);
    if (!release)
      return { success: false, restored: [], unresolved: [...new Set(filePaths)], error: busy };
    try {
      return this.restore(filePaths);
    } finally {
      release();
    }
  }

  private restore(filePaths: string[]) {
    const checkpoints = this.checkpointManager.getCheckpoints().reverse();
    const selected: Array<{
      requestedPath: string;
      checkpoint: (typeof checkpoints)[number];
      backup: (typeof checkpoints)[number]["backups"][number];
    }> = [];
    const unresolved: string[] = [];
    for (const requestedPath of [...new Set(filePaths)]) {
      let targetAbs: string;
      try {
        targetAbs = resolveSafePath(this.cwd, requestedPath);
      } catch {
        unresolved.push(requestedPath);
        continue;
      }
      let match: (typeof selected)[number] | undefined;
      for (const checkpoint of checkpoints) {
        const backup = checkpoint.backups.find((candidate) => {
          try {
            return resolveSafePath(this.cwd, candidate.path) === targetAbs;
          } catch {
            return false;
          }
        });
        if (backup) {
          match = { requestedPath, checkpoint, backup };
          break;
        }
      }
      if (match) selected.push(match);
      else unresolved.push(requestedPath);
    }

    const result = this.rollbackManager.rollbackMany(
      selected.map(({ checkpoint, backup }) => ({
        ...checkpoint,
        backups: [backup],
      })),
    );
    if (!result.success) {
      return {
        success: false,
        restored: [],
        unresolved,
        error: result.error,
      };
    }
    return {
      success: true,
      restored: selected.map(({ requestedPath }) => requestedPath),
      unresolved,
    };
  }
}
