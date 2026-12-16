import { createPinnedDispatcher } from "../web/PinnedHttpDispatcher.js";
import { resolvePublicHttpTarget } from "../web/publicHttpUrl.js";

export type Transport = <T>(
  url: string,
  init: RequestInit,
  consume: (response: Response) => Promise<T>,
) => Promise<T>;

/** Preserve the HTTP status without retaining signed URLs, headers or upstream error bodies. */
export class MediaHttpError extends Error {
  constructor(readonly status: number) {
    super("Media service returned HTTP " + status);
  }
}

/** Only an explicitly configured local gateway may receive direct API calls over loopback. */
export const localMediaBase = /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/(?:api\/)?v1$/;
export function mediaTransport(base: string): Transport {
  if (!localMediaBase.test(base)) return request;
  return (url, init, consume) => {
    if (!url.startsWith(base + "/") || !init.headers) return request(url, init, consume);
    return send({ url, hostname: "127.0.0.1", addresses: ["127.0.0.1"] }, init, consume);
  };
}

export const request: Transport = async (url, init, consume) => {
  const target = await resolvePublicHttpTarget(url, undefined, undefined, init.signal ?? undefined);
  return send(target, init, consume);
};

async function send<T>(
  target: { url: string; hostname: string; addresses: readonly string[] },
  init: RequestInit,
  consume: (response: Response) => Promise<T>,
) {
  const lease = createPinnedDispatcher(target.hostname, target.addresses);
  try {
    const options = { ...init, redirect: "error" as const, dispatcher: lease.dispatcher };
    const response = await fetch(target.url, options);
    try {
      if (!response.ok) throw new MediaHttpError(response.status);
      return await consume(response);
    } finally {
      await response.body?.cancel().catch(() => {});
    }
  } finally {
    await lease.close();
  }
}
