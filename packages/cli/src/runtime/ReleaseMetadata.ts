import { z } from "zod";

const repository = "CoBun-Oven/CoBun";
export const RELEASES_URL = "https://github.com/" + repository + "/releases";
const sha256 = /^sha256:([a-f0-9]{64})$/;
export const SemanticVersionSchema = z
  .string()
  .trim()
  .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/);

const assetSchema = z.object({
  name: z.string(),
  size: z.number().int().positive(),
  digest: z.string().nullable().optional(),
});

export const releaseSchema = z.object({
  tag_name: z.string(),
  draft: z.boolean(),
  prerelease: z.boolean(),
  assets: z.array(assetSchema),
});

export type Release = z.infer<typeof releaseSchema>;

export interface ReleaseAsset {
  url: string;
  name: string;
  size: number;
  digest: string;
}

// A separate tag namespace prevents legacy 5.x archives from being offered to 1.x clients.
const tagPrefix = "cobun-v";

export function releaseVersion(release: Release): string | undefined {
  if (release.draft || !release.tag_name.startsWith(tagPrefix)) return;
  const version = SemanticVersionSchema.safeParse(release.tag_name.slice(tagPrefix.length));
  if (version.success && release.tag_name === tagPrefix + version.data) return version.data;
}

export function releasePage(version: string): string {
  return `${RELEASES_URL}/tag/${tagPrefix}${
    encodeURIComponent(SemanticVersionSchema.parse(version))
  }`;
}

export function findReleaseAsset(release: Release, desktopArch?: string): ReleaseAsset | undefined {
  const version = releaseVersion(release);
  if (!version) return;
  if (desktopArch !== undefined && desktopArch !== "arm64") return;
  const names = desktopArch
    ? [`CoBun-${version}-macOS-arm64.dmg`]
    : [`cobun-oven-cobun-${version}.tgz`, `cobun-${version}.tgz`];
  return findAsset(release, names);
}

/** Only accept a stable installer matching the running Windows runtime. */
export function findWindowsReleaseAsset(release: Release, arch: string): ReleaseAsset | undefined {
  const version = releaseVersion(release);
  if (!version || release.prerelease || !/^\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(version)) return;
  if (arch !== "x64" && arch !== "arm64") return;
  return findAsset(release, ["CoBun-" + version + "-Windows-" + arch + "-Setup.exe"]);
}

function findAsset(release: Release, names: string[]): ReleaseAsset | undefined {
  for (const name of names) {
    const asset = release.assets.find(candidate => candidate.name === name);
    const digest = asset?.digest?.match(sha256)?.[1];
    if (asset && digest) {
      return {
        name,
        size: asset.size,
        digest,
        url: `${RELEASES_URL}/download/${encodeURIComponent(release.tag_name)}/${
          encodeURIComponent(name)
        }`,
      };
    }
  }
}
