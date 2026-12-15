import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";
import { cnbAsset, downloadMacInstaller, signedReleaseFeed } from "./SignedReleaseFeed.js";
import { findReleaseAsset } from "./GitHubReleases.js";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const pkg = "installer";
const release = {
  tag_name: "cobun-v1.0.0",
  draft: false,
  prerelease: false,
  assets: [{
    name: "CoBun-1.0.0-macOS-arm64.dmg",
    size: pkg.length,
    digest: "sha256:" + createHash("sha256").update(pkg).digest("hex"),
  }],
};
const asset = findReleaseAsset(release, "arm64")!;
const cnb = "https://cnb.cool/CoBun-Oven/CoBun/-/releases/download/cobun-v1.0.0/" + asset.name;

function envelope(issued = Date.now(), stable = release) {
  const payload = JSON.stringify({
    format: "CoBun/mac/v1",
    issued,
    stable: stable.tag_name,
    releases: [stable],
  });
  return { payload, signature: sign(null, Buffer.from(payload), privateKey).toString("base64") };
}

test("accepts a signed CNB index without GitHub and cancels the stalled request", async () => {
  let cancelled = false;
  const feed = await signedReleaseFeed(
    "mac",
    async (url, options) => {
      assert.equal(options?.redirect, "error");
      assert.equal(options?.headers, undefined);
      if (String(url).startsWith("https://cnb.cool/")) return Response.json(envelope());
      return new Promise<Response>((_, reject) =>
        options?.signal?.addEventListener("abort", () => {
          cancelled = true;
          reject(new Error("cancelled"));
        })
      );
    },
    500,
    publicKey,
  );
  assert.equal(feed?.preferCNB, true);
  assert.equal(cancelled, true);
  assert.deepEqual(feed.stable, release);
});

test("rejects tampered, stale, future, draft, wrong-key and oversized catalogs", async () => {
  const signed = envelope();
  const invalid = [
    { ...signed, payload: signed.payload.replace("arm64", "x64") },
    envelope(Date.now() - 31 * 86400000),
    envelope(Date.now() + 600000),
    envelope(Date.now(), { ...release, draft: true }),
    envelope(Date.now(), { ...release, prerelease: true }),
    { ...signed, payload: "a".repeat(256 * 1024) },
  ];
  for (const bad of invalid)
    assert.equal(
      await signedReleaseFeed("mac", async () => Response.json(bad), 500, publicKey),
      undefined,
    );
  assert.equal(await signedReleaseFeed("mac", async () => Response.json(signed), 500), undefined);
  const feed = await signedReleaseFeed(
    "mac",
    async url => Response.json(String(url).includes("cnb.cool") ? invalid[0] : signed),
    500,
    publicKey,
  );
  assert.equal(feed?.preferCNB, false);
});

test("switches origins on bad bytes in either direction and follows only permitted redirects", async () => {
  assert.equal(cnbAsset(asset).url, cnb);
  for (const preferCNB of [true, false]) {
    const urls: string[] = [];
    const result = await downloadMacInstaller(
      async (url, opts) => {
        assert.equal(opts?.redirect, "manual");
        urls.push(String(url));
        if (urls.length === 1) return new Response("corrupted");
        if (urls.length === 2)
          return Response.redirect(
            preferCNB
              ? "https://release-assets.githubusercontent.com/pkg"
              : "https://asset.cnb.cool/pkg",
          );
        return new Response(pkg);
      },
      asset,
      preferCNB,
      1000,
    );
    assert.equal(result.toString(), pkg);
    assert.deepEqual(urls.slice(0, 2), preferCNB ? [cnb, asset.url] : [asset.url, cnb]);
  }
});

test("never contacts an untrusted redirect or stages data when neither source verifies", async () => {
  const urls: string[] = [];
  await assert.rejects(
    downloadMacInstaller(
      async url => {
        urls.push(String(url));
        return Response.redirect("https://outside.invalid/pkg");
      },
      asset,
      true,
      1000,
    ),
    /unexpected host/,
  );
  assert.deepEqual(urls, [cnb, asset.url]);
  await assert.rejects(
    downloadMacInstaller(async () => new Response("short"), asset, false, 1000),
    /SHA-256/,
  );
  await assert.rejects(
    downloadMacInstaller(async () => new Response(pkg + "extra"), asset, false, 1000),
    /expected size/,
  );
});

test("switches after a stalled download without fetching both packages at once", async () => {
  let aborted = false;
  const result = await downloadMacInstaller(
    async (url, opts) => {
      if (String(url) === cnb) {
        assert.ok(aborted);
        return new Response(pkg);
      }
      return new Promise<Response>((_, reject) =>
        opts?.signal?.addEventListener("abort", () => {
          aborted = true;
          reject(new Error("stalled"));
        })
      );
    },
    asset,
    false,
    20,
  );
  assert.equal(result.toString(), pkg);
});
