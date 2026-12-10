/** Accept only the exact loopback handoff URL shape emitted by CoBun WebUI. */
export function sanitizeLocalWebUiUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value);
    const fragment = new URLSearchParams(url.hash.slice(1));
    const tokens = fragment.getAll("token");
    const token = tokens.length === 1 ? tokens[0] : undefined;
    if (
      url.protocol !== "http:"
      || !["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)
      || !/^\d{1,5}$/.test(url.port)
      || Number(url.port) < 1
      || Number(url.port) > 65_535
      || url.username
      || url.password
      || url.pathname !== "/"
      || url.search
      || Array.from(fragment.keys()).length !== 1
      || !token
      || !/^[A-Za-z0-9_-]{32,128}$/.test(token)
    ) {
      return undefined;
    }
    return url.href;
  } catch {
    return undefined;
  }
}

/** Compare Windows drive and UNC paths without folding the case of POSIX workspace names. */
export function projectPathKey(path: string): string {
  return /^(?:[A-Za-z]:|\\\\)/.test(path) ? path.replace(/\\/g, "/").toLowerCase() : path;
}
