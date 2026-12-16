import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "../../../../scripts/testing/support.mjs";
import { VerificationWorkspace } from "./VerificationWorkspace.js";

describe("verification workspace contents", () => {
  let cwd: string;
  let workspace: VerificationWorkspace;
  const git = (...args: string[]) => execFileSync("git", args, { cwd });
  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "cobun-inputs-"));
    workspace = new VerificationWorkspace();
  });
  afterEach(() => rmSync(cwd, { recursive: true, force: true }));

  it("allows only Git text checkout conversion while retaining the exact receipt", async () => {
    git("init", "-q");
    git("config", "core.autocrlf", "true");
    const file = join(cwd, "text.txt");
    const binary = join(cwd, "data.bin");
    const checkout = async () => {
      const state = await workspace.capture(cwd, [], undefined, [], undefined, true);
      if ("error" in state) throw Error(state.error);
      return state;
    };
    const text = "x".repeat(65535) + "\nend\n";
    writeFileSync(file, text);
    writeFileSync(binary, "a\0b\n");
    git("add", ".");
    const first = await checkout();
    writeFileSync(file, text.replaceAll("\n", "\r\n"));
    const second = await checkout();
    expect(second.digest).not.toEqual(first.digest);
    expect(second.checkoutDigest).toEqual(first.checkoutDigest);
    writeFileSync(binary, "a\0b\r\n");
    expect((await checkout()).checkoutDigest).not.toEqual(first.checkoutDigest);
  });

  it("follows working contents across commits, staging, deletions and clean checkouts", async () => {
    git("init", "-q");
    git("config", "user.name", "CoBun test");
    git("config", "user.email", "test@example.invalid");
    const source = join(cwd, "a");
    writeFileSync(source, "one");
    const first = await workspace.capture(cwd, []);
    expect(first).toHaveProperty("digest");
    git("add", "a");
    git("commit", "-qm", "one");
    expect(await workspace.capture(cwd, [])).toEqual(first);
    writeFileSync(source, "two");
    const second = await workspace.capture(cwd, []);
    expect(second).toHaveProperty("digest");
    expect(second).not.toEqual(first);
    git("add", "a");
    expect(await workspace.capture(cwd, [])).toEqual(second);
    git("commit", "-qm", "two");
    git("checkout", "-q", "HEAD^");
    expect(await workspace.capture(cwd, [])).toEqual(first);
    rmSync(source);
    expect(await workspace.capture(cwd, [])).not.toEqual(first);
  });

  it("includes explicitly edited ignored files while ignoring runtime and build products", async () => {
    git("init", "-q");
    writeFileSync(join(cwd, ".gitignore"), "*.tmp\n");
    const baseline = await workspace.capture(cwd, []);
    mkdirSync(join(cwd, ".cobun"));
    writeFileSync(join(cwd, ".cobun", "state.json"), "state");
    writeFileSync(join(cwd, "build.tmp"), "built");
    expect(await workspace.capture(cwd, [])).toEqual(baseline);
    expect(await workspace.capture(cwd, ["build.tmp"])).not.toEqual(baseline);
    const outputs = ["build.tmp"];
    const checked = await workspace.capture(cwd, [], undefined, outputs);
    expect(checked).toMatchObject(baseline);
    expect(checked).toHaveProperty("outputsDigest");
    writeFileSync(join(cwd, "build.tmp"), "later");
    expect(await workspace.capture(cwd, [], undefined, outputs)).not.toEqual(checked);
    rmSync(join(cwd, "build.tmp"));
    expect(await workspace.capture(cwd, [], undefined, outputs)).toHaveProperty("error");
  });

  it("confirms only tracked nonempty regular edits, including ignored direct outputs", async () => {
    git("init", "-q");
    writeFileSync(join(cwd, ".gitignore"), "*.tmp\n");
    writeFileSync(join(cwd, "result.tmp"), "42");
    writeFileSync(join(cwd, "empty"), "");
    writeFileSync(join(cwd, "unrelated"), "42");
    const paths = ["result.tmp", "empty", "missing", "result.tmp"];
    if (process.platform !== "win32") {
      symlinkSync(join(cwd, "unrelated"), join(cwd, "link"));
      paths.push("link");
    }
    expect(await workspace.capture(cwd, paths)).toMatchObject({ nonEmptyEdits: ["result.tmp"] });
  });

  it("tracks binary inputs inside an embedded Git workspace without including sibling projects", async () => {
    git("init", "-q");
    const project = join(cwd, "project");
    mkdirSync(project);
    const nested = join(project, "nested");
    mkdirSync(nested);
    execFileSync("git", ["init", "-q"], { cwd: nested });
    const contents = Buffer.alloc(256 * 1024, 42);
    const binary = join(nested, "large.bin");
    writeFileSync(binary, contents);
    const first = await workspace.capture(project, []);
    expect(first).toHaveProperty("digest");
    writeFileSync(join(cwd, "sibling.txt"), "independent");
    expect(await workspace.capture(project, [])).toEqual(first);
    contents[contents.length - 1] = 99;
    writeFileSync(binary, contents);
    expect(await workspace.capture(project, [])).not.toEqual(first);
  });

  it.skipIf(process.platform === "win32")(
    "does not read outside the workspace through a symlink",
    async () => {
      const root = join(cwd, "repo");
      mkdirSync(root);
      writeFileSync(join(cwd, "private"), "outside");
      symlinkSync(cwd, join(root, "linked"));
      const before = await workspace.capture(root, []);
      expect(before).toHaveProperty("digest");
      writeFileSync(join(cwd, "private"), "changed outside");
      expect(await workspace.capture(root, [])).toEqual(before);
      expect(await workspace.capture(root, ["linked/private"])).toHaveProperty("error");
      expect(await workspace.capture(root, [], undefined, ["linked/private"])).toHaveProperty(
        "error",
      );
    },
  );

  it("covers standalone workspaces and refuses out-of-scope and cancelled reads", async () => {
    const first = await workspace.capture(cwd, []);
    expect(first).toHaveProperty("digest");
    mkdirSync(join(cwd, "src"));
    writeFileSync(join(cwd, "src", "input"), "new");
    expect(await workspace.capture(cwd, [])).not.toEqual(first);
    expect(await workspace.capture(cwd, ["../escape"])).toHaveProperty("error");
    expect(await workspace.capture(cwd, [], AbortSignal.abort())).toHaveProperty("error");
  });
});
