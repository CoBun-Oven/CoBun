import { z } from "zod";
import { downloadReleaseAsset, readBody } from "./ReleaseTransport.js";

const repository = "CoBun-Oven/CoBun";
const api = "https://api.github.com/repos/" + repository + "/releases";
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
  const names = desktopArch
    ? [
      `CoBun-${version}-macOS-${desktopArch}.dmg`,
      `CoBun-${version}-macOS-${desktopArch}.pkg`,
      `CoBun-${version}-macOS-${desktopArch}-preview.pkg`,
    ]
    : [`cobun-oven-cobun-${version}.tgz`, `cobun-${version}.tgz`];
  return findAsset(release, names);
}

/** Only accept stable Windows x64 portable bundles from this release. */
export function findWindowsReleaseAsset(release: Release): ReleaseAsset | undefined {
  const version = releaseVersion(release);
  if (!version || release.prerelease || !/^\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(version)) return;
  const prefix = "CoBun-" + version + "-Windows-x64";
  return findAsset(release, [prefix + ".zip", prefix + "-preview.zip"]);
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

export class GitHubReleases {
  constructor(private readonly request: typeof fetch, private readonly timeoutMs: number) {}

  public async latest(): Promise<Release> {
    return releaseSchema.parse(await this.readJson("/latest"));
  }

  public async recent(): Promise<Release[]> {
    return z.array(releaseSchema).parse(await this.readJson("?per_page=30"));
  }

  public async forVersion(version: string): Promise<Release> {
    const tag = tagPrefix + SemanticVersionSchema.parse(version);
    const release = releaseSchema.parse(await this.readJson("/tags/" + encodeURIComponent(tag)));
    if (releaseVersion(release) !== version)
      throw new Error("GitHub returned a different CoBun release.");
    return release;
  }

  public async download(asset: ReleaseAsset): Promise<Buffer> {
    return downloadReleaseAsset(this.request, asset, this.timeoutMs);
  }

  private async readJson(suffix: string): Promise<unknown> {
    const response = await this.request(api + suffix, {
      headers: { Accept: "application/vnd.github+json" },
      redirect: "error",
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const bytes = await readBody(response, 4 * 1024 * 1024);
    return JSON.parse(bytes.toString("utf8")) as unknown;
  }
}

export { matchesReleaseAsset } from "./ReleaseTransport.js";

export function compareSemanticVersions(left: string, right: string): number {
  const parse = (version: string): { core: number[]; prerelease: string[] } => {
    const withoutBuild = version.split("+", 1)[0] ?? version;
    const prereleaseSeparator = withoutBuild.indexOf("-");
    const corePart = prereleaseSeparator === -1
      ? withoutBuild
      : withoutBuild.slice(0, prereleaseSeparator);
    const prereleasePart = prereleaseSeparator === -1
      ? undefined
      : withoutBuild.slice(prereleaseSeparator + 1);
    return {
      core: corePart.split(".").map(Number),
      prerelease: prereleasePart ? prereleasePart.split(".") : [],
    };
  };
  const leftVersion = parse(left);
  const rightVersion = parse(right);
  for (let index = 0; index < 3; index++) {
    const difference = (leftVersion.core[index] ?? 0) - (rightVersion.core[index] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  if (leftVersion.prerelease.length === 0) {
    return rightVersion.prerelease.length === 0 ? 0 : 1;
  }
  if (rightVersion.prerelease.length === 0) return -1;
  const length = Math.max(
    leftVersion.prerelease.length,
    rightVersion.prerelease.length,
  );
  for (let index = 0; index < length; index++) {
    const leftPart = leftVersion.prerelease[index];
    const rightPart = rightVersion.prerelease[index];
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;
    if (leftPart === rightPart) continue;
    const leftNumber = /^\d+$/.test(leftPart) ? Number(leftPart) : null;
    const rightNumber = /^\d+$/.test(rightPart) ? Number(rightPart) : null;
    if (leftNumber !== null && rightNumber !== null) {
      return Math.sign(leftNumber - rightNumber);
    }
    if (leftNumber !== null) return -1;
    if (rightNumber !== null) return 1;
    return leftPart < rightPart ? -1 : 1;
  }
  return 0;
}
