import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { matchesReleaseAsset, type ReleaseAsset } from "./GitHubReleases.js";

/** Keep a single verified macOS installer and publish it with an atomic rename. */
export async function stageDesktopArchive(
  directory: string,
  asset: ReleaseAsset,
  download: () => Promise<Buffer>,
): Promise<string> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (!(await lstat(directory)).isDirectory()) throw new Error("Invalid CoBun update cache.");
  const destination = join(directory, "CoBun.pkg");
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
    const archive = join(temporary, "CoBun.pkg");
    await writeFile(archive, bytes, { mode: 0o600 });
    await rename(archive, destination);
    return destination;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
