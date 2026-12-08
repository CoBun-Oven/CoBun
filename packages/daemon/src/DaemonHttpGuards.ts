import type { ServerResponse } from "http";

/** Validate that the incoming Host header belongs to the bound daemon loopback/host. */
export function isAllowedDaemonHost(
  headerHost: string | undefined,
  configuredHost: string,
): boolean {
  if (!headerHost || headerHost.length > 255) return false;
  const trimmed = headerHost.trim().toLowerCase();
  const host = trimmed.startsWith("[")
    ? trimmed.replace(/^\[([^\]]+)\](?::\d+)?$/, "[$1]")
    : trimmed.replace(/:\d+$/, "");
  const allowed = new Set([
    "127.0.0.1",
    "localhost",
    "::1",
    "[::1]",
    configuredHost.trim().toLowerCase(),
  ]);
  return allowed.has(host);
}

/** Write an SSE heartbeat without killing backpressured connections. */
export function writeSseHeartbeat(
  response: ServerResponse,
  onClosed: () => void,
): void {
  if (response.destroyed || response.writableEnded) {
    onClosed();
    return;
  }
  try {
    response.write(": heartbeat\n\n");
  } catch {
    onClosed();
    response.destroy();
  }
}
