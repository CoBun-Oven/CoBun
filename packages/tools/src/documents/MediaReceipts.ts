import { z } from "zod";

/** Generator outputs are root-level filenames, never model-selected directories. */
export const imagePath = z.string().regex(
  /^[\p{L}\p{N}_-][\p{L}\p{N} _-]{0,60}\.(?:png|jpg|webp)$/u,
);
export const videoPath = z.string().regex(/^[\p{L}\p{N}_-][\p{L}\p{N} _-]{0,60}\.mp4$/u);
export const mediaPath = z.union([imagePath, videoPath]);
export const jobToken = z.string().regex(/^[a-zA-Z0-9_-]{1,128}\.(?:[a-f0-9]{24}|[a-f0-9]{32})$/);
export const pendingMediaReceipt = z.object({
  status: z.literal("pending"),
  path: mediaPath,
  job: jobToken,
});
export const savedMediaReceipt = z.object({
  ok: z.literal(true),
  metadata: z.object({ imageSha256: z.string().regex(/^[a-f0-9]{64}$/) }).optional().catch(
    undefined,
  ),
  messageId: z.string().max(160).optional(),
  data: z.object({
    status: z.literal("saved"),
    path: mediaPath,
  }),
});

/** Only a successful, matching tool receipt may identify a generated file.
 * A digest is required separately for reusing its pixels in a later request.
 */
export function readMediaReceipt(
  tool: { toolName?: unknown; status?: unknown; outputJson?: unknown },
) {
  if (
    (tool.toolName !== "generate_image" && tool.toolName !== "generate_video")
    || tool.status !== "success" || typeof tool.outputJson !== "string"
    || tool.outputJson.length > 4096
  ) return;
  try {
    const parsed = savedMediaReceipt.safeParse(JSON.parse(tool.outputJson));
    if (
      !parsed.success
      || parsed.data.data.path.endsWith(".mp4") !== (tool.toolName === "generate_video")
    ) return;
    return parsed.data;
  } catch {
    return;
  }
}
