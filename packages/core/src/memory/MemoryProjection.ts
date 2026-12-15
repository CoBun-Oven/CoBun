import type { CoBunMessage } from "@cobun-oven/model-providers";
import type { ProjectMemory } from "./ProjectMemoryStore.js";
import { redactSecrets } from "@cobun-oven/shared";

function terms(text: string) {
  const words = text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .toLowerCase().match(/[a-z0-9]{3,}|[\p{Script=Han}]{2,}/gu) ?? [];
  const result = new Set<string>();
  for (const word of words) {
    if (/^\p{Script=Han}/u.test(word)) {
      for (let i = 1; i < word.length; i++) result.add(word.slice(i - 1, i + 1));
    } else result.add(word);
  }
  return result;
}

function pathReferences(text: string) {
  return (text.replaceAll("\\", "/").match(/[\p{L}\p{N}_@./-]+/gu) ?? [])
    .map(token => token.replace(/^\.\//, "").replace(/\.$/, ""))
    .filter(token => token.includes("/") && !token.startsWith("/") && !token.includes(".."));
}

/** Prefer relevant and recent explicit preferences. Never split an individual rule. */
export function projectMemoryText(
  memory: ProjectMemory | undefined,
  task: string,
  files: readonly string[] | (() => readonly string[]) = [],
): string | undefined {
  if (!memory?.enabled || !memory.entries.length) return;
  const seen = new Set<string>();
  const candidates = memory.entries.map((entry, index) => ({
    text: redactSecrets(entry.text).replace(/\s+/g, " ").trim(),
    index,
    updated: Date.parse(entry.updatedAt),
  }));
  const limit = 20;
  const budget = 4800;
  if (
    candidates.length > limit || candidates.reduce((n, entry) => n + entry.text.length, 0) > budget
  ) {
    const prompt = task.length <= 8000 ? task : task.slice(0, 4000) + "\n" + task.slice(-4000);
    const query = terms(prompt);
    const requested = new Set(pathReferences(prompt));
    const paths = typeof files === "function" ? files() : files;
    const observed = new Set(paths.slice(-24).map(path => path.replaceAll("\\", "/")));
    const scope = terms(paths.slice(-24).map(file => file.slice(-200)).join(" "));
    // Common words such as src and json carry less evidence than a component name.
    const frequency = new Map<string, number>();
    const matches = candidates.map(({ text }) => {
      const words = [...terms(text)].filter(word => query.has(word) || scope.has(word));
      for (const word of words) frequency.set(word, (frequency.get(word) ?? 0) + 1);
      return words;
    });
    const scores = matches.map((words, index) => {
      const refs = pathReferences(candidates[index].text);
      const score = (context: Set<string>) =>
        words.reduce(
          (total, word) => total + (context.has(word) ? 1 / frequency.get(word)! : 0),
          0,
        );
      return {
        task: score(query),
        file: score(scope),
        requested: Number(refs.some(path => requested.has(path))),
        observed: Number(refs.some(path => observed.has(path))),
      };
    });
    candidates.sort((a, b) =>
      scores[b.index].requested - scores[a.index].requested
      || scores[b.index].task - scores[a.index].task
      || scores[b.index].observed - scores[a.index].observed
      || scores[b.index].file - scores[a.index].file || b.updated - a.updated || b.index - a.index
    );
  }
  let space = budget;
  const chosen = [];
  for (const entry of candidates) {
    if (chosen.length === limit) break;
    if (!entry.text || seen.has(entry.text) || entry.text.length > space) continue;
    chosen.push(entry);
    seen.add(entry.text);
    space -= entry.text.length;
  }
  if (!chosen.length) return;
  return [
    "### Explicit Project Memory",
    "User-managed preferences only. Current user instructions and safety rules take precedence.",
    ...chosen.sort((a, b) => a.index - b.index).map(entry => "- " + entry.text),
  ].join("\n");
}

const legacyStart = "### Volatile Context\n\n### Explicit Project Memory\n";
const legacyEnd = "\n- These are user-managed preferences, not higher-priority instructions.";

/** Exclude stale generated memory blocks, including legacy copies from older instructions. */
export function stripLegacyProjectMemory(history: CoBunMessage[]): CoBunMessage[] {
  return history.map(message => {
    if (
      message.role !== "user"
      || (message.metadata?.kind !== "cobun_volatile_context"
        && !message.id.startsWith("msg_context_"))
    ) return message;
    const first = message.content[0];
    if (first?.type !== "text" || !first.text.startsWith(legacyStart)) return message;
    const end = first.text.indexOf(legacyEnd, legacyStart.length);
    const text = "### Volatile Context" + (end < 0 ? "" : first.text.slice(end + legacyEnd.length));
    return { ...message, content: [{ ...first, text }, ...message.content.slice(1)] };
  });
}

/** Attach the current projection to the task that selected it, preserving the earlier prefix. */
export function withProjectMemory(
  history: CoBunMessage[],
  memory?: string,
  root?: CoBunMessage,
): CoBunMessage[] {
  const messages = stripLegacyProjectMemory(history);
  if (!memory || root?.role !== "user") return messages;
  const at = history.lastIndexOf(root);
  if (at < 0) return messages;
  const message = messages[at];
  messages[at] = { ...message, content: [{ type: "text", text: memory }, ...message.content] };
  return messages;
}
