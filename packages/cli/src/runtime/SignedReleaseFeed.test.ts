import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";
import { findReleaseAsset, findWindowsReleaseAsset, GitHubReleases } from "./GitHubReleases.js";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const body = "checked archive";
const file = (name: string) => ({
  name,
  size: body.length,
  digest: "sha256:" + createHash("sha256").update(body).digest("hex"),
});
function release(version: string) {
  return {
    tag_name: "cobun-v" + version,
    draft: false,
    prerelease: false,
    assets: [
      file("cobun-oven-cobun-" + version + ".tgz"),
      file("CoBun-" + version + "-Windows-arm64-Setup.exe"),
    ],
  };
}
const stable = release("1.2.0");
const previous = release("1.1.1");
function manifest(format = "CoBun/releases/v1", issued = Date.now()) {
  const payload = JSON.stringify({
    format,
    issued,
    stable: stable.tag_name,
    releases: [stable, previous],
  });
  return { payload, signature: sign(null, Buffer.from(payload), privateKey).toString("base64") };
}

test("a GitHub rate limit still permits exact CLI rollback and matching Windows Setup downloads", async () => {
  const urls: string[] = [];
  const service = new GitHubReleases(
    async url => {
      const address = new URL(String(url));
      urls.push(address.host + address.pathname);
      if (address.hostname === "cnb.cool" && address.pathname.endsWith("/releases.json"))
        return Response.json(manifest());
      if (address.hostname === "registry.npmjs.org" || address.hostname === "cnb.cool")
        return new Response(body);
      return new Response(null, { status: 403 });
    },
    500,
    publicKey,
  );
  const latest = await service.latest();
  assert.deepEqual(latest, stable);
  const backup = await service.forVersion("1.1.1");
  assert.deepEqual(backup, previous);
  for (const asset of [
    findReleaseAsset(latest),
    findReleaseAsset(backup),
    findWindowsReleaseAsset(latest, "arm64"),
  ]) {
    assert.ok(asset);
    assert.equal((await service.download(asset)).toString(), body);
  }
  assert.ok(urls.includes("registry.npmjs.org/@cobun-oven/cobun/-/cobun-1.1.1.tgz"));
  assert.ok(
    urls.includes(
      "cnb.cool/CoBun-Oven/CoBun/-/releases/download/cobun-v1.2.0/CoBun-1.2.0-Windows-arm64-Setup.exe",
    ),
  );
  await assert.rejects(service.forVersion("1.0.0"), /403/);
  await assert.rejects(service.recent(), /403/);
});

test("rejects cross-channel, forged and expired fallback metadata and altered registry bytes", async () => {
  for (const record of [
    manifest("CoBun/mac/v1"),
    { ...manifest(), payload: "{}" },
    manifest(undefined, 1),
  ]) {
    const service = new GitHubReleases(
      async url =>
        String(url).endsWith(".json") ? Response.json(record) : new Response(null, { status: 429 }),
      500,
      publicKey,
    );
    await assert.rejects(service.latest(), /429/);
  }
  const service = new GitHubReleases(
    async url =>
      String(url).startsWith("https://github.com/")
        ? new Response(null, { status: 503 })
        : new Response("changed archive"),
    500,
    publicKey,
  );
  await assert.rejects(service.download(findReleaseAsset(stable)!), /SHA-256/);
});

test("a removed tag or unsafe redirect never authorizes mirror fallback", async () => {
  const requests: string[] = [];
  const service = new GitHubReleases(
    async url => {
      requests.push(String(url));
      if (String(url).includes("/tags/")) return new Response(null, { status: 404 });
      return Response.redirect("https://example.org/");
    },
    500,
    publicKey,
  );
  await assert.rejects(service.forVersion("1.2.0"), /404/);
  await assert.rejects(service.download(findReleaseAsset(stable)!), /unexpected host/);
  assert.equal(requests.length, 2);
});

test("a stalled body can recover from the mirror without accepting a partial archive", async () => {
  const service = new GitHubReleases(
    async url => {
      if (new URL(String(url)).host === "cnb.cool") return new Response(body);
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(Buffer.from("discarded"));
        },
        pull(controller) {
          controller.error(new Error("disconnected"));
        },
      }));
    },
    500,
    publicKey,
  );
  const data = await service.download(findWindowsReleaseAsset(stable, "arm64")!);
  assert.equal(data.toString(), body);
});
