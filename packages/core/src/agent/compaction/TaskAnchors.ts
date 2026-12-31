import type { CoBunMessage } from "@cobun-oven/model-providers";
import { redactSecrets } from "@cobun-oven/shared";

const prefix = "Historical user constraints (later corrections take precedence):";
const restriction =
  /不要|不得|禁止|只允许|只改|必须|保留|别动|改为|改成|保持|不要动|不能|不允许|\b(?:must|never|only|keep|preserve|instead|do not|don't|without)\b/i;

/** Carry a short, chronological record of user constraints through repeated summaries. */
export function taskAnchors(messages: readonly CoBunMessage[], previous?: string) {
  const kept = new Set<string>();
  const keep = (value: string) => {
    const fragment = value.replace(/\s+/g, " ").trim().slice(0, 180);
    if (!fragment) return;
    kept.delete(fragment);
    kept.add(fragment);
    if (kept.size > 4) kept.delete(kept.values().next().value!);
  };
  const lines = previous?.split("\n", 8);
  if (lines?.[1] === prefix) {
    for (const line of lines.slice(2, 6)) {
      if (!line.startsWith("• ")) break;
      keep(redactSecrets(line.slice(2)));
    }
  }
  for (const message of messages) {
    const steering = message.metadata?.kind === "mid_turn_interjection";
    if (message.role !== "user" || (!steering && message.metadata?.kind)) continue;
    for (const block of message.content) {
      if (block.type !== "text") continue;
      const text = redactSecrets(block.text);
      for (const sentence of text.split(/(?:[\r\n]+|(?<=[。！？；]|[.!?;]\s))/u)) {
        if (steering || restriction.test(sentence)) keep(sentence);
      }
    }
  }
  return kept.size ? [prefix, ...Array.from(kept, value => "• " + value)] : [];
}

/** Do not feed a previously extracted constraint list back into the free-form digest. */
export function stripTaskAnchors(text: string) {
  const lines = text.split("\n");
  if (lines[0] !== "[Conversation Summary]" || lines[1] !== prefix) return text;
  let i = 2;
  while (i < 6 && lines[i]?.startsWith("• ")) i++;
  return [lines[0], ...lines.slice(i)].join("\n");
}
