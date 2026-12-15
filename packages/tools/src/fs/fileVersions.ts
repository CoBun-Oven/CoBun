import { createHash } from "node:crypto";
import { parse, resolve } from "node:path";
import { resolveSafePath } from "@cobun-oven/shared";

function identity(path: string) {
  try {
    return resolve(resolveSafePath(parse(path).root, path, "physical"));
  } catch {
    return resolve(path);
  }
}

/** Keep digests, never file contents, across tool calls in one active run. */
export class FileVersions {
  private readonly versions = new Map<string, string | null>();

  // Closed line ranges still unseen at this digest. An empty list resets coverage after an edit.
  private readonly unread = new Map<string, [number, number][]>();
  private readonly conflicts = new Set<string>();

  clear() {
    this.versions.clear();
    this.unread.clear();
    this.conflicts.clear();
  }

  get hasConflicts() {
    return this.conflicts.size > 0;
  }

  /** Require a fresh read before replacing existing work in a dirty Git path. */
  assertObserved(path: string, requested: string) {
    const key = identity(path);
    if (!this.versions.has(key)) {
      this.conflicts.add(key);
      throw Error(
        `Uncommitted changes in ${requested}. Use read_file and preserve existing work before retrying.`,
      );
    }
  }

  /** Combine out-of-order pages only while every page belongs to the same file version. */
  observe(
    path: string,
    text: string | undefined,
    page?: { start: number; end: number; total: number; obscured: boolean },
  ): void | { next?: readonly [number, number] } {
    const key = identity(path);
    const version = text === undefined ? null : digest(text);
    const same = this.versions.get(key) === version;
    const prior = this.unread.get(key);
    if (page && (!same || prior)) {
      const ranges: [number, number][] = same && prior?.length ? prior : [[1, page.total]];
      const remaining: [number, number][] = [];
      for (const [first, last] of ranges) {
        if (page.obscured || page.end < first || page.start > last) remaining.push([first, last]);
        else {
          if (first < page.start) remaining.push([first, page.start - 1]);
          if (last > page.end) remaining.push([page.end + 1, last]);
        }
      }
      if (remaining.length) this.unread.set(key, remaining);
      else this.unread.delete(key);
    } else if (version === null) this.unread.delete(key);
    else if (!same && prior) this.unread.set(key, []);
    this.versions.set(key, version);
    this.conflicts.delete(key);
    if (page && !page.obscured) {
      const gap = this.unread.get(key)?.[0];
      return gap ? { next: [gap[0], gap[1]] } : {};
    }
  }

  assertComplete(path: string, requested: string) {
    const key = identity(path);
    if (this.unread.has(key)) {
      this.conflicts.add(key);
      const gap = this.unread.get(key)?.[0];
      const detail = gap ? ` Missing coverage at lines ${gap[0]}-${gap[1]}.` : "";
      throw Error(
        `Only part of ${requested} was read. Use edit_file with exact oldText or a targeted patch. Read the entire file before replacing or deleting it.${detail}`,
      );
    }
  }

  record(path: string, version: string | null) {
    const key = identity(path);
    if (this.unread.has(key) && this.versions.get(key) !== version) this.unread.set(key, []);
    this.versions.set(key, version);
    this.conflicts.delete(key);
  }

  /** A failed mutation must not silently accept the conflicting version on retry. */
  assertCurrent(path: string, text: string | undefined, requested: string, readable = true) {
    const key = identity(path);
    const expected = this.versions.get(key);
    if (expected === undefined) return;
    if (!readable || expected !== (text === undefined ? null : digest(text))) {
      this.conflicts.add(key);
      throw new Error(
        `File changed since the last read or write: ${requested}. Use read_file again and preserve the latest changes before retrying.`,
      );
    }
  }
}

function digest(text: string) {
  return createHash("sha256").update(text).digest("hex");
}
