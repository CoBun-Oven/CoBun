import { expect, it } from "../../../../../scripts/testing/support.mjs";
import { hasMediaRoute } from "./MediaPreferences.js";

it("honors the pinned provider and never falls through a missing pin to environment settings", () => {
  const image = { provider: "studio", model: "shared" };
  const mediaModelOptions = { image: [image] };
  expect(hasMediaRoute("image", { mediaReady: ["image"] })).toBe(true);
  expect(hasMediaRoute("video", { mediaReady: ["image"] })).toBe(false);
  expect(hasMediaRoute("image", { mediaModelOptions, status: { sessionModels: { image } } })).toBe(
    true,
  );
  expect(hasMediaRoute("image", {
    mediaModelOptions,
    mediaReady: ["image"],
    status: { sessionModels: { image: { ...image, provider: "removed" } } },
  })).toBe(false);
});
