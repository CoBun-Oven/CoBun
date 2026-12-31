import {
  existsSync,
  realpathSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "../../../../scripts/testing/support.mjs";
import type { Navigate } from "./desktop/WorkspaceChannel.js";
import { transferOutputs } from "./ConversationOutputTransfer.js";
import { importConversation } from "./ProjectConversation.js";
import { handleWebUiProjectAction } from "./ProjectLauncher.js";
import { chatMediaRoot } from "./GeneratedMedia.js";
import { sanitizeProjectActionResult } from "./webui/WebUiSecurity.js";
import { RunCoordinator } from "./RunCoordinator.js";
import { ProjectRegistry, SessionStore } from "@cobun-oven/session";
import { copySessionMoveArtifacts, inspectSessionMoveArtifacts } from "./ConversationArtifacts.js";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("ConversationArtifacts", () => {
  it("only copies a Chat's completed media from its private folder", async () => {
    const cwd = createTempDir("cobun-chat-move-");
    const store = new SessionStore(cwd);
    const sessionId = store.createSession("test", "test").id;
    const sourceRoot = await chatMediaRoot(cwd, sessionId, true);
    const destinationRoot = createTempDir("cobun-chat-target-");
    writeFileSync(join(cwd, "photo.png"), "other");
    for (const path of ["photo.png", "unconfirmed.png"]) {
      writeFileSync(join(sourceRoot, path), "image");
      store.recordToolCall({
        id: path,
        sessionId,
        toolName: "generate_image",
        inputJson: "{}",
        risk: "network",
        permissionDecision: "ask",
        status: path === "photo.png" ? "success" : "failed",
        outputJson: JSON.stringify({ ok: true, data: { status: "saved", path } }),
      });
    }
    const inspected = await inspectSessionMoveArtifacts({
      store,
      sessionId,
      cwd,
      workspaceMode: "chat",
    });
    expect(inspected.files).toEqual(["photo.png"]);
    expect(inspected.root).toBe(sourceRoot);
    const result = await copySessionMoveArtifacts({
      sourceRoot,
      destinationRoot,
      relativePaths: inspected.files,
      versions: inspected.versions,
    });
    expect(result.skipped).toBe(0);
    expect(readFileSync(join(destinationRoot, "photo.png"), "utf8")).toBe("image");
  });

  it("restores Chat media links after a rename, reload and second move without copying activity", async () => {
    const cwd = createTempDir("cobun-chat-origin-");
    const store = new SessionStore(cwd);
    const session = store.createSession("test", "test");
    const sourceRoot = await chatMediaRoot(cwd, session.id, true);
    const destinationRoot = createTempDir("cobun-chat-project-");
    writeFileSync(join(sourceRoot, "photo.png"), "new");
    writeFileSync(join(destinationRoot, "photo.png"), "old");
    store.recordToolCall({
      id: "draw",
      sessionId: session.id,
      toolName: "generate_image",
      inputJson: "{}",
      risk: "network",
      permissionDecision: "ask",
      status: "success",
      outputJson: JSON.stringify({
        ok: true,
        messageId: "answer",
        data: { status: "saved", path: "photo.png" },
      }),
    });
    const inspected = await inspectSessionMoveArtifacts({
      store,
      sessionId: session.id,
      cwd,
      workspaceMode: "chat",
    });
    const result = await copySessionMoveArtifacts({
      sourceRoot,
      destinationRoot,
      relativePaths: inspected.files,
      versions: inspected.versions,
    });
    const outputs = transferOutputs(result.copied, inspected.outputs);
    const { id } = importConversation(new SessionStore(destinationRoot), {
      session,
      outputs,
      draft: "",
      history: [{
        id: "answer",
        role: "assistant",
        createdAt: new Date().toISOString(),
        content: [{ type: "text", text: "photo.png" }],
      }],
    });
    const reopened = new SessionStore(destinationRoot);
    expect(reopened.getToolCalls(id)).toEqual([]);
    expect(reopened.getFileChanges(id)).toEqual([]);
    expect(reopened.getHistory(id)[0]?.id).toBe("answer");
    const next = await inspectSessionMoveArtifacts({
      store: reopened,
      sessionId: id,
      cwd: destinationRoot,
      workspaceMode: "task",
    });
    expect(next.files).toEqual(["photo (1).png"]);
    expect(next.outputs.media[0]).toMatchObject({
      id: "draw",
      messageId: "answer",
      originalPath: "photo.png",
      path: "photo (1).png",
    });
    expect(readFileSync(join(destinationRoot, "photo.png"), "utf8")).toBe("old");
    expect(transferOutputs([{ from: "photo (1).png", to: "photo (2).png" }], next.outputs)[0])
      .toMatchObject({ originalPath: "photo.png", path: "photo (2).png" });
  });

  it("keeps explicitly delivered sources on the board without promoting other edits", async () => {
    const cwd = createTempDir("cb-delivery-");
    const store = new SessionStore(cwd);
    const sessionId = store.createSession("test", "test").id;
    for (const path of ["main.ts", "helper.ts"]) {
      writeFileSync(join(cwd, path), "export {}");
      store.recordFileChange({ sessionId, path, diff: "+export {}" });
    }
    const inspected = await inspectSessionMoveArtifacts({
      store,
      sessionId,
      cwd,
      workspaceMode: "task",
      confirmed: ["main.ts"],
    });
    const outputs = transferOutputs(
      inspected.files.map(path => ({ from: path, to: path })),
      inspected.outputs,
    );
    expect(outputs.filter(item => item.kind === "file" && item.deliverable).map(item => item.path))
      .toEqual(["main.ts"]);
  });

  it("copies only linked local page assets together on conflict and rolls the bundle back", async () => {
    const cwd = createTempDir("cobun-doc-");
    const destinationRoot = createTempDir("cobun-doc-target-");
    const store = new SessionStore(cwd);
    const session = store.createSession("test", "test");
    mkdirSync(join(cwd, "css"));
    writeFileSync(
      join(cwd, "index.html"),
      '<link rel="stylesheet" href="css/page.css?v=1"><script src="skip.js"></script>',
    );
    writeFileSync(join(cwd, ".gitignore"), "skip.js");
    writeFileSync(join(cwd, "skip.js"), "ignored");
    writeFileSync(join(cwd, "css/page.css"), "body{background:url(../hero%20photo.png)}");
    writeFileSync(join(cwd, "hero photo.png"), "image");
    writeFileSync(join(destinationRoot, "hero photo.png"), "original");
    store.recordFileChange({ sessionId: session.id, path: "index.html", diff: "+page" });
    const plan = await inspectSessionMoveArtifacts({
      store,
      sessionId: session.id,
      cwd,
      workspaceMode: "task",
    });
    expect(plan.files).toEqual(["index.html", "css/page.css", "hero photo.png"]);
    const result = await copySessionMoveArtifacts({
      sourceRoot: cwd,
      destinationRoot,
      relativePaths: plan.files,
      versions: plan.versions,
      linked: plan.linked,
    });
    expect(result.skipped).toBe(0);
    const outputs = transferOutputs(result.copied, plan.outputs);
    expect(outputs[0]).toMatchObject({
      kind: "file",
      path: "CoBun files/index.html",
      originalPath: "index.html",
    });
    expect(outputs[1]).toEqual({ kind: "resource", path: "CoBun files/css/page.css" });
    expect(readFileSync(join(destinationRoot, "CoBun files/hero photo.png"), "utf8")).toBe("image");
    await result.rollback();
    expect(existsSync(join(destinationRoot, "CoBun files"))).toBe(false);
    expect(readFileSync(join(destinationRoot, "hero photo.png"), "utf8")).toBe("original");
  });

  it("matches the reviewed list to the copy limits and checks file identity at read time", async () => {
    const cwd = createTempDir("cobun-move-limit-");
    const destinationRoot = createTempDir("cobun-move-limit-dest-");
    const store = new SessionStore(cwd);
    const sessionId = store.createSession("test", "test").id;
    for (let i = 0; i < 51; i++) {
      const path = join(cwd, "page-" + i + ".html");
      writeFileSync(path, "demo");
      store.recordFileChange({ sessionId, path, diff: "+demo" });
    }
    const inspected = await inspectSessionMoveArtifacts({
      store,
      sessionId,
      cwd,
      workspaceMode: "task",
    });
    expect(inspected.limited).toBe(true);
    expect(inspected.files).toHaveLength(50);
    const first = inspected.files[0]!;
    writeFileSync(join(cwd, first), "changed");
    const result = await copySessionMoveArtifacts({
      sourceRoot: cwd,
      destinationRoot,
      relativePaths: [first],
      versions: inspected.versions,
    });
    expect(result.skipped).toBe(1);
    expect(existsSync(join(destinationRoot, first))).toBe(false);
  });

  it("lists verified task file changes while filtering protected paths and symlinks", async () => {
    const root = createTempDir("cobun-move-src-");
    const outside = createTempDir("cobun-move-outside-");

    writeFileSync(join(root, "pelican-bike.html"), "<html>ok</html>");
    writeFileSync(join(root, ".env"), "SECRET=1");
    writeFileSync(join(outside, "secret.txt"), "outside");
    symlinkSync(join(outside, "secret.txt"), join(root, "escape.txt"));

    const store = new SessionStore(root);
    const session = store.createSession("deepseek", "deepseek-chat");
    store.recordFileChange({
      sessionId: session.id,
      path: "pelican-bike.html",
      diff: "+<html>ok</html>",
    });
    store.recordFileChange({
      sessionId: session.id,
      path: ".env",
      diff: "+SECRET=1",
    });
    store.recordFileChange({
      sessionId: session.id,
      path: "escape.txt",
      diff: "+outside",
    });
    store.recordFileChange({
      sessionId: session.id,
      path: "missing.html",
      diff: "+gone",
    });

    writeFileSync(join(root, ".gitignore"), "local.csv");
    for (const path of ["local.csv", ".hidden", "credentials.json"]) {
      writeFileSync(join(root, path), "local");
      store.recordFileChange({ sessionId: session.id, path, diff: "+local" });
    }
    const { files } = await inspectSessionMoveArtifacts({
      store,
      sessionId: session.id,
      cwd: root,
      workspaceMode: "task",
      protectedPaths: [".env"],
    });

    expect(files).toEqual(["pelican-bike.html"]);
  });

  it("copies deliverables safely without overwriting existing destination files or mutating source", async () => {
    const src = createTempDir("cobun-copy-src-");
    const dest = createTempDir("cobun-copy-dest-");

    mkdirSync(join(src, "nested"), { recursive: true });
    writeFileSync(join(src, "pelican-bike.html"), "<html>new</html>");
    writeFileSync(join(src, "nested", "chart.svg"), "<svg/>");
    writeFileSync(join(src, ".env"), "SECRET=1");

    // Pre-existing file in destination must NOT be overwritten.
    writeFileSync(join(dest, "pelican-bike.html"), "<html>existing</html>");

    const result = await copySessionMoveArtifacts({
      sourceRoot: src,
      destinationRoot: dest,
      relativePaths: ["pelican-bike.html", "nested/chart.svg", ".env", "../escape.txt"],
      protectedPaths: [".env"],
    });

    expect(result.copied).toEqual([
      { from: "pelican-bike.html", to: "pelican-bike (1).html" },
      { from: "nested/chart.svg", to: "nested/chart.svg" },
    ]);
    expect(result.skipped).toBe(2);
    // Original destination file untouched.
    expect(readFileSync(join(dest, "pelican-bike.html"), "utf8")).toBe("<html>existing</html>");
    // Collision-safe copy created.
    expect(readFileSync(join(dest, "pelican-bike (1).html"), "utf8")).toBe("<html>new</html>");
    expect(readFileSync(join(dest, "nested", "chart.svg"), "utf8")).toBe("<svg/>");
    // Source files remain untouched.
    expect(readFileSync(join(src, "pelican-bike.html"), "utf8")).toBe("<html>new</html>");
  });

  it("rejects changed files, cleans failed transfers and archives only after a successful move", async () => {
    const cwd = realpathSync(createTempDir("cobun-move-source-"));
    const path = realpathSync(createTempDir("cobun-move-dest-"));
    const registry = new ProjectRegistry(createTempDir("cobun-move-registry-"));
    registry.register(path);
    const store = new SessionStore(cwd);
    const session = store.createSession("test", "test");
    const sessionId = session.id;
    const inspect = () =>
      inspectSessionMoveArtifacts({ store, sessionId, cwd, workspaceMode: "task" });
    const file = "demo/index.html";
    mkdirSync(join(cwd, "demo"));
    writeFileSync(join(cwd, file), "initial");
    store.recordFileChange({ sessionId, path: file, diff: "+initial" });
    const move = (artifactRevision: string, navigate: Navigate) =>
      handleWebUiProjectAction(
        {
          action: "open",
          path,
          move: { sessionId, draft: "keep", copyArtifacts: true, artifactRevision },
        },
        new RunCoordinator(),
        registry,
        {
          cwd,
          navigate,
          workspaceMode: "task",
          loop: {
            sessionManager: { getSessionStore: () => store },
            getSessionId: () => "other",
            getSessions: () => [session],
            getHistory: () => [],
            resumeSession: () => false,
            setSessionArchived: (id) =>
              Boolean(store.updateMetadata(id, { archivedAt: new Date().toISOString() })),
          },
        },
      );
    const outdated = await inspect();
    writeFileSync(join(cwd, file), "new content");
    let calls = 0;
    const fail = async () => {
      calls++;
      expect(readFileSync(join(path, file), "utf8")).toBe("new content");
      throw Error("Failed to open");
    };
    expect(await move(outdated.revision, fail)).toMatchObject({
      ok: false,
      errorCode: "artifacts_changed",
    });
    expect(calls).toBe(0);
    const { revision } = await inspect();
    expect(await move(revision, fail)).toMatchObject({ ok: false, message: "Failed to open" });
    expect(calls).toBe(1);
    expect(existsSync(join(path, "demo"))).toBe(false);
    expect(store.getSession(sessionId)?.archivedAt).toBeUndefined();
    writeFileSync(join(path, ".gitignore"), "demo/index.html");
    expect(await move(revision, fail)).toMatchObject({
      ok: false,
      errorCode: "artifact_copy_failed",
    });
    expect(calls).toBe(1);
    expect(existsSync(join(path, "demo"))).toBe(false);
    expect(store.getSession(sessionId)?.archivedAt).toBeUndefined();
    writeFileSync(join(path, ".gitignore"), "");
    expect(
      await move(revision, async ({ transfer }) => {
        expect(transfer?.outputs?.[0]).toMatchObject({
          path: file,
          kind: "file",
          deliverable: true,
        });
        expect(transfer?.draft).toBe("keep");
        importConversation(new SessionStore(path), transfer);
      }),
    ).toMatchObject({ ok: true, copiedArtifacts: 1 });
    expect(readFileSync(join(path, file), "utf8")).toBe("new content");
    expect(store.getSession(sessionId)?.archivedAt).toBeTruthy();
  });

  it("keeps a successful handoff when retiring the source fails", async () => {
    const cwd = realpathSync(createTempDir("cobun-original-"));
    const path = realpathSync(createTempDir("cobun-handoff-"));
    const registry = new ProjectRegistry(createTempDir("cobun-registry-"));
    registry.register(path);
    const store = new SessionStore(cwd);
    const session = store.createSession("test", "test");
    let imported = 0;
    const outcome = await handleWebUiProjectAction(
      { action: "open", path, move: { sessionId: session.id, draft: "continue" } },
      new RunCoordinator(),
      registry,
      {
        cwd,
        navigate: async () => {
          imported++;
        },
        workspaceMode: "task",
        loop: {
          sessionManager: { getSessionStore: () => store },
          getSessionId: () => "other",
          getSessions: () => [session],
          getHistory: () => [],
          resumeSession: () => false,
          setSessionArchived: () => {
            throw Error("Archive unavailable");
          },
        },
      },
    );
    expect(imported).toBe(1);
    expect(sanitizeProjectActionResult(outcome)).toEqual({
      ok: true,
      inPlace: true,
      sourceArchiveFailed: true,
    });
    expect(store.getSession(session.id)?.archivedAt).toBeUndefined();
  });

  it("preserves pre-existing files and subsequent edits when reverting a partial copy", async () => {
    const sourceRoot = createTempDir("cobun-rollback-src-");
    const destinationRoot = createTempDir("cobun-rollback-dst-");
    for (const name of ["file.txt", "second.txt"]) writeFileSync(join(sourceRoot, name), "source");
    writeFileSync(join(destinationRoot, "file.txt"), "existing");
    const result = await copySessionMoveArtifacts({
      sourceRoot,
      destinationRoot,
      relativePaths: ["file.txt", "second.txt", "missing.txt"],
    });
    expect(result.skipped).toBe(1);
    writeFileSync(join(destinationRoot, "second.txt"), "user edit");
    await result.rollback();
    expect(existsSync(join(destinationRoot, "file (1).txt"))).toBe(false);
    expect(readFileSync(join(destinationRoot, "file.txt"), "utf8")).toBe("existing");
    expect(readFileSync(join(destinationRoot, "second.txt"), "utf8")).toBe("user edit");
  });
});
