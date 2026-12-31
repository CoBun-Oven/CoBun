import { constants } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import ignoreModule from "ignore";
import { z } from "zod";

const ignore = ignoreModule.default;

export const workbenchPathSchema = z.string().min(1).max(1024).refine(path =>
  path === path.trim() && !/[\\:\x00-\x1f\x7f]/.test(path)
  && path.split("/").every(part =>
    part && !part.startsWith(".")
    && !/^(?:node_modules|credentials?|secrets?|id_(?:rsa|ed25519|ecdsa)|private[-_]?key)(?:\.|$)|\.(?:key|pem|p12|pfx|keystore|jks|kdbx|mobileprovision)$/i
      .test(part)
  )
);

/** Validate the opened descriptor against the canonical location, including all parents. */
export async function openLocal(root: string, path: string, limit = Number.MAX_SAFE_INTEGER) {
  const full = join(root, path);
  const rel = relative(root, full);
  if (!rel || rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel))
    throw Error("Outside workspace");
  if (await realpath(full) !== full) throw Error("Unsafe path");
  const before = await lstat(full);
  if (!before.isFile() || before.size > limit || before.nlink !== 1) throw Error("Invalid file");
  const file = await open(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (
      !stat.isFile() || stat.ino !== before.ino || stat.dev !== before.dev || stat.nlink !== 1
      || stat.size > limit || await realpath(full) !== full
    ) throw Error("Changed path");
    return { file, stat };
  } catch (error) {
    await file.close();
    throw error;
  }
}
/** Read a bounded snapshot from an already checked file without following a replacement. */
export async function readOpenedFile(file: FileHandle, size: number) {
  const data = Buffer.alloc(size);
  let offset = 0;
  while (offset < data.length) {
    const { bytesRead } = await file.read(data, offset, data.length - offset, offset);
    if (!bytesRead) throw Error("Short read");
    offset += bytesRead;
  }
  return data;
}

/** Read exactly the bytes observed at open time, with a caller-supplied size limit. */
export async function readLocal(root: string, path: string, limit: number) {
  const { file, stat } = await openLocal(root, path, limit);
  try {
    return await readOpenedFile(file, stat.size);
  } finally {
    await file.close();
  }
}
/** Apply the same workspace exclusions to lists, live resources and conversation transfers. */
export async function allowedFiles(root: string, paths: string[]) {
  const rules = new Map<string, ReturnType<typeof ignore>>();
  const result: string[] = [];
  for (const path of paths) {
    if (!workbenchPathSchema.safeParse(path).success) continue;
    let base = "";
    let blocked = false;
    const parts = path.split("/");
    for (const part of parts) {
      let matcher = rules.get(base);
      if (!matcher) {
        matcher = ignore();
        try {
          const rule = base + ".gitignore";
          matcher.add((await readLocal(root, rule, 128 * 1024)).toString());
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") matcher.add("*");
        }
        rules.set(base, matcher);
      }
      if (matcher.ignores(path.slice(base.length))) {
        blocked = true;
        break;
      }
      base += part + "/";
    }
    if (!blocked) result.push(path);
  }
  return result;
}
