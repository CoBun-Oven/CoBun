import { expect, it } from "../../../scripts/testing/support.mjs";
import { compileProtectedPaths } from "./protectedPaths.js";

it("matches protected file names, directories and configured extension lists", () => {
  const blocked = compileProtectedPaths([".env", ".cobun/**", "**/*.{p12,key,pem}", "**/*secret*"]);
  for (const name of [
    "a/.env.local",
    "sub/.cobun/history",
    "lib/fixture.PEM",
    "bundle.p12",
    "private.key",
    "a/MySecret.ts",
  ]) expect(blocked(name)).toBe(true);
  expect(blocked("src/public.ts")).toBe(false);
});
