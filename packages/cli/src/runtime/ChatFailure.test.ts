import assert from "node:assert/strict";
import { ProviderError, providerHttpError } from "@cobun-oven/model-providers";
import { it } from "../../../../scripts/testing/support.mjs";
import { chatFailureCode, describeChatFailure } from "./ChatFailure.js";

it("uses only provider categories for localized chat failures, never raw upstream details", () => {
  const untrusted = "private fixture upstream message";
  for (
    const [status, expected] of [
      [400, "request"],
      [401, "auth"],
      [402, "quota"],
      [403, "access"],
      [404, "endpoint"],
      [408, "timeout"],
      [429, "rate"],
      [503, "unavailable"],
    ] as const
  ) {
    const code = chatFailureCode(providerHttpError("fixture", status, untrusted));
    assert.equal(code, expected);
    const descriptions = (["en", "zh", "zh-TW"] as const).map(lang =>
      describeChatFailure(code, lang)
    );
    assert.ok(descriptions.every(value => value && !value.includes(untrusted)));
    assert.notEqual(descriptions[0], descriptions[1]);
  }
  assert.equal(
    chatFailureCode(new ProviderError("AUTH", untrusted, { delivery: "not_sent" })),
    "auth",
  );
  assert.equal(chatFailureCode(new ProviderError("MISSING_API_KEY", untrusted)), "missing_key");
  assert.equal(chatFailureCode(Object.assign(Error(untrusted), { code: "AUTH" })), "unknown");
  assert.equal(describeChatFailure(untrusted), describeChatFailure("unknown"));
});
