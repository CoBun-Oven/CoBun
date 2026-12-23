import { z } from "zod";
import { readMediaReceipt } from "./MediaReceipts.js";

/** Host-owned inputs. Never accept filesystem paths or image bytes from tool arguments. */
export interface ImageTurn {
  content: readonly { type: string; text?: string; mediaType?: string; data?: unknown }[];
  calls: () => readonly { status: string; toolName: string; outputJson?: string }[];
}
const image = z.object({
  mediaType: z.enum(["image/png", "image/jpeg", "image/webp"]),
  data: z.string().min(1).max(24 * 1024 * 1024),
});
export type ImageReference =
  | { kind: "attachment"; images: z.infer<typeof image>[] }
  | { kind: "saved"; path: string; digest: string }
  | { kind: "unavailable" };

/** Check both the header and trailer before saving or sending image bytes. */
export function matchesFormat(bytes: Buffer, format: string) {
  if (bytes.length < 24) return false;
  if (format === "png")
    return bytes.toString("hex", 0, 16) === "89504e470d0a1a0a0000000d49484452"
      && bytes.subarray(-12).toString("hex") === "0000000049454e44ae426082";
  if (format === "jpeg")
    return bytes.toString("hex", 0, 3) === "ffd8ff"
      && bytes.readUInt16BE(bytes.length - 2) === 0xffd9;
  return format === "webp" && bytes.toString("latin1", 0, 4) === "RIFF"
    && bytes.readUInt32LE(4) === bytes.length - 8
    && /^WEBPVP8[ XL]$/.test(bytes.toString("latin1", 8, 16));
}

type Receipt = NonNullable<ReturnType<typeof readMediaReceipt>>;
const unavailable = { kind: "unavailable" } as const;
const noReference =
  /(?:不(?:要|用|需)?|[别別]|[无無]需|忽略)\s*(?:再|使用|用|沿用|基[于於]|根据|根據|看|借[鉴鑒])?\s*(?:[参參]考|原[图圖]|附件|[这這那上前]一?[张張幅])|from scratch|(?:without|ignore|do not use|don't use)\s+(?:using\s+)?(?:the\s+|any\s+)?(?:original|previous|attached|reference|last)\b/i;
const prior =
  /[这這那上前](?:一)?[张張幅]|原[图圖]|[参參]考[图圖]|\b(?:previous|same|last|this|original) (?:image|picture|photo)\b/i;
const modification =
  /改成|[换換]成|改[为為]|[换換][个個]|[给給]它|保持.{0,10}不[变變]|沿用|重[绘繪]|^(?:再加|加上|去掉|移除)|^(?:please\s+)?(?:edit|modify|replace|change|remove|repaint|add .+ to it)\b/i;

function ordinalOf(value: string) {
  if (/^\d+$/.test(value)) return Number(value);
  const english = ["first", "second", "third", "fourth", "fifth"].indexOf(value.toLowerCase());
  if (english >= 0) return english + 1;
  const digits = "零一二三四五六七八九";
  const normalized = value.replace(/[两兩]/g, "二");
  if (!/^[一二三四五六七八九十]+$/.test(normalized)) return NaN;
  const [tens, ones] = normalized.split("十");
  if (ones === undefined) return normalized.length === 1 ? digits.indexOf(normalized) : NaN;
  if (tens.length > 1 || ones.length > 1 || value.indexOf("十") !== value.lastIndexOf("十"))
    return NaN;
  return (tens ? digits.indexOf(tens) : 1) * 10 + (ones ? digits.indexOf(ones) : 0);
}

/** Match a complete filename, never the suffix of a different filename or a path. */
function namedImage(beforeEnd: string, history: Receipt[]) {
  let match: Receipt | undefined;
  for (const item of history) {
    const name = item.data.path;
    if (!beforeEnd.endsWith(name)) continue;
    const prefix = beforeEnd.slice(0, -name.length);
    if (
      /[\p{L}\p{N}_./\\-]$/u.test(prefix)
      && !/(?:把|用|[将將]|在|[参參]考|修改|[编編][辑輯]|基[于於]|根据|根據)$/.test(prefix)
    ) continue;
    if (!match || name.length >= match.data.path.length) match = item;
  }
  return match;
}

/** Only explicit references or edits may reuse a previous output from this conversation. */
export function imageReference(turn?: ImageTurn): ImageReference | undefined {
  if (!turn) return;
  const text = turn.content.filter(p => p.type === "text").map(p => p.text).join("\n").trim();
  if (noReference.test(text)) return;
  const attachments = turn.content.filter(p => p.type === "image");
  if (attachments.length) {
    const parsed = z.array(image).min(1).max(4).safeParse(attachments);
    return parsed.success ? { kind: "attachment", images: parsed.data } : unavailable;
  }
  if (!text) return;
  // An output name must not turn a fresh generation into an upload.
  const source = text.replace(
    /(?:保存[为為成]|另存[为為]|命名[为為]|(?:save|export)(?: it)? as|name it)\s*[^，,。\n]*?\.(?:jpe?g|png|webp)\b/gi,
    "",
  );
  const ordinals = [
    ...source.matchAll(
      /第\s*([零一二两兩三四五六七八九十\d]+)\s*[张張幅]|\b(first|second|third|fourth|fifth|\d+(?=st|nd|rd|th))(?:st|nd|rd|th)?\s+(?:picture|image|photo)\b/gi,
    ),
  ];
  const names = [...source.matchAll(/\.(?:jpe?g|png|webp)\b/gi)];
  if (!ordinals.length && !names.length && !prior.test(source) && !modification.test(source))
    return;
  if (names.length > 1 || ordinals.length > 1) return unavailable;
  const history: Receipt[] = [];
  for (const call of turn.calls()) {
    if (call.toolName !== "generate_image") continue;
    const entry = readMediaReceipt(call);
    if (entry) history.push(entry);
  }
  const ordinal = ordinals[0];
  const index = ordinal ? ordinalOf(ordinal[1] || ordinal[2]) - 1 : history.length - 1;
  const name = names[0];
  let chosen = history[index];
  if (name) {
    const end = name.index! + name[0].length;
    if (/^[\w./\\-]/.test(source.slice(end))) return unavailable;
    const exact = namedImage(source.slice(0, end), history);
    if (!exact || (ordinal && exact !== chosen)) return unavailable;
    chosen = exact;
  }
  if (!chosen?.metadata) return unavailable;
  return { kind: "saved", path: chosen.data.path, digest: chosen.metadata.imageSha256 };
}
