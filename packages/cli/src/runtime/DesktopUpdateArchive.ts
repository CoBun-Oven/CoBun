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
    if (entry.startsWith("download-") || (entry.endsWith(".pkg") && entry !== "CoBun.pkg")) {
      await rm(join(directory, entry), { recursive: true, force: true });
    } else if (options.removeInstaller && ["CoBun.pkg", "CoBun.dmg"].includes(entry)) {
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
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (!(await lstat(directory)).isDirectory()) throw new Error("Invalid CoBun update cache.");
  await cleanupStaleDesktopUpdateCache(directory);
  const name = asset.name.endsWith(".dmg") ? "CoBun.dmg" : "CoBun.pkg";
  const destination = join(directory, name);
  const cached = lstatSync(destination, { throwIfNoEntry: false });
  if (
    cached?.isFile() && cached.size === asset.size
    && matchesReleaseAsset(await readFile(destination), asset)
  ) {
    return destination;
  }

  const bytes = await download();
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
