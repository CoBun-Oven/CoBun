import { createPublicKey, verify, type KeyObject } from "node:crypto";
import { z } from "zod";
import {
  releaseSchema,
  releaseVersion,
  RELEASES_URL,
  type ReleaseAsset,
} from "./ReleaseMetadata.js";
import { downloadReleaseAsset, readBody } from "./ReleaseTransport.js";

const signingKey = createPublicKey({
  key: Buffer.from("MCowBQYDK2VwAyEAfvrLvOdZOAHIXq2vqboun/DIwEdigmDpaBDGRf7Q+kM=", "base64"),
  type: "spki",
  format: "der",
});
const cnb = "https://cnb.cool/CoBun-Oven/CoBun/-";
type Channel = "mac" | "releases";
const formats = { mac: "CoBun/mac/v1", releases: "CoBun/releases/v1" } as const;
const envelope = z.strictObject({ payload: z.string(), signature: z.base64().length(88) });
const catalog = z.strictObject({
  format: z.enum(["CoBun/mac/v1", "CoBun/releases/v1"]),
  issued: z.int().positive(),
  stable: z.string(),
  releases: z.array(releaseSchema).min(1).max(101),
});

function decodeFeed(bytes: Buffer, key: KeyObject, channel: Channel) {
  const { payload, signature } = envelope.parse(JSON.parse(bytes.toString("utf8")));
  if (!verify(null, Buffer.from(payload), key, Buffer.from(signature, "base64"))) {
    throw new Error("Invalid CoBun update signature.");
  }
  const feed = catalog.parse(JSON.parse(payload));
  if (
    feed.format !== formats[channel]
    || new Set(feed.releases.map(item => item.tag_name)).size !== feed.releases.length
  )
    throw new Error("Unexpected CoBun update catalog.");
  const age = Date.now() - feed.issued;
  if (age < -300_000 || age > 30 * 86_400_000) throw new Error("Stale CoBun update index.");
  const stable = feed.releases.find(item => item.tag_name === feed.stable);
  if (!stable || stable.prerelease || !/^\d+\.\d+\.\d+$/.test(releaseVersion(stable) ?? "")) {
    throw new Error("Missing stable CoBun release.");
  }
  return { stable, releases: feed.releases };
}

/** The first authenticated index wins. Keep the original GitHub API as a last resort. */
export async function signedReleaseFeed(
  channel: Channel,
  request: typeof fetch,
  timeoutMs: number,
  key = signingKey,
) {
  const feeds = {
    github: "https://raw.githubusercontent.com/CoBun-Oven/CoBun/mac-updates/" + channel + ".json",
    cnb: cnb + "/git/raw/main/" + channel + ".json",
  };
  const controller = new AbortController();
  const signal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(Math.min(timeoutMs, 5000)),
  ]);
  try {
    return await Promise.any(
      Object.entries(feeds).map(async ([source, url]) => {
        const response = await request(url, { signal, redirect: "error", cache: "no-store" });
        const data = decodeFeed(await readBody(response, 256 * 1024, source), key, channel);
        return { ...data, preferCNB: source === "cnb" };
      }),
    );
  } catch {
    return undefined;
  } finally {
    controller.abort();
  }
}

/** Only the host and fixed repository path change. Never take URLs from a feed. */
export function cnbAsset(asset: ReleaseAsset): ReleaseAsset {
  if (!asset.url.startsWith(RELEASES_URL + "/download/"))
    throw new Error("Invalid CoBun release URL.");
  return { ...asset, url: asset.url.replace(RELEASES_URL, cnb + "/releases") };
}

/** Retry the other origin on a stall, invalid redirect, incomplete body or hash mismatch. */
export async function downloadMacInstaller(
  request: typeof fetch,
  asset: ReleaseAsset,
  preferCNB: boolean,
  timeoutMs: number,
): Promise<Buffer> {
  // A slow connection can take several minutes for a disk image even while making steady progress.
  const idleMs = Math.min(timeoutMs, 12_000);
  const transferMs = 10 * 60_000;
  const github = () => downloadReleaseAsset(request, asset, transferMs, "GitHub", idleMs);
  const mirror = () => downloadReleaseAsset(request, cnbAsset(asset), transferMs, "CNB", idleMs);
  try {
    return await (preferCNB ? mirror() : github());
  } catch {
    return preferCNB ? github() : mirror();
  }
}
