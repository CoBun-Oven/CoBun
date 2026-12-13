import type { TaskPlan } from "@cobun-oven/session";

type Requirements = Pick<
  NonNullable<TaskPlan["binding"]>,
  "deliverables" | "constraints" | "acceptance"
>;

function normal(text: string): string {
  return text.trim().replace(/^["'“`]|["'”`]$/gu, "").trim().replace(/\s+/g, " ");
}

function names(text: string): string[] {
  return text.split(/[,，、]|\s+and\s+/iu).map(normal).filter(Boolean);
}

/**
 * Only explicit, scoped corrections may retire requirements automatically. Every target must
 * resolve uniquely. In particular a narrower file list never removes an acceptance criterion.
 */
export function supportsReduction(line: string, prior: Requirements, next: Requirements): boolean {
  const change = line.trim().replace(/[。.!！]$/u, "").trim();
  const files = prior.deliverables ?? [];
  const kept = next.deliverables ?? [];
  const removed = files.filter(file => !kept.includes(file));
  const rules = (["constraints", "acceptance"] as const).flatMap(key =>
    (prior[key] ?? []).filter(rule => !next[key]?.includes(rule))
  );
  // An explicit rename replaces exactly one obligation. Other deliverables and checks survive.
  const rename =
    /^(?:please\s+)?(?:replace\s+(.+?)\s+with|rename\s+(.+?)\s+to)\s+(.+)$/iu.exec(change)
      ?? /^(?:请)?(?:把|将)\s*(.+?)\s*(?:改成|改为|替换为|重命名为)\s*(.+)$/u.exec(change);
  if (rename) {
    const added = kept.filter(file => !files.includes(file));
    const from = rename[1] ?? rename[2];
    const to = rename.at(-1)!;
    return !rules.length && removed.length === 1 && added.length === 1
      && removed[0] === normal(from) && added[0] === normal(to);
  }
  const only =
    /^(?:(?:please\s+)?only\s+(?:deliver|keep|produce)\s+(?:the\s+)?|(?:请)?(?:仅|只)(?:需|要)?(?:交付|保留|生成)\s*)(.+)$/iu
      .exec(change);
  if (only) {
    if (rules.length || !removed.length || !kept.length) return false;
    const targets = names(only[1]);
    if (targets.length !== kept.length) return false;
    const candidates = [...new Set([...files, ...kept])];
    return kept.every(file => targets.some(target => {
      // A short name such as "draft" must identify a single file even before removal.
      const matches = candidates.filter(item =>
        item === target || item.replace(/\.[^./]+$/, "") === target
      );
      return matches.length === 1 && matches[0] === file;
    }));
  }
  const drop =
    /^(?:(?:please\s+)?(?:drop|skip|remove|omit|cancel)\s+(?:the\s+)?|(?:请)?(?:取消|移除|去掉|跳过|不再需要)\s*)(.+)$/iu
      .exec(change);
  if (!drop) return false;
  const expected = [...removed, ...rules].map(normal);
  const all = [...files, ...prior.constraints ?? [], ...prior.acceptance ?? []].map(normal);
  if (expected.some(item => all.filter(value => value === item).length !== 1)) return false;
  const targets = expected.length === 1 ? [normal(drop[1])] : names(drop[1]);
  return expected.length > 0 && expected.length === targets.length
    && new Set(expected).size === expected.length && expected.every(item => targets.includes(item));
}
