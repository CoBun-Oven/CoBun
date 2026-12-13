import type { CoBunLanguage } from "@cobun-oven/config";
import { ISSUER, RESOURCE } from "./ChatGPTSignIn.js";
import { openBrowser } from "../SystemBrowser.js";
import { authorizeBrowser } from "./BrowserAuthorization.js";

const DYNAMIC = "dynamic_agent_client";

/** Collect one state-bound authorization code. Only the local process knows the verifier. */
export async function authorizeChatGPT(
  host: string,
  client: string | undefined,
  signal: AbortSignal,
  open = openBrowser,
  language: CoBunLanguage = "en",
) {
  signal.throwIfAborted();
  return authorizeBrowser(
    "ChatGPT",
    client,
    signal,
    open,
    language,
    ({ redirect, state, nonce, challenge }) => {
      const query = new URLSearchParams({
        response_type: "code",
        client_id: client ?? DYNAMIC,
        ...(!client ? { agent_name_hint: "CoBun" } : {}),
        ext_agent_host_id: host,
        redirect_uri: redirect.href,
        state,
        nonce,
        scope: "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
        resource: RESOURCE,
        code_challenge_method: "S256",
        code_challenge: challenge,
      });
      return ISSUER + "/api/accounts/authorize?" + query;
    },
  );
}
