import { createHash } from "node:crypto";
import { lstatSync, readdirSync } from "node:fs";
import { resolve, dirname, join, relative } from "node:path";
import { readBoundedRegularFileBuffer, resolveSafePath } from "@cobun-oven/shared";
import { z } from "zod";
export const ExtensionDigestAlgorithmSchema = z.enum([
  "sha256-v1",
  "sha256-v2",
]);
export type ExtensionDigestAlgorithm = z.infer<
  typeof ExtensionDigestAlgorithmSchema
>;
export const MAX_EXTENSION_FILE_BYTES = 8 * 1024 * 1024;
export const MAX_EXTENSION_TREE_BYTES = 256 * 1024 * 1024;
export const MAX_EXTENSION_TREE_ENTRIES = 10_000;
export const MAX_EXTENSION_TREE_DEPTH = 64;
export const MAX_EXTENSION_REGISTRY_BYTES = 1024 * 1024;
/**
 * Hash a copied extension tree with explicit entry and content framing.
 * v1 remains available solely to verify registries written before CoBun 0.3.8.
 */
export function hashExtensionDirectory(
  root: string,
  algorithm: ExtensionDigestAlgorithm = "sha256-v2",
): string {
  return digestTree(root, algorithm);
}

/** Sign all other files plus the unsigned manifest supplied by verifyCoBunExtensionSignature.
 * The installed tree digest separately covers every byte of the signed manifest.
 */
export function hashExtensionSigningTree(root: string, manifestFile = "extension.yaml"): string {
  const manifest = resolveSafePath(root, manifestFile);
  if (!lstatSync(manifest).isFile()) throw Error("Extension manifest must be a regular file.");
  return digestTree(root, "sha256-v2", resolve(manifest));
}

export const ExtensionIntegritySchema = z.object({
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  digestAlgorithm: ExtensionDigestAlgorithmSchema,
});
export type ExtensionIntegrity = z.infer<typeof ExtensionIntegritySchema>;

/** Check the installed artifact again immediately before executing its code. */
export function assertExtensionIntegrity(root: string, expected: ExtensionIntegrity): void {
  if (
    lstatSync(dirname(root)).isSymbolicLink()
    || hashExtensionDirectory(root, expected.digestAlgorithm) !== expected.digest
  )
    throw Error("Installed extension integrity changed. Reload or reinstall the extension.");
}

function digestTree(root: string, algorithm: ExtensionDigestAlgorithm, manifest?: string): string {
  const stats = lstatSync(root);
  if (stats.isSymbolicLink() || !stats.isDirectory()) throw Error("Invalid extension directory.");
  const hash = createHash("sha256");
  if (manifest) hash.update("cobun-extension-signing-v1\0");
  let entries = 0;
  let totalBytes = 0;
  const visit = (directory: string, depth: number): void => {
    if (depth > MAX_EXTENSION_TREE_DEPTH) {
      throw new Error("Extension tree exceeds the maximum depth.");
    }
    for (const entry of readdirSync(directory).sort()) {
      entries += 1;
      if (entries > MAX_EXTENSION_TREE_ENTRIES) {
        throw new Error("Extension tree contains too many entries.");
      }
      const path = join(directory, entry);
      const stats = lstatSync(path);
      if (stats.isSymbolicLink()) {
        throw new Error("Symlinked extension entry.");
      }
      const name = relative(root, path).replace(/\\/g, "/");
      if (manifest && resolve(path) === manifest) {
        hash.update(`manifest\0${Buffer.byteLength(name)}\0${name}\0`);
        continue;
      }
      if (algorithm === "sha256-v1") {
        hash.update(name);
        if (stats.isDirectory()) visit(path, depth + 1);
        else if (stats.isFile()) {
          validateExtensionFileSize(stats.size, totalBytes);
          totalBytes += stats.size;
          const content = readBoundedRegularFileBuffer(
            path,
            MAX_EXTENSION_FILE_BYTES,
          );
          if (content === undefined) throw new Error("Extension file missing.");
          hash.update(content);
        } else throw new Error("Unsupported extension entry.");
        continue;
      }
      if (stats.isDirectory()) {
        hash.update(`directory\0${Buffer.byteLength(name)}\0${name}\0`);
        visit(path, depth + 1);
      } else if (stats.isFile()) {
        validateExtensionFileSize(stats.size, totalBytes);
        totalBytes += stats.size;
        const content = readBoundedRegularFileBuffer(
          path,
          MAX_EXTENSION_FILE_BYTES,
        );
        if (content === undefined) throw new Error("Extension file missing.");
        hash.update(
          `file\0${Buffer.byteLength(name)}\0${name}\0${content.byteLength}\0`,
        );
        hash.update(content);
      } else {
        throw new Error("Unsupported extension entry.");
      }
    }
  };
  visit(root, 0);
  return hash.digest("hex");
}

function validateExtensionFileSize(
  fileBytes: number,
  previousTotalBytes: number,
): void {
  if (fileBytes > MAX_EXTENSION_FILE_BYTES) {
    throw new Error("Extension file exceeds the 8 MiB limit.");
  }
  if (previousTotalBytes + fileBytes > MAX_EXTENSION_TREE_BYTES) {
    throw new Error("Extension tree exceeds the 256 MiB limit.");
  }
}
