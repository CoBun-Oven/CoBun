import { diskImageBlocks } from "./mac-block-map.mjs";
import { execFileSync } from "node:child_process";
import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";

const repository = "CoBun-Oven/CoBun";
const github = "https://github.com/" + repository;
const cnb = "https://cnb.cool/" + repository;
const api = "https://api.cnb.cool/" + repository + "/-/releases";
const publicKey = "MCowBQYDK2VwAyEAfvrLvOdZOAHIXq2vqboun/DIwEdigmDpaBDGRf7Q+kM=";
const releaseTag = /^cobun-v(\d{1,9}\.\d{1,9}\.\d{1,9})(-preview\.[1-9]\d{0,8})?$/;
const assetSchema = z.object({
  name: z.string(),
  size: z.int().positive().max(64 * 1024 * 1024),
  digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
});
const installerSchema = assetSchema.extend({ size: z.int().positive().max(256 * 1024 * 1024) });
const checksumSchema = assetSchema.extend({ size: z.int().positive().max(4096) });

// These pairs travel to the mirror but must never enter the Mac updater's signed catalog.
function desktopPairs(version, assets) {
  return [
    "Windows-x64-Setup.exe",
    "Windows-arm64-Setup.exe",
    "Linux-amd64.deb",
    "Linux-arm64.deb",
  ].flatMap(suffix => {
    const name = "CoBun-" + version + "-" + suffix;
    const binary = assets.filter(asset => asset.name === name);
    const checksum = assets.filter(asset => asset.name === name + ".sha256");
    if (!binary.length && !checksum.length) return [];
    if (binary.length !== 1 || checksum.length !== 1)
      throw Error("Incomplete or ambiguous pair: " + name);
    return [installerSchema.parse(binary[0]), checksumSchema.parse(checksum[0])];
  });
}
const releaseSchema = z.object({
  tag_name: z.string(),
  draft: z.boolean(),
  prerelease: z.boolean(),
  assets: z.array(z.object({ name: z.string() }).passthrough()),
});
const mirrorSchema = z.object({
  id: z.string().regex(/^[\w-]+$/),
  tag_name: z.string(),
  draft: z.boolean(),
  prerelease: z.boolean(),
  assets: z.array(z.object({ name: z.string() })).nullish(),
});

/** Select only published desktop packages. Keep GitHub's stable pointer explicit. */
export function selectReleases(latest, recent) {
  const stable = releaseSchema.parse(latest);
  const releases = new Map();
  for (const item of [stable, ...z.array(releaseSchema).parse(recent)]) {
    const tag = item.tag_name;
    const match = releaseTag.exec(tag);
    if (!match || item.draft || item.prerelease !== Boolean(match[2]) || releases.has(tag))
      continue;
    if (item !== stable && !item.prerelease) continue;
    const version = tag.slice("cobun-v".length);
    const name = `CoBun-${version}-macOS-arm64.dmg`;
    const assets = item.assets.filter(asset => asset.name === name).map(asset =>
      assetSchema.parse(asset)
    );
    if (assets.length > 1) throw Error("Duplicate Mac disk image");
    if (!assets.length) {
      // A first DMG preview can precede a stable disk image. Keep the signed
      // stable pointer without publishing or re-uploading any legacy assets.
      if (item === stable && tag === "cobun-v1.1.1") {
        releases.set(tag, { release: { ...item, assets: [] }, checksums: [] });
      }
      continue;
    }
    const checksums = item.assets.filter(asset => asset.name === name + ".sha256").map(asset =>
      assetSchema.parse(asset)
    );
    releases.set(tag, {
      release: { ...item, assets },
      checksums,
      otherAssets: desktopPairs(version, item.assets),
    });
  }
  if (stable.prerelease || !releases.has(stable.tag_name))
    throw new Error("Missing stable Mac release");
  return { stable: stable.tag_name, items: [...releases.values()] };
}

/** Stable CLI archives include rollback versions. Only current Setup installers may activate. */
export function stableCatalog(latest, recent) {
  const stable = releaseSchema.parse(latest);
  const items = [];
  for (const item of [stable, ...z.array(releaseSchema).parse(recent)]) {
    const match = releaseTag.exec(item.tag_name);
    if (!match || match[2] || item.draft || item.prerelease) continue;
    if (items.some(entry => entry.release.tag_name === item.tag_name)) continue;
    const version = match[1];
    const archives = item.assets.filter(asset =>
      asset.name === "cobun-oven-cobun-" + version + ".tgz"
    );
    if (!archives.length && item !== stable) continue;
    if (archives.length !== 1) throw Error("Missing or ambiguous stable CLI archive");
    const assets = [assetSchema.parse(archives[0])];
    if (item === stable) {
      assets.push(
        ...desktopPairs(version, item.assets).filter(asset => asset.name.endsWith("-Setup.exe")),
      );
    }
    items.push({ release: { ...item, assets } });
    if (items.length === 16) break;
  }
  if (items[0]?.release.tag_name !== stable.tag_name) throw Error("Missing stable CLI release");
  return { stable: stable.tag_name, items };
}

