import type { KeyObject } from "node:crypto";
import { z } from "zod";
import {
  downloadReleaseAsset,
  readBody,
  requestRelease,
  ReleaseUnavailable,
} from "./ReleaseTransport.js";
import { cnbAsset, signedReleaseFeed } from "./SignedReleaseFeed.js";
import {
  releaseSchema,
  releaseVersion,
  SemanticVersionSchema,
  type Release,
  type ReleaseAsset,
} from "./ReleaseMetadata.js";
export * from "./ReleaseMetadata.js";

const api = "https://api.github.com/repos/CoBun-Oven/CoBun/releases";
const tagPrefix = "cobun-v";

export class GitHubReleases {
  constructor(
    private readonly request: typeof fetch,
    private readonly timeoutMs: number,
    private readonly catalogKey?: KeyObject,
  ) {}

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
    try {
      return await downloadReleaseAsset(this.request, asset, this.timeoutMs, "GitHub", 12000);
    } catch (error) {
      // A digest mismatch or an invalid redirect is never a reason to change trust roots.
      if (!(error instanceof ReleaseUnavailable)) throw error;
      if (/^CoBun-\d+\.\d+\.\d+-Windows-(?:x64|arm64)-Setup\.exe$/.test(asset.name)) {
        return downloadReleaseAsset(this.request, cnbAsset(asset), this.timeoutMs, "CNB", 12000);
      }
      if (!/^cobun-oven-cobun-\d+\.\d+\.\d+\.tgz$/.test(asset.name)) throw error;
      const url = "https://registry.npmjs.org/@cobun-oven/cobun/-/"
        + asset.name.slice("cobun-oven-".length);
      return downloadReleaseAsset(this.request, { ...asset, url }, this.timeoutMs, "npm", 12000);
    }
  }

  private async readJson(suffix: string): Promise<unknown> {
    let bytes: Buffer;
    try {
      const response = await requestRelease(this.request, api + suffix, {
        headers: { Accept: "application/vnd.github+json" },
        redirect: "error",
        signal: AbortSignal.timeout(Math.min(this.timeoutMs, 6000)),
      });
      bytes = await readBody(response, 4 * 1024 * 1024);
    } catch (error) {
      if (!(error instanceof ReleaseUnavailable) || suffix.startsWith("?")) throw error;
      const feed = await signedReleaseFeed(
        "releases",
        this.request,
        this.timeoutMs,
        this.catalogKey,
      );
      const item = suffix === "/latest" ? feed?.stable : feed?.releases.find(
        entry => suffix === "/tags/" + encodeURIComponent(entry.tag_name),
      );
      if (!item || item.prerelease || !/^\d+\.\d+\.\d+$/.test(releaseVersion(item) ?? ""))
        throw error;
      return item;
    }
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
