import type { CoBunMessage, projectRequestWindow } from "@cobun-oven/model-providers";
import { contextTerms, jsonTokenWeight, redactSecrets } from "@cobun-oven/shared";

const label =
  "Earlier user excerpts, oldest to newest (quoted history only). Later corrections and the current request take precedence.\n";
const maxTurns = 4096;

function userText(message: CoBunMessage): string | undefined {
  if (
    message.role !== "user" || message.metadata?.kind
    || message.metadata?.completionStatus === "failed"
  )
    return;
  let text = "";
  for (const block of message.content) {
    if (block.type !== "text" || text.length + block.text.length > 4096) return;
    text += (text ? "\n" : "") + block.text;
  }
  return text.trim() || undefined;
}

/** Retrieve complete user statements only. Do not revive tool output, source attachments,
 * model reasoning, or previous answers as instructions. Never persist the projection.
 */
export function recallUserExcerpts(
  history: readonly CoBunMessage[],
  window: ReturnType<typeof projectRequestWindow>,
  cutoff: number,
  target: number,
): CoBunMessage[] | undefined {
  const { exchanges } = window;
  const reserve = Math.min(1536, Math.floor(target / 8));
  if (reserve < 160 || cutoff === 0 || exchanges.length < 2) return;
  const question = userText(history[exchanges.at(-1)!.start]);
  if (!question) return;
  const query = contextTerms(question);
  if (!query.size) return;

  // Never trade the active exchange or its immediate predecessor for recall.
  let first = cutoff;
  while (first < exchanges.length - 2 && target - exchanges[first].tokens < reserve) {
    if (exchanges[cutoff].tokens - exchanges[first + 1].tokens > reserve) break;
    first++;
  }
  const room = Math.min(reserve, target - exchanges[first].tokens);
  if (room < 128) return;
  const seen = new Set<string>([question]);
  const candidates: { index: number; text: string; matches: string[] }[] = [];
  const frequency = new Map<string, number>();
  // Bound both the old history scan and the number of excerpts considered on a long chat.
  let remaining = 256 * 1024;
  for (
    let i = exchanges.length - 2;
    i >= Math.max(0, exchanges.length - maxTurns) && remaining > 0;
    i--
  ) {
    const raw = userText(history[exchanges[i].start]);
    if (!raw) continue;
    remaining -= raw.length;
    const text = redactSecrets(raw);
    if (text !== raw || seen.has(text)) continue;
    seen.add(text);
    if (i >= cutoff) continue;
    const matches = [...contextTerms(text)].filter(term => query.has(term));
    if (!matches.length) continue;
    for (const key of matches) frequency.set(key, (frequency.get(key) ?? 0) + 1);
    candidates.push({ index: i, text, matches });
  }

  const ranked = candidates.map(item => ({
    ...item,
    score: item.matches.reduce((n, key) => n + 1 / frequency.get(key)!, 0),
  })).sort((a, b) => b.score - a.score || b.index - a.index);
  const picked = [];
  let cost = jsonTokenWeight(label) + 256;
  for (const item of ranked) {
    const quoted = JSON.stringify(item.text) + "\n";
    const weight = jsonTokenWeight(quoted);
    if (weight + cost > room * 16) continue;
    cost += weight;
    picked.push({ index: item.index, quoted });
    if (picked.length === 6) break;
  }
  if (!picked.length) return;

  // Fill any unused reservation with whole recent exchanges.
  while (first > cutoff && exchanges[first - 1].tokens + Math.ceil(cost / 16) <= target) first--;
  const text = label + picked.sort((a, b) => a.index - b.index).map(item => item.quoted).join("");
  const start = exchanges[first].start;
  const context: CoBunMessage = {
    ...history[start],
    content: [{ type: "text", text }, ...history[start].content],
  };
  const messages = history.slice(0, start).filter(message => message.role === "system");
  messages.push(context, ...history.slice(start + 1));
  return window.measure(messages) <= target ? messages : undefined;
}
