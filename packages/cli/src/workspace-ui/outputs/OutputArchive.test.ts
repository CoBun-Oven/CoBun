import { test } from "node:test";
import assert from "node:assert/strict";
import { crc32 } from "node:zlib";
import { outputArchive } from "./OutputArchive.js";

test("the media archive keeps UTF-8 filenames unique and preserves the exact bytes", async () => {
  const paths = ["images/图.png", "../图.png", "dir/Clip.MP4", "clip.mp4"];
  const result = await outputArchive(
    paths,
    async path => ({ base64: Buffer.from(path).toString("base64") }),
    () => true,
  );
  const zip = Buffer.from(await result.arrayBuffer());
  const end = zip.length - 22;
  assert.equal(zip.readUInt32LE(end), 0x06054b50);
  assert.equal(zip.readUInt16LE(end + 10), paths.length);
  let central = zip.readUInt32LE(end + 16);
  const names = [];
  for (const path of paths) {
    assert.equal(zip.readUInt32LE(central), 0x02014b50);
    const length = zip.readUInt16LE(central + 28);
    const offset = zip.readUInt32LE(central + 42);
    names.push(zip.toString("utf8", central + 46, central + 46 + length));
    assert.equal(zip.readUInt32LE(offset), 0x04034b50);
    const data = zip.subarray(
      offset + 30 + length,
      offset + 30 + length + zip.readUInt32LE(central + 20),
    );
    assert.equal(data.toString(), path);
    assert.equal(zip.readUInt32LE(central + 16), crc32(data));
    central += 46 + length;
  }
  assert.equal(central, end);
  assert.deepEqual(names, ["图.png", "2-图.png", "Clip.MP4", "2-clip.mp4"]);
});

test("a stale workspace or large batch cannot produce a partial export", async () => {
  const paths = ["a", "b"];
  const read = async () => ({ base64: "YWJj" });
  await assert.rejects(outputArchive(paths, read, () => true, 5), /size/);
  let current = true;
  await assert.rejects(
    outputArchive(paths, async () => {
      current = false;
      return read();
    }, () => current),
    /changed/,
  );
});
