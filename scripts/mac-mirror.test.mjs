import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { test } from "node:test";
import {
  selectReleases,
  signedFeed,
  signedStableFeed,
  stableCatalog,
  transferTimeout,
  uploadAsset,
  uploadTargets,
} from "./mac-mirror.mjs";

function item(version, prerelease = false) {
  const name = "CoBun-" + version + "-macOS-arm64.dmg";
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

test("budgets transfer time by size with a fixed upper limit", () => {
  assert.ok(transferTimeout(1024) < transferTimeout(59_175_050));
  assert.ok(transferTimeout(59_175_050) > 600_000);
  assert.equal(transferTimeout(256 * 1024 * 1024), 900_000);
});

test("renews interrupted uploads once and never replays ambiguous confirmations", async () => {
  const asset = { name: "example.dmg", size: 5 };
  const bytes = Buffer.from("hello");
  const confirmations = [];
  let requests = 0;
  const request = (path, label, options) => {
    if (label === "Confirm attachment") {
      confirmations.push(path);
      throw new Error("Confirmation interrupted");
    }
    assert.equal(options.overwrite, false);
    requests++;
    return {
      upload_url: "https://bucket.myqcloud.com/object/" + requests,
      verify_url: "/CoBun-Oven/CoBun/-/releases/42/asset-upload-confirmation/" + requests,
    };
  };
  const interrupted = new Error("Interrupted", { cause: new TypeError("network") });
  await assert.rejects(
    uploadAsset("42", asset, bytes, request, (url, options) => {
      assert.equal(options.body, bytes);
      assert.equal(options.method, "PUT");
      assert.equal(options.headers, undefined);
      if (url.pathname === "/object/1") throw interrupted;
    }),
    /Confirmation interrupted/,
  );
  assert.equal(requests, 2);
  assert.deepEqual(confirmations, ["/42/asset-upload-confirmation/2?ttl=0"]);
  await assert.rejects(
    uploadAsset("42", asset, bytes, request, () => {
      throw interrupted;
    }),
    /Interrupted/,
  );
  assert.equal(requests, 4);
  await assert.rejects(
    uploadAsset("42", asset, bytes, request, () => {
      throw new Error("HTTP 403");
    }),
    /HTTP 403/,
  );
  assert.equal(requests, 5);
  assert.equal(confirmations.length, 1);
});

test("mirrors only the Apple silicon disk image and its checksum", () => {
  const release = item("1.2.0");
  release.assets = ["arm64", "x64"].flatMap(arch => {
    const name = `CoBun-1.2.0-macOS-${arch}.dmg`;
    return [name, name + ".sha256"].map(name => ({ ...release.assets[0], name }));
  });
  release.assets.push({ ...release.assets[0], name: "CoBun-1.2.0-macOS-arm64.pkg" });
  const [entry] = selectReleases(release, []).items;
  assert.deepEqual(entry.release.assets, [release.assets[0]]);
  assert.deepEqual(entry.checksums, [release.assets[1]]);
});

test("disk image boundaries match the native updater fixture", async () => {
  const { diskImageBlocks } = await import("./mac-block-map.mjs");
  const { readFileSync } = await import("node:fs");
  const bytes = Buffer.alloc(1024 * 1024);
  let seed = 1;
  for (let i = 0; i < bytes.length; i++) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    bytes[i] = seed >>> 24;
  }
  assert.equal(
    diskImageBlocks(bytes),
    readFileSync(new URL("./testing/mac-block-map.fixture", import.meta.url), "utf8").trim(),
  );
});

test("the first disk image preview can follow the last legacy stable release", () => {
  const stable = item("1.1.1");
  stable.assets = [{ name: "CoBun-1.1.1-macOS-arm64.pkg" }];
  const preview = item("1.2.0-preview.1", true);
  const { items } = selectReleases(stable, [preview]);
  assert.deepEqual(items[0].release.assets, []);
  assert.equal(items[1].release.assets[0].name, preview.assets[0].name);
  assert.throws(() => selectReleases({ ...stable, tag_name: "cobun-v1.2.0" }, []));
});

test("keeps verified Windows and Linux pairs separate from the signed Mac catalog", () => {
  const stable = item("1.2.0");
  const pairs = [
    "Windows-x64-Setup.exe",
    "Windows-arm64-Setup.exe",
    "Linux-amd64.deb",
    "Linux-arm64.deb",
  ]
    .flatMap(suffix => ["", ".sha256"].map(extension => ({
      ...stable.assets[0],
      name: "CoBun-1.2.0-" + suffix + extension,
      size: extension ? 100 : 80_000_000,
    })));
  stable.assets.push(
    ...pairs,
    { name: "CoBun-1.1.1-Linux-arm64.deb" },
    { name: "CoBun-1.2.0-Windows-x64.zip" },
  );
  const catalog = selectReleases(stable, []);
  assert.deepEqual(catalog.items[0].otherAssets, pairs);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const feed = JSON.parse(
    signedFeed(
      catalog,
      privateKey,
      publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    ),
  );
  assert.doesNotMatch(feed.payload, /Windows|Linux|otherAssets/);
  for (const assets of [
    [...stable.assets, pairs[0]],
    stable.assets.filter(asset => asset !== pairs[1]),
    stable.assets.map(asset => asset === pairs[0] ? { ...asset, digest: null } : asset),
    stable.assets.map(asset => asset === pairs[0] ? { ...asset, size: 300_000_000 } : asset),
  ]) assert.throws(() => selectReleases({ ...stable, assets }, []));
});

test("separates stable Setup and CLI rollback manifests from disk images and previews", () => {
  const build = version => {
    const release = item(version);
    const windows = "CoBun-" + version + "-Windows-arm64-Setup.exe";
    for (const name of ["cobun-oven-cobun-" + version + ".tgz", windows, windows + ".sha256"])
      release.assets.push({ ...release.assets[0], name });
    return release;
  };
  const latest = build("1.2.0");
  const catalog = stableCatalog(latest, [
    latest,
    build("1.1.1"),
    { ...build("1.3.0"), draft: true },
    build("1.3.0-preview.1"),
  ]);
  assert.deepEqual(catalog.items.map(item => item.release.assets.map(asset => asset.name)), [
    ["cobun-oven-cobun-1.2.0.tgz", "CoBun-1.2.0-Windows-arm64-Setup.exe"],
    ["cobun-oven-cobun-1.1.1.tgz"],
  ]);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const { payload, signature } = JSON.parse(
    signedStableFeed(
      catalog,
      privateKey,
      publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    ),
  );
  assert.equal(JSON.parse(payload).format, "CoBun/releases/v1");
  assert.ok(verify(null, Buffer.from(payload), publicKey, Buffer.from(signature, "base64")));
  assert.throws(() => stableCatalog(item("1.2.0"), []));
  assert.throws(() => stableCatalog({ ...latest, draft: true }, []));
  assert.throws(() =>
    stableCatalog({
      ...latest,
      assets: [...latest.assets, latest.assets.find(a => a.name.endsWith(".tgz"))],
    }, [])
  );
});
