import { z } from "zod";
/** Generator outputs are root-level filenames, never model-selected directories. */
export const imagePath = z.string().regex(
  /^[\p{L}\p{N}_-][\p{L}\p{N} _-]{0,60}\.(?:png|jpg|webp)$/u,
);
export const videoPath = z.string().regex(/^[\p{L}\p{N}_-][\p{L}\p{N} _-]{0,60}\.mp4$/u);
export const mediaPath = z.union([imagePath, videoPath]);
export const jobToken = z.string().regex(/^[a-zA-Z0-9_-]{1,128}\.(?:[a-f0-9]{24}|[a-f0-9]{32})$/);
