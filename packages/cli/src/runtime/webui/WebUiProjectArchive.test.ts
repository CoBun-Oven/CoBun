import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectRegistry, SessionStore } from "@cobun-oven/session";
import { DEFAULT_CONFIG } from "@cobun-oven/config";
import { describe, expect, it } from "../../../../../scripts/testing/support.mjs";
import { handleWebUiProjectAction } from "../ProjectLauncher.js";
import { defaultTaskDirectory, STANDALONE_TASKS_ID } from "../ChatWorkspace.js";
import { RunCoordinator } from "../RunCoordinator.js";
import { collectWebUiStatus } from "./WebUiData.js";
import { archiveBlocksRequest } from "./WebUiProjectState.js";
import { projectArchiveMarkup } from "../../workspace-ui/WebUiProjectArchive.js";

describe("project and chat archive", () => {
  it("restores and deletes only archived standalone chats from a project", async () => {
    const key = process.platform === "win32" ? "USERPROFILE" : "HOME";
    const saved = process.env[key];
    const home = mkdtempSync(join(tmpdir(), "cobun-chat-archive-"));
    try {
      process.env[key] = home;
      const cwd = join(home, "project");
      mkdirSync(cwd);
      mkdirSync(join(home, ".cobun"));
      const path = defaultTaskDirectory();
      mkdirSync(path);
      const store = new SessionStore(path);
      const one = store.createSession("test", "test");
      const two = store.createSession("test", "test");
      for (const chat of [one, two]) store.updateSession({ ...chat, archivedAt: chat.createdAt });
      const registry = new ProjectRegistry(join(home, "registry"));
      const coordinator = new RunCoordinator();
      const change = (
        action: "restore-chat" | "delete-chat" | "pin-chat" | "unpin-chat",
        sessionId: string,
      ) =>
        handleWebUiProjectAction(
          { action, projectId: STANDALONE_TASKS_ID, sessionId },
          coordinator,
          registry,
          { cwd },
        );
      const status = () =>
        collectWebUiStatus({
          cwd,
          port: 0,
          workspaceMode: "task",
          config: DEFAULT_CONFIG,
          openProject: async () => ({ ok: false }),
        }, undefined);
      expect(status().standaloneChats?.archived.length).toBe(2);
      const rename = () =>
        handleWebUiProjectAction(
          {
            action: "rename-chat",
            projectId: STANDALONE_TASKS_ID,
            sessionId: one.id,
            title: "New title",
          },
          coordinator,
          registry,
          { cwd },
        );
      expect((await rename()).ok).toBe(false);
      expect((await change("pin-chat", one.id)).ok).toBe(false);
      expect((await change("restore-chat", one.id)).ok).toBe(true);
      expect((await rename()).ok).toBe(true);
      expect((await change("pin-chat", one.id)).ok).toBe(true);
      expect(status().standaloneChats?.recent[0].pinned).toBe(true);
      expect((await change("unpin-chat", one.id)).ok).toBe(true);
      expect(status().standaloneChats?.recent[0].pinned).toBe(false);
      expect(status().standaloneChats?.recent[0].title).toBe("New title");
      expect((await change("delete-chat", one.id)).ok).toBe(false);
      expect((await change("delete-chat", two.id)).ok).toBe(true);
      expect(status().standaloneChats?.recent.map(chat => chat.id)).toEqual([one.id]);
      expect(status().standaloneChats?.archived).toEqual([]);
      expect(store.getSession(two.id)).toBeUndefined();
      expect(registry.list()).toEqual([]);
      expect(
        (await handleWebUiProjectAction(
          { action: "open", path, sessionId: two.id },
          coordinator,
          registry,
          { cwd },
        )).ok,
      ).toBe(false);
    } finally {
      if (saved === undefined) delete process.env[key];
      else process.env[key] = saved;
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("keeps the archive across re-registration, preserves source and restores individual chat states", async () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-project-archive-"));
    try {
      const cwd = join(root, "fixture");
      mkdirSync(cwd);
      writeFileSync(join(cwd, "source.js"), "example");
      const registryRoot = join(root, "registry");
      const registry = new ProjectRegistry(registryRoot);
      const { id } = registry.register(cwd);
      const store = new SessionStore(cwd, ".custom-chats");
      const active = store.createSession("test", "test");
      const older = store.createSession("test", "test");
      store.updateSession({ ...older, archivedAt: older.createdAt });
      const options = {
        cwd,
        port: 0,
        config: DEFAULT_CONFIG,
        getProjects: () => new ProjectRegistry(registryRoot).list({ includeArchived: true }),
        loop: { getSessionId: () => active.id, getSessions: () => store.listSessions() },
      };
      const status = () => collectWebUiStatus(options, undefined);
      const coordinator = new RunCoordinator();
      const change = (action: "remove" | "restore") =>
        handleWebUiProjectAction({ action, projectId: id }, coordinator, registry);
      expect((await change("remove")).ok).toBe(true);
      new ProjectRegistry(registryRoot).register(cwd);
      expect(status().session.recent).toHaveLength(0);
      expect(status().session.archived.map(s => s.id).sort()).toEqual([active.id, older.id].sort());
      const archivedProject = status().projects.find(p => p.id === id) as
        | { archivedChats?: Array<{ id: string }> }
        | undefined;
      expect(archivedProject?.archivedChats?.map(c => c.id).sort()).toEqual(
        [active.id, older.id].sort(),
      );
      expect(archiveBlocksRequest("sendChat", options)).toBe(true);
      expect(archiveBlocksRequest("changeProject", options)).toBe(false);
      expect((await change("restore")).ok).toBe(true);
      expect(status().session.recent[0].id).toBe(active.id);
      expect(status().session.archived[0].id).toBe(older.id);
      expect(archiveBlocksRequest("sendChat", options)).toBe(false);
      expect(readFileSync(join(cwd, "source.js"), "utf8")).toBe("example");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("restores a single chat from an archived project while keeping sibling chats archived", async () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-single-chat-restore-"));
    try {
      const currentCwd = join(root, "current");
      const otherCwd = join(root, "other");
      mkdirSync(currentCwd);
      mkdirSync(otherCwd);
      const registryRoot = join(root, "registry");
      const registry = new ProjectRegistry(registryRoot);
      registry.register(currentCwd);
      const other = registry.register(otherCwd);
      const store = new SessionStore(otherCwd, DEFAULT_CONFIG.session.path);
      const first = store.createSession("test", "test");
      const second = store.createSession("test", "test");
      const coordinator = new RunCoordinator();

      expect(
        (await handleWebUiProjectAction(
          { action: "archive", projectId: other.id },
          coordinator,
          registry,
        )).ok,
      ).toBe(true);

      const restoreOne = await handleWebUiProjectAction(
        { action: "restore-chat", projectId: other.id, sessionId: second.id },
        coordinator,
        registry,
        { cwd: currentCwd, sessionRootPath: DEFAULT_CONFIG.session.path },
      );
      expect(restoreOne.ok).toBe(true);

      const reloaded = registry.list({ includeArchived: true }).find((p) => p.id === other.id);
      expect(reloaded?.archivedAt).toBeUndefined();
      expect(store.getSession(second.id)?.archivedAt).toBeUndefined();
      expect(store.getSession(first.id)?.archivedAt).toBeTruthy();

      const statusAfterOne = collectWebUiStatus(
        {
          cwd: currentCwd,
          port: 0,
          config: DEFAULT_CONFIG,
          getProjects: () => new ProjectRegistry(registryRoot).list({ includeArchived: true }),
          loop: { getSessionId: () => "", getSessions: () => [] },
        },
        undefined,
      );
      const otherInStatus = statusAfterOne.projects.find((p) => p.id === other.id) as
        | { archivedChats?: Array<{ id: string }> }
        | undefined;
      expect(otherInStatus?.archivedChats?.map((c) => c.id)).toEqual([first.id]);

      const restoreRemaining = await handleWebUiProjectAction(
        { action: "restore-chat", projectId: other.id, sessionId: first.id },
        coordinator,
        registry,
        { cwd: currentCwd, sessionRootPath: DEFAULT_CONFIG.session.path },
      );
      expect(restoreRemaining.ok).toBe(true);
      expect(store.getSession(first.id)?.archivedAt).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("pins and unpins projects (with recent chat previews) and cross-project chats", async () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-project-pin-"));
    try {
      const currentCwd = join(root, "current");
      const otherCwd = join(root, "other");
      mkdirSync(currentCwd);
      mkdirSync(otherCwd);
      const registryRoot = join(root, "registry");
      const registry = new ProjectRegistry(registryRoot);
      registry.register(currentCwd);
      const other = registry.register(otherCwd);
      const store = new SessionStore(otherCwd, DEFAULT_CONFIG.session.path);
      const chat = store.createSession("test", "test");
      const coordinator = new RunCoordinator();

      expect(
        (await handleWebUiProjectAction(
          { action: "pin", projectId: other.id },
          coordinator,
          registry,
        )).ok,
      ).toBe(true);
      const readStatus = () =>
        collectWebUiStatus(
          {
            cwd: currentCwd,
            port: 0,
            config: DEFAULT_CONFIG,
            getProjects: () => new ProjectRegistry(registryRoot).list({ includeArchived: true }),
            loop: { getSessionId: () => "", getSessions: () => [] },
          },
          undefined,
        );
      const pinnedEntry = readStatus().projects.find((p) => p.id === other.id) as
        | { pinnedAt?: string; recentChats?: Array<{ id: string }> }
        | undefined;
      expect(pinnedEntry?.pinnedAt).toBeTruthy();
      expect(pinnedEntry?.recentChats?.map((c) => c.id)).toEqual([chat.id]);

      expect(
        (await handleWebUiProjectAction(
          { action: "unpin", projectId: other.id },
          coordinator,
          registry,
        )).ok,
      ).toBe(true);
      const unpinned = readStatus().projects.find(p => p.id === other.id) as typeof pinnedEntry;
      expect(unpinned?.recentChats?.map(c => c.id)).toEqual(
        [chat.id],
      );
      const pin = { action: "pin-chat", projectId: other.id, sessionId: chat.id } as const;
      expect((await handleWebUiProjectAction(pin, coordinator, registry, { cwd: otherCwd })).ok)
        .toBe(false);
      expect((await handleWebUiProjectAction(pin, coordinator, registry, { cwd: currentCwd })).ok)
        .toBe(true);
      const withPinnedChat = readStatus().projects.find((p) => p.id === other.id) as
        | { pinnedAt?: string; pinnedChats?: Array<{ id: string }> }
        | undefined;
      expect(withPinnedChat?.pinnedAt).toBeUndefined();
      expect(withPinnedChat?.pinnedChats?.map((c) => c.id)).toEqual([chat.id]);

      expect(
        (await handleWebUiProjectAction(
          { action: "unpin-chat", projectId: other.id, sessionId: chat.id },
          coordinator,
          registry,
          { cwd: currentCwd, sessionRootPath: DEFAULT_CONFIG.session.path },
        )).ok,
      ).toBe(true);
      expect(store.getSession(chat.id)?.pinnedAt).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("deletes an archived chat or removes an archived project entry without touching source files", async () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-archive-delete-"));
    try {
      const currentCwd = join(root, "current");
      const otherCwd = join(root, "other");
      mkdirSync(currentCwd);
      mkdirSync(otherCwd);
      writeFileSync(join(otherCwd, "keep.txt"), "safe");
      const registryRoot = join(root, "registry");
      const registry = new ProjectRegistry(registryRoot);
      registry.register(currentCwd);
      const other = registry.register(otherCwd);
      const store = new SessionStore(otherCwd, DEFAULT_CONFIG.session.path);
      const first = store.createSession("test", "test");
      const second = store.createSession("test", "test");
      const coordinator = new RunCoordinator();

      expect(
        (await handleWebUiProjectAction(
          { action: "archive", projectId: other.id },
          coordinator,
          registry,
        )).ok,
      ).toBe(true);
      expect(
        (await handleWebUiProjectAction(
          { action: "delete-chat", projectId: other.id, sessionId: first.id },
          coordinator,
          registry,
          { cwd: currentCwd, sessionRootPath: DEFAULT_CONFIG.session.path },
        )).ok,
      ).toBe(true);
      expect(store.getSession(first.id)).toBeUndefined();
      expect(store.getSession(second.id)?.id).toBe(second.id);

      expect(
        (await handleWebUiProjectAction(
          { action: "delete", projectId: other.id },
          coordinator,
          registry,
          { cwd: currentCwd, sessionRootPath: DEFAULT_CONFIG.session.path },
        )).ok,
      ).toBe(true);
      expect(registry.list({ includeArchived: true }).find((p) => p.id === other.id))
        .toBeUndefined();
      expect(store.getSession(second.id)).toBeUndefined();
      expect(readFileSync(join(otherCwd, "keep.txt"), "utf8")).toBe("safe");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("uses instant reversible archive controls without a modal dialog or native title tooltip", () => {
    for (const language of ["en", "zh", "zh-TW"] as const) {
      const { currentAction, landing, dialog } = projectArchiveMarkup(language);
      expect(dialog).toBe("");
      expect(currentAction).not.toContain(" title=");
      expect(currentAction).toContain('id="archiveCurrentProject"');
      expect(landing).toContain('id="restoreCurrentProject"');
    }
  });

  it("clears pinnedAt on archive, deletes active session on archived project removal, and never spawns a ghost chat when deleting the last archived chat", async () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-archive-edge-"));
    try {
      const cwd = join(root, "active-proj");
      mkdirSync(cwd);
      const registryRoot = join(root, "registry");
      const registry = new ProjectRegistry(registryRoot);
      const record = registry.register(cwd);
      const coordinator = new RunCoordinator();

      // 1. Pinning then archiving clears pinnedAt.
      expect(registry.pin(record.id)).toBe(true);
      expect(registry.list({ includeArchived: true }).find(p => p.id === record.id)?.pinnedAt)
        .toBeTruthy();
      expect(
        (await handleWebUiProjectAction(
          { action: "archive", projectId: record.id },
          coordinator,
          registry,
        )).ok,
      ).toBe(true);
      const archived = registry.list({ includeArchived: true }).find(p => p.id === record.id);
      expect(archived?.archivedAt).toBeTruthy();
      expect(archived?.pinnedAt).toBeUndefined();

      // 2. Deleting the last chat inside an archived current project never calls startNewSession.
      const store = new SessionStore(cwd, DEFAULT_CONFIG.session.path);
      const onlyChat = store.createSession("test", "test");
      let activeId: string | undefined = onlyChat.id;
      let startNewCalls = 0;
      const loop = {
        getSessionId: () => activeId ?? "",
        getSessions: () => store.listSessions(),
        getHistory: () => [],
        resumeSession: (id: string) => {
          activeId = id;
          return true;
        },
        startNewSession: () => {
          startNewCalls += 1;
          const created = store.createSession("test", "test");
          activeId = created.id;
          return created.id;
        },
        deleteSession: (id: string) => {
          if (activeId === id) activeId = undefined;
          store.deleteSession(id);
        },
        setSessionArchived: () => true,
      };
      const delLast = await handleWebUiProjectAction(
        { action: "delete-chat", projectId: record.id, sessionId: onlyChat.id },
        coordinator,
        registry,
        { cwd, sessionRootPath: DEFAULT_CONFIG.session.path, loop },
      );
      expect(delLast.ok).toBe(true);
      expect(startNewCalls).toBe(0);
      expect(store.listSessions()).toHaveLength(0);

      // 3. Deleting the archived current project removes ALL sessions including activeId.
      const recreated = store.createSession("test", "test");
      activeId = recreated.id;
      let unblock!: () => void;
      const stopping = new Promise<void>(resolve => {
        unblock = resolve;
      });
      const pending = handleWebUiProjectAction(
        { action: "delete", projectId: record.id },
        coordinator,
        registry,
        {
          cwd,
          loop: {
            ...loop,
            deleteSession: async () => {
              await stopping;
              throw Error("cleanup is still pending");
            },
          },
        },
      );
      expect(coordinator.acquire("web")).toBeUndefined();
      unblock();
      expect((await pending).ok).toBe(false);
      expect(store.getSession(recreated.id)?.id).toBe(recreated.id);
      expect(registry.list({ includeArchived: true }).some(project => project.id === record.id))
        .toBe(true);
      const delProj = await handleWebUiProjectAction(
        { action: "delete", projectId: record.id },
        coordinator,
        registry,
        { cwd, sessionRootPath: DEFAULT_CONFIG.session.path, loop },
      );
      expect(delProj.ok).toBe(true);
      expect(store.listSessions()).toHaveLength(0);
      expect(activeId).toBeUndefined();
      expect(registry.list({ includeArchived: true }).find(p => p.id === record.id))
        .toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
