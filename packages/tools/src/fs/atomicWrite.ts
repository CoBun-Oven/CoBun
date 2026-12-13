import { createHash, randomUUID } from "crypto";
import {
  closeSync,
  existsSync,
  fchmodSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "fs";
import { dirname, isAbsolute, join, resolve } from "path";
import { normalizePath, readBoundedRegularFileBuffer, resolveSafePath } from "@cobun-oven/shared";
import { MAX_TOOL_FILE_BYTES } from "./fileLimits.js";

/** Identify the exact UTF-8 text accepted and installed by a single-file write. */
export function fileWriteReceipt(before: string | null, after: string) {
  const digest = (value: string) => createHash("sha256").update(value).digest("hex");
  return { beforeHash: before === null ? null : digest(before), afterHash: digest(after) };
}

/** Atomically replace a tool-authorized file and reject concurrent changes. */
export function atomicWriteToolFile(
  cwd: string,
  requestedPath: string,
  content: string,
  expectedCurrentContent?: string | null,
  options: { allowOutsideWorkspace?: boolean; mode?: number; expectedMode?: number } = {},
): void {
  const resolveRequestedPath = (): string =>
    options.allowOutsideWorkspace
      ? normalizePath(
        isAbsolute(requestedPath)
          ? resolve(requestedPath)
          : resolve(cwd, requestedPath),
      )
      : resolveSafePath(cwd, requestedPath);
  let safePath = resolveRequestedPath();
  const parent = dirname(safePath);
  mkdirSync(parent, { recursive: true });
  safePath = resolveRequestedPath();
  const existingMode = typeof expectedCurrentContent === "string"
    ? lstatSync(safePath).mode & 0o777
    : undefined;
  const expectedMode = options.expectedMode ?? existingMode;
  const mode = options.mode ?? existingMode;
  assertExpectedContent(safePath, expectedCurrentContent, expectedMode);

  const temporaryPath = join(parent, `.cobun-write-${randomUUID()}.tmp`);
  let descriptor: number | undefined;
  try {
    descriptor = openSync(temporaryPath, "wx", 0o600);
    writeFileSync(descriptor, content, "utf8");
    if (mode !== undefined) fchmodSync(descriptor, mode);
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;

    const revalidatedPath = resolveRequestedPath();
    if (revalidatedPath !== safePath) {
      throw new Error("File path changed while preparing the atomic write.");
    }
    assertExpectedContent(revalidatedPath, expectedCurrentContent, expectedMode);
    if (expectedCurrentContent === null) {
      // Publish a complete new file only if the name is still free.
      linkSync(temporaryPath, revalidatedPath);
    } else {
      renameSync(temporaryPath, revalidatedPath);
    }
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
    if (existsSync(temporaryPath)) unlinkSync(temporaryPath);
  }
}

/** Recheck exact bytes and permissions immediately before a guarded mutation. */
export function assertExpectedContent(
  safePath: string,
  expected: string | null | undefined,
  expectedMode?: number,
): void {
  if (expected === undefined) return;
  const current = readBoundedRegularFileBuffer(safePath, MAX_TOOL_FILE_BYTES);
  if (expected === null) {
    if (current !== undefined) {
      throw new Error(
        "File was created by another process before CoBun wrote it.",
      );
    }
    return;
  }
  if (
    !current?.equals(Buffer.from(expected))
    || (expectedMode !== undefined && (lstatSync(safePath).mode & 0o777) !== expectedMode)
  ) {
    throw new Error(
      "File changed after CoBun read it; refusing to overwrite concurrent edits.",
    );
  }
}
