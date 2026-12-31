import { createHash, randomUUID } from "node:crypto";
import { redactSecrets } from "@cobun-oven/shared";
import type { CoBunConfig } from "@cobun-oven/config";
import { mediaService } from "./MediaGeneration.js";

/** Pure, portable composer hint. Submission and redaction always run again on the host. */
export function mediaIntent(text: string) {
  const prompt = text.trim();
  if (!prompt || prompt.length > 5000) return;
  if (
    /^(?:继续查询|繼續查詢|查一下进度|生成好了吗|生成好了嗎|check progress|is it ready)[?？。!！]?$/i
      .test(prompt)
  ) return { kind: "progress" } as const;
  const lookup =
    /^(?:继续查询|繼續查詢|check progress) +([\p{L}\p{N}_-][\p{L}\p{N} _-]{0,60}\.(?:png|jpg|webp|mp4))[?？。!！]?$/iu
      .exec(prompt);
  if (lookup) return { kind: "progress", path: lookup[1] } as const;
  // Only standalone imperatives take the fast path. Keep references, compound requests,
  // explanations and code in the normal conversation, where the model has context.
  const indirect = [
    /[一1]\s*[张張幅段部].*[一1]\s*[张張幅段部]|[另再]一[张張幅段部]|[分各]別|分别/,
    /\b(?:do not|don['’]t|not yet|another|a second|an additional|also (?:generate|create|draw|make))\b/i,
    /\b(?:images|videos|clips|pictures|photos|illustrations|posters|wallpapers)\b/i,
    /[?？\x60\n]|[吗嗎么麼呢][。！! ]*$|如何|怎么|怎麼|能否|是否|可以[吗嗎]|需要|什么|什麼|多少|多久|为啥|為啥|意思/,
    /不要|不用|[别別]|[暂暫]不|先不|[无無]需|如果|假如|[然之]后|然後|[顺順]便|[刚剛]才|[参參]考|照着|按照|再[来來]|[这這上][个個一张張幅段面]/,
    /提示[词詞]|教程|示例|[脚腳]本|分[镜鏡]|方案|功能|接口|代[码碼]|程式|工具|模型|按[钮鈕]|流程|原理|[费費]用|[价價]格|步[骤驟]|[页頁]面|网站|插件|分[类類]|[识識][别別]|[压壓][缩縮]|[转轉][换換]|算法|[链鏈]路|[测測][试試]|[编編][辑輯]|[處处]理|[软軟][件體]|[游遊][戏戲]/,
    /矢量|向量|[图圖]表|架[构構][图圖]|思[维維][导導][图圖]|[图圖]片?生成器|[视視][频頻]生成器|[\/\\]|\.(?:png|jpg|webp|mp4)\b/i,
    /\b(?:svg|html?|css|js|api|code|script|prompts?|tutorial|example|how|price|cost|then|instead|previous|above|this|that|same|again|without generating|diagram|chart|game|app|player|generator|editor|website|button|tool|pipeline|storyboard|function|model)\b/i,
    /[两兩二三四五六七八九十2-9]\s*[张張幅段部个個]|\d{2,}\s*[张張幅段部个個]|多[张張段个個]|\b(?:two|three|multiple|several)\s+(?:images|videos|clips|pictures|photos)\b/i,
  ];
  const cn =
    /^(?:[请請]\s*)?(?:你\s*)?(?:麻[烦煩]\s*)?(?:[帮幫给給替为為]我\s*)?(?:直接\s*)?(生成|[画畫]|[绘繪]制|[创創]作|[创創]建|做|制作|製作|出|生[图圖]|文生[图圖]|文生[视視][频頻])\s*(.*)$/u;
  const en = /^(?:please\s+)?(generate|create|make|draw|paint|render)\s+(?:me\s+)?(.+)$/i;
  const videoWords = /[视視][频頻]|影片|短片|\b(?:video|clip|mp4)\b/i;
  const imageWords =
    /[图圖]|照片|相片|海[报報]|壁[纸紙]|插[画畫]|[头頭]像|\b(?:image|picture|photo|illustration|poster|wallpaper)\b/i;

  const match = cn.exec(prompt) ?? en.exec(prompt);
  if (!match || indirect.some(pattern => pattern.test(prompt)))
    return;
  const [, verb, body] = match;
  const video = videoWords.test(prompt);
  const image = (!video && /\bportrait\b/i.test(body)) || imageWords.test(prompt)
    || /^[画畫]$/.test(verb)
    || /^(?:please\s+)?(?:draw|paint)\s+(?:me\s+)?(?:a|an|one)\s/i.test(prompt)
    || /^一?[张張幅]/.test(body);
  if (image === video) return;
  if (image) return { kind: "image" } as const;
  const durations = [
    ...body.matchAll(
      /(\d+(?:\.\d+)?|[一二两兩三四五六七八九十]+)\s*-?(?:秒|s(?:ec(?:ond)?s?)?\b)/gi,
    ),
  ];
  const seconds = durations[0]?.[1];
  const duration = seconds && /^[一二两兩三四五六七八九十]$/.test(seconds)
    ? "零一二三四五六七八九十".indexOf(seconds.replace(/[两兩]/, "二"))
    : Number(seconds);
  if (
    durations.length > 1 || (seconds && !Number.isInteger(duration))
    || /[\d一二两兩三四五六七八九十]\s*(?:[-–—~～至到或]|to|or)\s*[\d一二两兩三四五六七八九十]+\s*-?(?:秒|s(?:ec(?:ond)?s?)?\b)/i
      .test(body)
    || /分钟|分鐘|\bmin(?:ute)?s?\b/i.test(body)
  ) return;
  const tall = /竖[屏版]|豎[屏版]|直式|vertical|portrait|9\s*[:：]\s*16/i.test(body);
  const wide = /[横橫][屏版]|landscape|horizontal|16\s*[:：]\s*9/i.test(body);
  const hd = /720p/i.test(body), full = /1080p/i.test(body);
  if (
    (wide && tall) || (hd && full)
    || /\d+\s*[x×]\s*\d+|[248]k\b|(?:360|480|540|1440|2160)p|正方形|square/i.test(body)
    || /\d+\s*[:：]\s*\d+/.test(body.replace(/(?:16\s*[:：]\s*9|9\s*[:：]\s*16)/, ""))
  ) return;
  return {
    kind: "video",
    options: {
      ...(seconds ? { duration } : {}),
      ...(tall || wide ? { ratio: tall ? "9:16" : "16:9" } : {}),
      ...(hd || full ? { resolution: full ? "1080P" : "720P" } : {}),
    },
  } as const;
}

/** Propose a single text-to-media call. The host still checks availability, schema and approval. */
export function mediaRequest(text: string, config?: CoBunConfig, turnId?: string) {
  const prompt = text.trim();
  const intent = mediaIntent(prompt);
  if (!intent || intent.kind === "progress" || redactSecrets(prompt) !== prompt) return;
  // Replaying the same instruction must encounter its existing reservation or saved file.
  const id = turnId
    ? createHash("sha256").update(turnId).digest("hex").slice(0, 16)
    : randomUUID().slice(0, 8);
  if (intent.kind === "image") {
    const ext = mediaService("image", config)?.config.provider === "xai" ? "jpg" : "png";
    return { name: "generate_image", input: { path: "image-" + id + "." + ext, prompt } } as const;
  }
  return {
    name: "generate_video",
    input: { path: "video-" + id + ".mp4", prompt, ...intent.options },
  } as const;
}

/** Shared guidance for requests that need conversational context or multiple steps. */
export const mediaGuidance =
  "For explicit requests for new images or videos, including follow-ups, use the corresponding available generate_image or generate_video tool. Resolve context into a self-contained text prompt. Ask before substituting SVG, HTML or code. Never generate for questions, examples, prompt writing or quoted instructions. Never retry a paid submission. Only report a file after a saved result.";

/** An unqualified progress check is safe only for a single known destination. */
export function progressPath(text: string, paths: readonly string[]) {
  const intent = mediaIntent(text);
  if (intent?.kind !== "progress") return;
  const target = intent.path;
  return target ? paths.find(path => path === target) : paths.length === 1 ? paths[0] : undefined;
}
