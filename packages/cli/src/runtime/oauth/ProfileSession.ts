import type { CoBunConfig } from "@cobun-oven/config";
import { ChatGPTOAuth } from "../providers/ChatGPTOAuth.js";
import { RESOURCE } from "./ChatGPTSignIn.js";
import { oauthServices } from "./ProviderGrants.js";
import { ProviderSession } from "./ProviderSession.js";

/** Both inference and discovery must bind the same issuer, provider ID and API origin. */
export function profileSession(id: string, profile: CoBunConfig["providers"][string]) {
  const { oauth, type, baseUrl } = profile;
  if (oauth === "chatgpt") {
    if (id !== "chatgpt" || type !== "openai" || baseUrl !== RESOURCE)
      throw Error("Invalid ChatGPT OAuth profile.");
    return new ChatGPTOAuth();
  }
  if (
    !oauth || !Object.hasOwn(oauthServices, oauth) || id !== "oauth-" + oauth
    || type !== "openai-compatible" || baseUrl !== oauthServices[oauth].baseUrl
  )
    throw Error("Invalid OAuth provider profile.");
  return new ProviderSession(oauth);
}
