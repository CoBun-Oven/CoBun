import { createHash } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { z } from "zod";
import {
  dataPath,
  readBoundedRegularFile,
  replacePrivateFileAtomically,
  resolveSafePath,
} from "@cobun-oven/shared";
import {
  LocalRuntimeStateSchema,
  readLocalRuntimeState,
  writeLocalRuntimeState,
  type LocalRuntimeState,
} from "./LocalRuntimeState.js";

const PermissionChoice = z.object({
  version: z.literal(1),
  mode: LocalRuntimeStateSchema.shape.permissionMode.unwrap(),
}).strict();

function preferencePath(cwd: string, home: string): string {
  const root = realpathSync(cwd);
  const { dev, ino } = statSync(root, { bigint: true });
  const key = createHash("sha256").update(JSON.stringify([root, String(dev), String(ino)])).digest(
    "hex",
  );
  return resolveSafePath(home, dataPath(".", "workspace-permissions", key + ".json"));
}

/** A copied project state file alone cannot authorize a permission preset on this host. */
export function readTaskPreferences(cwd: string, home = homedir()): LocalRuntimeState {
  const state = readLocalRuntimeState(cwd);

  try {
    const raw = readBoundedRegularFile(preferencePath(cwd, home), 1024);
    if (raw) {
      const { mode } = PermissionChoice.parse(JSON.parse(raw));
      if (mode === state.permissionMode || mode === "strict" || mode === "plan")
        return { ...state, permissionMode: mode };
    }
  } catch {
    // Corrupt, missing, or inaccessible user preferences cannot authorize a change.
  }
  delete state.permissionMode;
  return state;
}

/** Bind an explicit mode choice to the user's private directory and this workspace identity. */
export function writeTaskPreferences(
  cwd: string,
  patch: LocalRuntimeState,
  home = homedir(),
): void {
  if (patch.permissionMode) {
    const choice = PermissionChoice.parse({ version: 1, mode: patch.permissionMode });
    replacePrivateFileAtomically(preferencePath(cwd, home), JSON.stringify(choice) + "\n");
  }
  writeLocalRuntimeState(cwd, patch);
}
