import { join } from "node:path";
import { describe, expect, it } from "../../../scripts/testing/support.mjs";
import { dataPath } from "./dataPaths.js";

describe("CoBun data paths", () => {
  it("uses the CoBun data directory", () => {
    const root = join("test", "workspace");
    expect(dataPath(root, "sessions")).toBe(join(root, ".cobun", "sessions"));
  });
});
