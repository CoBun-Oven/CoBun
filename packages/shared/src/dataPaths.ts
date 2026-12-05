import { join } from "node:path";

export const DATA_DIRECTORY_NAME = ".cobun";

export function dataPath(root: string, ...segments: string[]): string {
  return join(root, DATA_DIRECTORY_NAME, ...segments);
}
