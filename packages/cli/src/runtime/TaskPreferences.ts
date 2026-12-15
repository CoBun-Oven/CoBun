import { createHash, randomUUID } from "node:crypto";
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

const modeSchema = LocalRuntimeStateSchema.shape.permissionMode.unwrap();
const PermissionChoice = z.discriminatedUnion("version", [
  z.object({ version: z.literal(1), mode: modeSchema }).strict(),
  z.object({ version: z.literal(2), mode: modeSchema, revision: z.string().uuid() }).strict(),
]);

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
  const { permissionRevision, ...state } = readLocalRuntimeState(cwd);

  try {
    const raw = readBoundedRegularFile(preferencePath(cwd, home), 1024);
    if (raw) {
      const choice = PermissionChoice.parse(JSON.parse(raw));
      if (choice.version === 2 && choice.revision !== permissionRevision)
        return { ...state, permissionMode: choice.mode === "plan" ? "plan" : "strict" };
      const { mode } = choice;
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
  const mode = patch.permissionMode;
  if (!mode) return writeLocalRuntimeState(cwd, patch);
  const revision = randomUUID();
  const choice = PermissionChoice.parse({ version: 2, mode, revision });
  const path = preferencePath(cwd, home);
  // A crash between files leaves a mismatch, never an old or half-published grant.
  writeLocalRuntimeState(
    cwd,
    { ...patch, permissionRevision: revision },
    () => replacePrivateFileAtomically(path, JSON.stringify(choice) + "\n"),
  );
}
