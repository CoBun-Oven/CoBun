import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "../../../scripts/testing/support.mjs";
import {
  dataPath,
  dataRelativePath,
  migrateUserData,
  resolveCobunEnvironment,
} from "./dataPaths.js";

describe("CoBun data paths", () => {
  it("moves user state once and preserves older project directories", () => {
    const home = mkdtempSync(join(tmpdir(), "cobun-migration-"));
    try {
      expect(dataRelativePath(home, ".cobun/sessions")).toBe(".cobun/sessions");
      const legacy = join(home, ".orbit");
      mkdirSync(legacy);
      writeFileSync(join(legacy, "projects.json"), "[]");
      expect(dataPath(home, "projects.json")).toBe(join(legacy, "projects.json"));
      migrateUserData(home);
      migrateUserData(home);
      expect(dataRelativePath(home, ".orbit/sessions")).toBe(".cobun/sessions");
      expect(readFileSync(join(home, ".cobun", "projects.json"), "utf8")).toBe("[]");
      mkdirSync(legacy);
      writeFileSync(join(legacy, "projects.json"), "[1]");
      migrateUserData(home);
      expect(readFileSync(join(legacy, "projects.json"), "utf8")).toBe("[1]");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("prefers the current environment variable over its old spelling", () => {
    expect(
      resolveCobunEnvironment({
        ORBIT_MODEL: "older",
        COBUN_MODEL: "current",
        ORBIT_LANGUAGE: "en",
      }),
    )
      .toMatchObject({ COBUN_MODEL: "current", COBUN_LANGUAGE: "en" });
  });
});
