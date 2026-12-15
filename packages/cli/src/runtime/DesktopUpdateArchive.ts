import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { matchesReleaseAsset, type ReleaseAsset } from "./GitHubReleases.js";

/** Remove leftover partial download directories and optionally the cached installer. */
export async function cleanupStaleDesktopUpdateCache(
  directory: string,
  options: { removeInstaller?: boolean } = {},
): Promise<void> {
  const stats = lstatSync(directory, { throwIfNoEntry: false });
  if (!stats?.isDirectory()) return;
  for (const entry of await readdir(directory)) {
    if (entry.startsWith("download-") || /^CoBun(?:-[\w.-]+)?\.pkg$/.test(entry)) {
      await rm(join(directory, entry), { recursive: true, force: true });
    } else if (options.removeInstaller && entry === "CoBun.dmg") {
      await rm(join(directory, entry), { force: true });
    }
  }
}

/** Keep a single verified macOS installer and publish it with an atomic rename. */
export async function stageDesktopArchive(
  directory: string,
  asset: ReleaseAsset,
  download: () => Promise<Buffer>,
): Promise<string> {
  if (!asset.name.endsWith("-macOS-arm64.dmg"))
    throw Error("Expected an Apple silicon disk image.");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (!(await lstat(directory)).isDirectory()) throw new Error("Invalid CoBun update cache.");
  await cleanupStaleDesktopUpdateCache(directory);
  const name = "CoBun.dmg";
  const destination = join(directory, name);
  const cached = lstatSync(destination, { throwIfNoEntry: false });
  if (
    cached?.isFile() && cached.size === asset.size
    && matchesReleaseAsset(await readFile(destination), asset)
  ) {
    return destination;
  }

  const bytes = await download();
  if (!matchesReleaseAsset(bytes, asset)) throw Error("Invalid Mac disk image.");
  const temporary = await mkdtemp(join(directory, "download-"));
  try {
    const archive = join(temporary, name);
    await writeFile(archive, bytes, { mode: 0o600 });
    await rename(archive, destination);
    return destination;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
