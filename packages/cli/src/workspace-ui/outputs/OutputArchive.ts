/** A single store-only ZIP for already compressed media. Only request authorized exports,
 * one at a time. Never start a partial download or retain directory names. */
export async function outputArchive(
  paths: readonly string[],
  read: (path: string) => Promise<{ streamUrl?: string; base64?: string }>,
  current: () => boolean,
  limit = 64 * 1024 * 1024,
) {
  if (paths.length < 2 || paths.length > 100) throw Error("count");
  const files: BlobPart[] = [], directory: BlobPart[] = [];
  const names = new Set<string>();
  const encoder = new TextEncoder();
  const crc = Uint32Array.from({ length: 256 }, (_, value) => {
    for (let i = 0; i < 8; i++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    return value;
  });
  let offset = 0, size = 0, remaining = limit;
  for (const path of paths) {
    if (!current()) throw Error("changed");
    const file = await read(path);
    if (!current()) throw Error("changed");
    let bytes: Uint8Array<ArrayBuffer>;
    if (file.streamUrl) {
      const url = new URL(file.streamUrl, location.href);
      if (url.origin !== location.origin) throw Error("origin");
      const response = await fetch(url, { redirect: "error", cache: "no-store" });
      const length = Number(response.headers.get("content-length"));
      if (
        response.status !== 200 || !Number.isSafeInteger(length) || length <= 0
        || length > remaining
      ) {
        await response.body?.cancel();
        throw Error(length > remaining ? "size" : "unavailable");
      }
      bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length !== length) throw Error("changed");
    } else if (file.base64) {
      if (file.base64.length > 4 * Math.ceil(remaining / 3)) throw Error("size");
      bytes = Uint8Array.from(atob(file.base64), c => c.charCodeAt(0));
    } else throw Error("unavailable");
    if (!current()) throw Error("changed");
    remaining -= bytes.length;
    if (remaining < 0) throw Error("size");
    const base = path.split(/[\\/]/).pop()!.replace(/[\p{Cc}\p{Cf}:*?"<>|]/gu, "_").replace(
      /^[. ]+|[. ]+$/g,
      "",
    ) || "media";
    let name = base;
    for (let i = 2; names.has(name.normalize().toLowerCase()); i++) name = i + "-" + base;
    names.add(name.normalize().toLowerCase());
    const encoded = encoder.encode(name);
    if (encoded.length > 65535) throw Error("name");
    let checksum = 0xffffffff;
    for (const byte of bytes) checksum = crc[(checksum ^ byte) & 255] ^ (checksum >>> 8);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true);
    local.setUint16(12, 33, true);
    local.setUint32(14, ~checksum, true);
    local.setUint32(18, bytes.length, true);
    local.setUint32(22, bytes.length, true);
    local.setUint16(26, encoded.length, true);
    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    new Uint8Array(entry.buffer, 6, 26).set(new Uint8Array(local.buffer, 4));
    entry.setUint32(42, offset, true);
    files.push(local, encoded, bytes);
    directory.push(entry, encoded);
    offset += 30 + encoded.length + bytes.length;
    size += 46 + encoded.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, paths.length, true);
  end.setUint16(10, paths.length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  return new Blob([...files, ...directory, end], { type: "application/zip" });
}
