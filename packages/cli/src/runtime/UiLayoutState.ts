import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import {
  withLocalStateWrite,
  retryLocalStateWrite,
  readBoundedRegularFile,
  replacePrivateFileAtomically,
} from "@cobun-oven/shared";

const UI_LAYOUT_MAX_BYTES = 24_576;
const HANDOFF_FRESHNESS_MS = 15_000;

export const UiWorkbenchTabSchema = z.enum([
  "changes",
  "verification",
  "run",
  "browser",
]);

export const UiLayoutPatchFieldsSchema = z.object({
  chatTextSize: z.number().int().min(12).max(22).optional(),
  sidebarWidth: z.number().int().min(196).max(320).optional(),
  previewWidth: z.number().min(20).max(80).optional(),
  sidebarCollapsed: z.boolean().optional(),
  projectExpansion: z.array(z.tuple([z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/), z.boolean()])).max(
    200,
  ).optional(),
  projectExpanded: z.boolean().optional(),
  workbenchTab: UiWorkbenchTabSchema.nullable().optional(),
}).strict();

export const UiLayoutStateSchema = UiLayoutPatchFieldsSchema.extend({
  handoffAt: z.string().datetime().optional(),
}).strict();

export type UiLayoutPatchFields = z.infer<typeof UiLayoutPatchFieldsSchema>;
export type UiLayoutState = z.infer<typeof UiLayoutStateSchema>;

function layoutFilePath(root = join(homedir(), ".cobun")): string {
  return join(root, "ui-layout.json");
}

/** Read bounded, validated global UI panel widths and ephemeral project-switch handoff state. */
export function readUiLayoutState(root?: string): UiLayoutState {
  try {
    const raw = readBoundedRegularFile(layoutFilePath(root), UI_LAYOUT_MAX_BYTES);
    if (raw === undefined) return {};
    const parsed = UiLayoutStateSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

/** Atomically merge global UI panel width/layout updates without disturbing unrelated keys. */
export function writeUiLayoutState(
  patch: Partial<UiLayoutState>,
  root?: string,
): UiLayoutState {
  return withLocalStateWrite(homedir(), () => {
    const current = readUiLayoutState(root);
    const next = UiLayoutStateSchema.parse({
      ...current,
      ...Object.fromEntries(
        Object.entries(patch).filter(([, value]) => value !== undefined),
      ),
    });
    replacePrivateFileAtomically(
      layoutFilePath(root),
      `${JSON.stringify(next, null, 2)}\n`,
    );
    return next;
  });
}

/** Return whether an ephemeral project-switch layout handoff is recent enough to apply on boot. */
export function isFreshUiLayoutHandoff(
  state: UiLayoutState,
  nowMs = Date.now(),
): boolean {
  if (!state.handoffAt) return false;
  const stamp = Date.parse(state.handoffAt);
  return Number.isFinite(stamp) && nowMs - stamp >= -1_000 && nowMs - stamp <= HANDOFF_FRESHNESS_MS;
}

/** Persist a layout update or project-switch handoff snapshot safely without throwing on I/O errors. */
export async function persistUiLayoutPatch(
  patch: UiLayoutPatchFields,
  markHandoff = false,
): Promise<void> {
  try {
    await retryLocalStateWrite(() => writeUiLayoutState({
      ...UiLayoutPatchFieldsSchema.strip().parse(patch),
      ...(markHandoff ? { handoffAt: new Date().toISOString() } : {}),
    }));
  } catch {
    // Layout persistence must never block workspace operations.
  }
}
