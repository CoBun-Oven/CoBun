import { createHash } from "node:crypto";
import type { ReleaseAsset } from "./ReleaseMetadata.js";

const githubHosts = new Set([
  "github.com",
  "release-assets.githubusercontent.com",
  "objects.githubusercontent.com",
]);

const cnbHosts = new Set(["cnb.cool", "asset.cnb.cool"]);

const npmHosts = new Set(["registry.npmjs.org"]);

/** Distinguish an unreachable origin from a missing, revoked or invalid release. */
export class ReleaseUnavailable extends Error {}

/** Only transport failures and temporary service limits permit a mirror lookup. */
export async function requestRelease(
  request: typeof fetch,
  url: string | URL,
  init: RequestInit,
  source = "GitHub",
): Promise<Response> {
  let response: Response;
  try {
    response = await request(url, init);
  } catch (cause) {
    throw new ReleaseUnavailable("Could not connect to the CoBun " + source + " release.", {
      cause,
    });
  }
  if ([403, 408, 429].includes(response.status) || response.status >= 500) {
    await response.body?.cancel();
    throw new ReleaseUnavailable(
      "Could not read the CoBun " + source + " release (HTTP " + response.status + ").",
    );
  }
  return response;
}

/** Check both the published size and SHA-256 before reusing or staging bytes. */
export function matchesReleaseAsset(bytes: Buffer, asset: ReleaseAsset): boolean {
  return bytes.length === asset.size
    && createHash("sha256").update(bytes).digest("hex") === asset.digest;
}

/** Limit the actual byte stream, even without Content-Length. */
export async function readBody(
  response: Response,
  limit: number,
  source = "GitHub",
  progress?: () => void,
): Promise<Buffer> {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`Could not read the CoBun ${source} release (HTTP ${response.status}).`);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read().catch((cause: unknown) => {
        throw new ReleaseUnavailable("Interrupted CoBun " + source + " download.", { cause });
      });
      if (done) return Buffer.concat(chunks, size);
      progress?.();
      size += value.length;
      if (size > limit) {
        await reader.cancel();
        throw new Error("The CoBun response exceeded the expected size.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
}

/** Bound redirects and response size before allowing a release into the installer cache. */
export async function downloadReleaseAsset(
  request: typeof fetch,
  asset: ReleaseAsset,
  timeoutMs: number,
  source: "GitHub" | "CNB" | "npm" = "GitHub",
  idleMs?: number,
): Promise<Buffer> {
  const maximumMiB = asset.name.endsWith("-Setup.exe") ? 256 : 64;
  if (asset.size > maximumMiB * 1024 * 1024)
    throw new Error("The CoBun release archive is too large.");
  const hosts = { GitHub: githubHosts, CNB: cnbHosts, npm: npmHosts }[source];
  let url = new URL(asset.url);
  const controller = new AbortController();
  const signal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(Math.max(timeoutMs, 120_000)),
  ]);
  const timer = idleMs ? setTimeout(() => controller.abort(), idleMs) : undefined;
  try {
    for (let redirect = 0; redirect < 4; redirect++) {
      if (url.protocol !== "https:" || !hosts.has(url.host) || url.username || url.password) {
        throw new Error("CoBun download redirected to an unexpected host.");
      }
      const response = await requestRelease(request, url, { redirect: "manual", signal }, source);
      timer?.refresh();
      const location = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel();
        url = new URL(location, url);
        continue;
      }
      const bytes = await readBody(response, asset.size, source, () => timer?.refresh());
      if (!matchesReleaseAsset(bytes, asset)) {
        throw new Error("The CoBun download did not match the expected SHA-256 digest.");
      }
      return bytes;
    }
    throw new Error("The CoBun download exceeded the redirect limit.");
  } finally {
    clearTimeout(timer);
  }
}
