import { createHash } from "node:crypto";

// Keep this rolling hash in sync with native/mac-updater/src/transfer/delta.rs.
// A content boundary resynchronizes after an insertion in the compressed image.
const gear = Uint32Array.from({ length: 256 }, (_, byte) => Math.imul((byte + 1) ** 2, 0x9e3779b1));

/** Encode bounded little-endian lengths and SHA-256 digests inside the signed release index. */
export function diskImageBlocks(bytes) {
  const records = [];
  for (let start = 0; start < bytes.length;) {
    const limit = Math.min(start + 512 * 1024, bytes.length);
    let end = Math.min(start + 64 * 1024, limit);
    let hash = 0;
    while (end < limit) {
      hash = (hash << 1) + gear[bytes[end++]];
      if ((hash & 0x1ffff) === 0) break;
    }
    const record = Buffer.alloc(36);
    record.writeUInt32LE(end - start);
    createHash("sha256").update(bytes.subarray(start, end)).digest().copy(record, 4);
    records.push(record);
    start = end;
  }
  return Buffer.concat(records).toString("base64");
}
