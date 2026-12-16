/** Bounded local playback, using signatures rather than a caller-provided MIME type. */
export function workbenchMediaType(data: Buffer, path: string): string {
  const has = (token: string, offset = 0) =>
    data.subarray(offset, offset + token.length).toString("latin1") === token;
  const ext = path.split(".").pop()?.toLowerCase();
  if (has("\x89PNG\r\n\x1a\n")) return "image/png";
  if (has("\xff\xd8\xff")) return "image/jpeg";
  if (has("GIF87a") || has("GIF89a")) return "image/gif";
  if (has("RIFF") && has("WEBP", 8)) return "image/webp";
  if (has("%PDF-")) return "application/pdf";
  if (ext === "bmp" && has("BM") && data.length >= 26 && data.readUInt32LE(2) === data.length)
    return "image/bmp";
  if (ext === "ico" && has("\0\0\x01\0") && data.length >= 22) return "image/x-icon";
  if ((ext === "tif" || ext === "tiff") && (has("II*\0") || has("MM\0*"))) return "image/tiff";
  if (has("ftyp", 4) && data.readUInt32BE(0) >= 12 && data.readUInt32BE(0) <= data.length) {
    const brand = data.subarray(8, 12).toString("latin1");
    if (ext === "avif" && /^(avif|avis|mif1)$/.test(brand)) return "image/avif";
    if ((ext === "heic" || ext === "heif") && /^(heic|heix|hevc|hevx|mif1|msf1)$/.test(brand))
      return "image/heif";
    if (ext === "mov" && brand === "qt  ") return "video/quicktime";
    if (/^(isom|iso[2-9]|mp4[12]|M4[AV] |avc1|dash)$/.test(brand)) {
      if (ext === "m4a") return "audio/mp4";
      if (ext === "mp4" || ext === "m4v") return "video/mp4";
    }
  }
  if (ext === "wav" && has("RIFF") && has("WAVE", 8)) return "audio/wav";
  if (ext === "flac" && has("fLaC")) return "audio/flac";
  if (
    ext === "mp3" && ((has("ID3") && data.length >= 10 && data[3] >= 2 && data[3] <= 4)
      || (data[0] === 255 && (data[1] & 0xe6) === 0xe2))
  ) return "audio/mpeg";
  if (ext === "aac" && data[0] === 255 && (data[1] & 0xf6) === 0xf0) return "audio/aac";
  if (has("OggS\0")) {
    if (ext === "ogg" || ext === "oga" || ext === "opus") return "audio/ogg";
    if (ext === "ogv") return "video/ogg";
  }
  if (has("\x1a\x45\xdf\xa3") && data.subarray(0, 128).includes("webm")) {
    if (ext === "webm") return "video/webm";
    if (ext === "weba") return "audio/webm";
  }
  return "";
}
