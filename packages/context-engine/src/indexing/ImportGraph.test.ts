import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { rankProjectFiles } from "./ImportGraph.js";
import { buildLandmarkRepoMap } from "./RepoMapBuilder.js";

describe("repository landmarks", () => {
  it("resolves local package and relative ESM imports to the same source landmark", () => {
    const files = {
      "a.ts": { imports: ["pkg"] },
      "b.ts": { imports: ["./pkg/src/index.js"] },
      "pkg/src/index.ts": {},
    };
    expect(rankProjectFiles(files, { pkg: "pkg" })[0]).toBe("pkg/src/index.ts");
  });
  it("bounds path-only output even when no individual landmark fits", () => {
    const paths = Array.from({ length: 100 }, (_, i) => "folder/".repeat(26) + i + ".ts");
    expect(buildLandmarkRepoMap(paths, {}, 50).length).toBeLessThanOrEqual(200);
  });
});
