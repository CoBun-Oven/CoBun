import { normalizePath } from "./paths.js";

/** Compile a workspace's secret exclusions once for a file scan or policy check. */
export function compileProtectedPaths(patterns: readonly string[]): (path: string) => boolean {
  const rules = patterns.flatMap(pattern => {
    const value = pattern.replace(/\\/g, "/").toLowerCase();
    // Support extension lists without unbounded brace or numeric-range expansion.
    const list = /^(.*\.)\{([a-z0-9]+(?:,[a-z0-9]+)+)\}$/.exec(value);
    const variants = list ? list[2].split(",").map(ext => list[1] + ext) : [value];
    return variants.map(rule => {
      const escaped = rule
        .replace(/[.+^${}()|[\]\\]/g, "\\$&")
        .replace(/\*\*/g, "__DOUBLE_STAR__")
        .replace(/\*/g, "[^/]*")
        .replace(/__DOUBLE_STAR__\/?/g, "(?:|.*/)");

      const suffix = new RegExp(`${escaped}$`);
      const literal = rule.replace(/\*/g, "");
      return (path: string) => path.includes(literal) || suffix.test(path);
    });
  });
  return path => {
    const normalized = normalizePath(path).toLowerCase();
    return rules.some(matches => matches(normalized));
  };
}