export function signedFeed(catalog, key, expected = publicKey) {
  return signCatalog("CoBun/mac/v1", catalog, key, expected);
}

/** Bind the domain to the signature so clients cannot confuse the two origins of trust. */
export function signedStableFeed(catalog, key, expected = publicKey) {
  return signCatalog("CoBun/releases/v1", catalog, key, expected);
}

function signCatalog(format, catalog, key, expected) {
  if (
    createPublicKey(key).export({ type: "spki", format: "der" }).toString("base64") !== expected
  ) {
    throw new Error("Signing key does not match the Mac updater");
  }
  const payload = JSON.stringify({
    format,
    issued: Date.now(),
    stable: catalog.stable,
    releases: catalog.items.map(item => item.release),
  });
  const envelope = JSON.stringify({
    payload,
    signature: sign(null, Buffer.from(payload), key).toString("base64"),
  }) + "\n";
  if (Buffer.byteLength(envelope) > 256 * 1024) throw Error("Mac update index too large");
  return envelope;
}

/** Allow slow cross-region transfers without extending API request timeouts. */
export function transferTimeout(size) {
  return Math.min(900_000, 180_000 + Math.ceil(size / (96 * 1024)) * 1000);
}

async function checked(url, options, label, missing = false) {
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(180_000),
    ...options,
  }).catch(error => {
    throw new Error(label + (error.name === "TimeoutError" ? " timed out" : " failed"), {
      cause: error,
    });
  });
  if (missing && response.status === 404) return null;
  if (!response.ok) throw new Error(label + " HTTP " + response.status);
  return response;
}

async function fromGitHub(path) {
  const response = await checked(
    "https://api.github.com/repos/" + repository + "/releases" + path,
    {
      headers: { Authorization: "Bearer " + process.env.GH_TOKEN },
    },
    "Read GitHub releases",
  );
  return response.json();
}

async function requestCNB(path, label, body, missing = false) {
  const response = await checked(
    api + path,
    {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: "Bearer " + process.env.CNB_TOKEN,
        Accept: "application/vnd.cnb.api+json",
        "Content-Type": "application/json",
      },
      body: body && JSON.stringify(body),
    },
    label,
    missing,
  );
  if (!response || response.status === 204) return null;
  if (label === "Confirm attachment") return null;
  return response.json();
}

/** A signed upload URL never receives the API bearer token. */
export function uploadTargets(data, id) {
  const { upload_url, verify_url } = z.object({ upload_url: z.url(), verify_url: z.string() })
    .parse(data);
  const upload = new URL(upload_url);
  const confirmation = new URL(verify_url, api);
  if (
    upload.protocol !== "https:" || upload.username || upload.password
    || ![".myqcloud.com", ".cnb.cool"].some(suffix => upload.hostname.endsWith(suffix))
    || !confirmation.href.startsWith(api + "/" + id + "/asset-upload-confirmation/")
  ) {
    throw new Error("Unexpected CNB upload destination");
  }
  confirmation.searchParams.set("ttl", "0");
  return { upload, path: confirmation.href.slice(api.length) };
}

/** Retry only staging. Never repeat a confirmation whose outcome is unknown. */
export async function uploadAsset(id, asset, bytes, request = requestCNB, put = checked) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    const data = await request("/" + id + "/asset-upload-url", "Request upload", {
      asset_name: asset.name,
      size: asset.size,
      overwrite: false,
      ttl: 0,
    });
    const { upload, path } = uploadTargets(data, id);
    try {
      await put(upload, {
        method: "PUT",
        body: bytes,
        signal: AbortSignal.timeout(transferTimeout(asset.size)),
      }, "Upload " + asset.name);
    } catch (error) {
      if (attempt === 2 || !["TimeoutError", "TypeError"].includes(error.cause?.name)) throw error;
      console.warn("Retrying interrupted transfer of", asset.name);
      continue;
    }
    return request(path, "Confirm attachment", {});
  }
}

async function verifiedDownload(url, asset) {
  const response = await checked(url, {
    redirect: "follow",
    signal: AbortSignal.timeout(transferTimeout(asset.size)),
  }, "Download " + asset.name);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (
    bytes.length !== asset.size
    || "sha256:" + createHash("sha256").update(bytes).digest("hex") !== asset.digest
  ) {
    throw new Error("Unexpected bytes for " + asset.name);
  }
  return bytes;
}

