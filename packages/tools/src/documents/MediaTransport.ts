import { createPinnedDispatcher } from "../web/PinnedHttpDispatcher.js";
import { resolvePublicHttpTarget } from "../web/publicHttpUrl.js";

export type Transport = <T>(
  url: string,
  init: RequestInit,
  consume: (response: Response) => Promise<T>,
) => Promise<T>;

export const request: Transport = async (url, init, consume) => {
  const target = await resolvePublicHttpTarget(url, undefined, undefined, init.signal ?? undefined);
  const lease = createPinnedDispatcher(target.hostname, target.addresses);
  try {
    const options = { ...init, redirect: "error" as const, dispatcher: lease.dispatcher };
    const response = await fetch(target.url, options);
    try {
      if (!response.ok) throw Error("Provider rejected request");
      return await consume(response);
    } finally {
      await response.body?.cancel().catch(() => {});
    }
  } finally {
    await lease.close();
  }
};

