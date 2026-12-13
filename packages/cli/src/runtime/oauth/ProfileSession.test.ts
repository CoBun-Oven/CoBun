import assert from "node:assert/strict";
import { it } from "node:test";
import { RESOURCE } from "./ChatGPTSignIn.js";
import { oauthServices } from "./ProviderGrants.js";
import { profileSession } from "./ProfileSession.js";

it("binds catalog and inference sessions to each issuer's exact profile", () => {
  const profile = {
    type: "openai-compatible",
    oauth: "minimax-cn",
    baseUrl: oauthServices["minimax-cn"].baseUrl,
  } as const;
  assert.doesNotThrow(() => profileSession("oauth-minimax-cn", profile));
  assert.throws(() => profileSession("oauth-minimax", profile));
  assert.throws(() =>
    profileSession("oauth-minimax-cn", { ...profile, baseUrl: oauthServices.minimax.baseUrl })
  );
  const chat = { type: "openai", oauth: "chatgpt", baseUrl: RESOURCE } as const;
  assert.doesNotThrow(() => profileSession("chatgpt", chat));
  assert.throws(() => profileSession("chatgpt", { ...chat, baseUrl: RESOURCE + "/other" }));
});