async function mirrorRelease({ release, checksums, otherAssets = [] }) {
  const tag = release.tag_name;
  const version = tag.slice("cobun-v".length);
  const current = await requestCNB("/tags/" + tag, "Look up CNB release", undefined, true);
  const target = mirrorSchema.parse(
    current ?? await requestCNB("", "Create CNB release", {
      tag_name: tag,
      target_commitish: git(["rev-parse", "refs/tags/" + tag + "^{commit}"]),
      name: "CoBun " + version + " · Desktop",
      body: "桌面安装包镜像，文件与 [GitHub 原版](" + github + "/releases/tag/" + tag
        + ") 一致。",
      draft: false,
      prerelease: release.prerelease,
      make_latest: String(!release.prerelease),
    }),
  );
  if (target.tag_name !== tag || target.draft || target.prerelease !== release.prerelease) {
    throw new Error("Conflicting CNB release: " + tag);
  }
  let blocks;
  for (const asset of [...release.assets, ...checksums, ...otherAssets]) {
    const path = "/releases/download/" + tag + "/" + asset.name;
    if (!target.assets?.some(item => item.name === asset.name)) {
      console.log("Copying", asset.name);
      await uploadAsset(target.id, asset, await verifiedDownload(github + path, asset));
    }
    for (let attempt = 0;; attempt++) {
      try {
        const bytes = await verifiedDownload(cnb + "/-" + path, asset);
        if (asset.name.endsWith(".dmg")) blocks = diskImageBlocks(bytes);
        break;
      } catch (error) {
        if (attempt >= 2) throw error;
        await delay(3000 * (attempt + 1));
      }
    }
    console.log("Verified", asset.name, asset.digest);
  }
  return blocks;
}

// Use Git's credential protocol. Never put a secret in a URL, argument or Git config.
function git(args, remote = "", input = "") {
  const isCNB = remote === cnb;
  const helper =
    '!f() { if [ "$1" = get ]; then printf "username=%s\\npassword=%s\\n" "$LOGIN" "$TOKEN"; fi; }; f';
  return execFileSync("git", [
    "-c",
    "credential.helper=",
    "-c",
    "credential.helper=" + helper,
    "-c",
    "http.followRedirects=false",
    ...args,
  ], {
    input,
    encoding: "utf8",
    timeout: 180_000,
    env: {
      PATH: process.env.PATH,
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      LOGIN: isCNB ? "cnb" : "x-access-token",
      TOKEN: remote ? (isCNB ? process.env.CNB_TOKEN : process.env.GH_TOKEN) : "",
      GIT_AUTHOR_NAME: "CoBun",
      GIT_COMMITTER_NAME: "CoBun",
      GIT_AUTHOR_EMAIL: "actions@users.noreply.github.com",
      GIT_COMMITTER_EMAIL: "actions@users.noreply.github.com",
    },
  }).trim();
}

// Data-only branches. No checkout, forced updates or edits to the source tree.
function publishFeed(remote, branch, feed, releases) {
  const url = remote + ".git";
  const ref = "refs/heads/" + branch;
  const parent = git(["ls-remote", url, ref], remote).split("\t")[0];
  if (parent) {
    if (!feed) return;
    git(["fetch", "--no-tags", url, ref], remote);
    const paths = git(["ls-tree", "--name-only", parent]).split("\n");
    if (paths.some(path => !["README.md", "mac.json", "releases.json"].includes(path)))
      throw new Error("Unexpected data branch contents");
  }
  const files = {
    "README.md": "# CoBun · Desktop\n\n[国内下载](" + cnb + "/-/releases) · [GitHub](" + github
      + "/releases)\n",
    ...(feed ? { "mac.json": feed, "releases.json": releases } : {}),
  };
  const entries = Object.entries(files).map(([name, bytes]) =>
    "100644 blob " + git(["hash-object", "-w", "--stdin"], "", bytes) + "\t" + name + "\n"
  ).join("");
  const tree = git(["mktree"], "", entries);
  const commit = git([
    "commit-tree",
    tree,
    ...(parent ? ["-p", parent] : []),
    "-m",
    "CoBun Mac update index",
  ]);
  git(["push", url, commit + ":" + ref], remote);
}

async function main() {
  const key = createPrivateKey(process.env.MAC_UPDATE_SIGNING_KEY);
  const [latest, recent] = await Promise.all([fromGitHub("/latest"), fromGitHub("?per_page=100")]);
  const catalog = selectReleases(latest, recent);
  const releases = signedStableFeed(stableCatalog(latest, recent), key);
  // Validate the signing identity before any remote writes. Leave space for the envelope.
  let remaining = 256 * 1024 - Buffer.byteLength(signedFeed(catalog, key));
  const images = catalog.items.filter(item => item.release.assets.length > 0);
  if (!images.length) {
    console.log("Waiting for the first Mac disk image. Existing update indexes are unchanged.");
    return;
  }
  publishFeed(cnb, "main");
  for (const item of images) {
    const ref = "refs/tags/" + item.release.tag_name;
    git(["push", cnb + ".git", ref + ":" + ref], cnb);
    const blocks = await mirrorRelease(item);
    if (blocks && blocks.length + 32 <= remaining) {
      item.release.assets[0].blocks = blocks;
      remaining -= blocks.length + 32;
    }
  }
  const feed = signedFeed(catalog, key);
  publishFeed(cnb, "main", feed, releases);
  publishFeed(github, "mac-updates", feed, releases);
}

if (import.meta.main) {
  main().catch(error => {
    // Avoid dumping response bodies, pre-signed URLs or process options.
    console.error(
      error instanceof SyntaxError ? "Invalid JSON response" : error instanceof z.ZodError
        ? error.issues.map(issue => issue.path)
        : error.message.replace(/https?:\/\/\S+/g, "[URL]").slice(0, 180),
    );
    process.exitCode = 1;
  });
}
