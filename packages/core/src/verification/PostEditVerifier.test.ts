import {
  mockModule,
  afterEach,
  describe,
  expect,
  it,
  mockTools as vi,
} from "../../../../scripts/testing/support.mjs";

await mockModule(import.meta.resolve("../agent/LocalPackageBinary.js"), () => ({
  executeLocalPackageBinary: vi.fn(),
}));

const { mkdtempSync, writeFileSync, rmSync } = await import("fs");
const { join } = await import("path");
const { tmpdir } = await import("os");
const { verifyEditedFile } = await import("./PostEditVerifier.js");
const { executeLocalPackageBinary } = await import("../agent/LocalPackageBinary.js");
const roots: string[] = [];
function setup() {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-post-edit-"));
  roots.push(cwd);
  writeFileSync(join(cwd, "biome.json"), "{}");
  return {
    cwd,
    file: join(cwd, "file.ts"),
    trusted: true,
    execute: vi.fn(async () => ({ stdout: "", stderr: "" })),
  };
}
describe("post-edit verification", () => {
  afterEach(() => {
    vi.resetAllMocks();
    for (const root of roots.splice(0))
      rmSync(root, { recursive: true, force: true });
  });
  it("never invokes project tooling without executable trust", async () => {
    expect(await verifyEditedFile({ ...setup(), trusted: false })).toEqual({
      ok: true,
    });
    expect(executeLocalPackageBinary).not.toHaveBeenCalled();
  });
  it("returns repair evidence without guessing dependencies or editing imports", async () => {
    vi.mocked(executeLocalPackageBinary).mockRejectedValue(
      new Error("Cannot find module 'missing-library'"),
    );
    const result = await verifyEditedFile(setup());
    expect(result.ok).toBe(false);
    expect(result.error).toContain("normal tools");
    expect(executeLocalPackageBinary).toHaveBeenCalledOnce();
  });
  it.each(["biome", "prettier-eslint"])(
    "never rewrites accepted contents with %s",
    async (toolchain) => {
      const options = setup();
      if (toolchain === "prettier-eslint") {
        rmSync(join(options.cwd, "biome.json"));
        writeFileSync(join(options.cwd, ".prettierrc"), "{}");
        writeFileSync(
          join(options.cwd, "eslint.config.mjs"),
          "export default [];",
        );
      }
      expect(await verifyEditedFile(options)).toEqual({ ok: true });
      expect(executeLocalPackageBinary).toHaveBeenCalledTimes(2);
      const argumentsUsed = vi
        .mocked(executeLocalPackageBinary)
        .mock.calls.flatMap((call) => call[3]);
      expect(argumentsUsed).not.toContain("--write");
      expect(argumentsUsed).not.toContain("--fix");
      if (toolchain === "prettier-eslint")
        expect(argumentsUsed).toContain("--check");
    },
  );
  it("stops between formatting and lint when cancellation arrives", async () => {
    const controller = new AbortController();
    vi.mocked(executeLocalPackageBinary).mockImplementation(async () => {
      controller.abort();
      return { stdout: "", stderr: "" };
    });
    await expect(
      verifyEditedFile({ ...setup(), signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(executeLocalPackageBinary).toHaveBeenCalledOnce();
  });
});
