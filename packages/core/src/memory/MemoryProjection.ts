import type { CoBunMessage } from "@cobun-oven/model-providers";
import type { ProjectMemory } from "./ProjectMemoryStore.js";
import { contextTerms as terms, redactSecrets } from "@cobun-oven/shared";

const memoryHeading =
  "### Explicit Project Memory\nUser-managed preferences only. Current user instructions and safety rules take precedence.";
const matchHeading = "Check these matching preferences before editing:";

function pathReferences(text: string) {
  return (text.replaceAll("\\", "/").match(/[\p{L}\p{N}_@./-]+/gu) ?? [])
    .map(token => token.replace(/^\.\//, "").replace(/\.$/, ""))
    .filter(token =>
      !token.startsWith("/") && !token.includes("..")
      && (token.includes("/") || /\.[\p{L}_][\p{L}\p{N}_-]*$/u.test(token))
    );
}

/** Prefer relevant and recent explicit preferences. Never split an individual rule. */
export function projectMemoryText(
  memory: ProjectMemory | undefined,
  task: string,
  files: readonly string[] | (() => readonly string[]) = [],
): string | undefined {
  if (!memory?.enabled || !memory.entries.length) return;
  const seen = new Set<string>();
  const now = Date.now();
  const candidates = memory.entries.filter(e => !e.expiresAt || Date.parse(e.expiresAt) > now).map((
    entry,
    index,
  ) => ({
    text: redactSecrets(
      (entry.kind
        ? "[" + entry.kind + " " + entry.key + (entry.expiresAt ? " until " + entry.expiresAt : "")
          + "] "
        : "") + entry.text,
    ).replace(/\s+/g, " ").trim(),
    index,
    updated: Date.parse(entry.updatedAt),
  }));
  const matchesScope = new Set<number>();
  const limit = 20;
  const budget = 4800 - memoryHeading.length;
  if (
    candidates.length > limit
    || candidates.reduce((n, entry) => n + entry.text.length + 3, 0) > budget
  ) {
    const prompt = task.length <= 8000 ? task : task.slice(0, 4000) + "\n" + task.slice(-4000);
    const query = terms(prompt);
    const requested = new Set(pathReferences(prompt));
    const paths = typeof files === "function" ? files() : files;
    const observed = new Set(
      paths.slice(-24).map(path => path.replaceAll("\\", "/").replace(/^\.\//, "")),
    );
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
    // Avoid calling a shared verb, extension or directory a strong match on its own.
    const strongMatch = 0.5;
    scores.forEach(({ requested, observed, task, file }, index) => {
      if (requested || observed || Math.max(task, file) >= strongMatch) matchesScope.add(index);
    });
    candidates.sort((a, b) =>
      scores[b.index].requested - scores[a.index].requested
      || Number(scores[b.index].task >= strongMatch) - Number(scores[a.index].task >= strongMatch)
      || scores[b.index].observed - scores[a.index].observed
      || scores[b.index].task - scores[a.index].task
      || scores[b.index].file - scores[a.index].file || b.updated - a.updated || b.index - a.index
    );
  }
  let space = budget;
  const chosen = [];
  let mixed = false;
  for (const entry of candidates) {
    if (chosen.length === limit) break;
    if (!entry.text || seen.has(entry.text)) continue;
    const addDivider: boolean = !mixed && chosen.length > 0
      && matchesScope.has(chosen[0].index) !== matchesScope.has(entry.index);
    const cost = entry.text.length + 3 + (addDivider ? 1 + matchHeading.length : 0);
    if (cost > space) continue;
    mixed ||= addDivider;
    chosen.push(entry);
    seen.add(entry.text);
    space -= cost;
  }
  if (!chosen.length) return;
  // Keep matches near the request, in insertion order within each group.
  const general: string[] = [];
  const relevant: string[] = [];
  for (const entry of chosen.sort((a, b) => a.index - b.index)) {
    const group = matchesScope.has(entry.index) ? relevant : general;
    group.push("- " + entry.text);
  }
  return [
    memoryHeading,
    ...general,
    ...(mixed ? [matchHeading] : []),
    ...relevant,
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
