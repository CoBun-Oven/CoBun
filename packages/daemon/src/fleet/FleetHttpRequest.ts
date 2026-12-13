import type { IncomingMessage, ServerResponse } from "node:http";
import { MAX_FLEET_HTTP_BODY_BYTES } from "./FleetHttpProtocol.js";

export class FleetHttpInputError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Wait for a foreign authenticator even if its adapter does not implement cancellation. */
export async function waitForFleetAuthentication<T>(
  authentication: Promise<T> | T,
  signal: AbortSignal,
): Promise<T> {
  let abort: (() => void) | undefined;
  const canceled = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([authentication, canceled]);
  } finally {
    if (abort) signal.removeEventListener("abort", abort);
  }
}

export function fleetResponseClosed(response: ServerResponse): boolean {
  return response.writableEnded || response.destroyed || response.socket?.destroyed === true;
}

/** Read bounded UTF-8 JSON without destroying the connection before sending an input error. */
export async function readFleetJson(request: IncomingMessage): Promise<unknown> {
  const mediaType = request.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase();
  if (mediaType !== "application/json") {
    throw new FleetHttpInputError(
      415,
      "unsupported_media_type",
      "Fleet requests require application/json.",
    );
  }
  if (Number(request.headers["content-length"] ?? 0) > MAX_FLEET_HTTP_BODY_BYTES) {
    throw oversizedBody();
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > MAX_FLEET_HTTP_BODY_BYTES) throw oversizedBody();
    chunks.push(buffer);
  }
  if (bytes === 0) return {};
  try {
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, bytes)),
    );
  } catch {
    throw new FleetHttpInputError(400, "invalid_json", "Fleet requests require valid UTF-8 JSON.");
  }
}

function oversizedBody(): FleetHttpInputError {
  return new FleetHttpInputError(413, "request_body_too_large", "Fleet request body is too large.");
}
