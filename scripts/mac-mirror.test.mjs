import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { test } from "node:test";
import { selectReleases, signedFeed, uploadTargets } from "./mac-mirror.mjs";

function item(version, prerelease = false) {
  const name = "CoBun-" + version + "-macOS-arm64-preview.pkg";
  const asset = { name, size: 10, digest: "sha256:" + "f".repeat(64) };
  return {
    tag_name: "cobun-v" + version,
    draft: false,
    prerelease,
    assets: [asset, { ...asset, name: name + ".sha256" }, { name: "other.zip" }],
  };
}

test("preserves stable identity, ignores drafts, old tags, unrelated artifacts and duplicates", () => {
  const stable = item("1.0.0");
  const preview = item("1.1.0-preview.1", true);
  const catalog = selectReleases(stable, [
    preview,
    stable,
    preview,
    { ...preview, tag_name: "v5.0.0" },
    item("1.1.1", true),
    { ...item("1.2.0-preview.1", true), draft: true },
    item("1.2.0-preview.2"),
  ]);
  assert.equal(catalog.items.length, 2);
  assert.equal(catalog.stable, stable.tag_name);
  assert.deepEqual(catalog.items[0].release.assets, [stable.assets[0]]);
  assert.deepEqual(catalog.items[0].checksums, [stable.assets[1]]);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  assert.throws(() => signedFeed(catalog, privateKey), /Signing key/);
  const { payload, signature } = JSON.parse(
    signedFeed(
      catalog,
      privateKey,
      publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    ),
  );
  assert.ok(verify(null, Buffer.from(payload), publicKey, Buffer.from(signature, "base64")));
});
test("refuses unverified or oversized assets", () => {
  const stable = item("1.0.0");
  stable.assets[0].size = 70_000_000;
  assert.throws(() => selectReleases(stable, []));
  stable.assets[0].size = 20;
  stable.assets[0].digest = null;
  assert.throws(() => selectReleases(stable, []));
});
test("limits credentialed confirmation to the intended CNB release", () => {
  const data = {
    upload_url: "https://bucket.cos.ap-shanghai.myqcloud.com/object",
    verify_url:
      "https://api.cnb.cool/CoBun-Oven/CoBun/-/releases/42/asset-upload-confirmation/token/file",
  };
  assert.equal(uploadTargets(data, "42").path, "/42/asset-upload-confirmation/token/file?ttl=0");
  assert.throws(() => uploadTargets(data, "43"));
  assert.throws(() => uploadTargets({ ...data, upload_url: "https://notcnb.cool/file" }, "42"));
  assert.throws(() => uploadTargets({ ...data, verify_url: "https://example.org/token" }, "42"));
});

test("mirrors signed Mac disk images and checksums for both architectures", () => {
  const release = item("1.2.0");
  release.assets = ["arm64", "x64"].flatMap(arch => {
    const name = `CoBun-1.2.0-macOS-${arch}.dmg`;
    return [name, name + ".sha256"].map(name => ({ ...release.assets[0], name }));
  });
  const [entry] = selectReleases(release, []).items;
  assert.deepEqual(entry.release.assets, [release.assets[0], release.assets[2]]);
  assert.deepEqual(entry.checksums, [release.assets[1], release.assets[3]]);
});
