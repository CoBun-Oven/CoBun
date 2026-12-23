import { expect, it } from "../../../../../scripts/testing/support.mjs";
import { createSettingsWriter } from "./SettingsWriter.js";

function mount(save: () => Promise<void>, refresh = async () => {}) {
  const calls: string[] = [];
  const state = {
    status: { workspaceScope: "first" },
    shuttingDown: false,
    settingsPromise: null as Promise<void> | null,
  };
  const write = createSettingsWriter({
    state,
    api: async () => {
      calls.push("save");
      await save();
      return {};
    },
    loadStatus: async () => {
      calls.push("status");
      await refresh();
    },
    loadSkills: async () => {
      calls.push("skills");
    },
    loadSettingsCatalog: async () => {
      calls.push("catalog");
    },
    changeSkillSettingsPending: delta => calls.push("pending " + delta),
    showToast: message => calls.push(message),
    scopeChanged: "switched",
  });
  return { write, state, calls };
}

it("cancels a queued change at its original scope and ignores a stale refresh", async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  const { write, state, calls } = mount(() => gate);
  const first = write({ language: "zh" });
  const second = write({ skillsEnabled: false });
  state.status.workspaceScope = "second";
  release();
  await first;
  await expect(second).rejects.toThrow("switched");
  expect(calls).toEqual(["save", "pending 1", "switched", "pending -1"]);
  expect(state.settingsPromise).toBeNull();
  await write({ imageModel: null });
  expect(calls.slice(-3)).toEqual(["save", "status", "catalog"]);
});

it("reports a failed write separately from a saved preference whose refresh failed", async () => {
  const failure = async () => {
    throw Error("offline");
  };
  const failed = mount(failure);
  await expect(failed.write({ videoModel: null })).rejects.toMatchObject({ settingsSaved: false });
  expect(failed.calls).toEqual(["save", "status", "catalog", "offline"]);
  const saved = mount(async () => {}, failure);
  await expect(saved.write({ skillsActivation: "manual" })).rejects.toMatchObject({
    settingsSaved: true,
  });
  expect(saved.calls).toEqual([
    "pending 1",
    "save",
    "status",
    "status",
    "skills",
    "offline",
    "pending -1",
  ]);
});

it("waits for a failed refresh before issuing the next write", async () => {
  let tries = 0;
  const { write, calls } = mount(async () => {
    if (!tries++) throw Error("offline");
  });
  const first = write({ agentProfile: "reviewer" });
  const next = write({ sessionId: "current", imageModel: null });
  await expect(first).rejects.toThrow("offline");
  await next;
  expect(calls).toEqual(["save", "status", "catalog", "offline", "save", "status"]);
});

it("does not retry a refresh interrupted by a reload after a successful write", async () => {
  const { state, calls, write } = mount(async () => {}, async () => {
    state.shuttingDown = true;
    throw Error("page unloaded");
  });
  await expect(write({ videoModel: null })).rejects.toMatchObject({ settingsSaved: true });
  expect(calls).toEqual(["save", "status"]);
  expect(state.settingsPromise).toBeNull();
});

it("stops follow-up reads and queued edits when the window closes", async () => {
  const { state, calls, write } = mount(async () => {});
  const saved = write({ imageModel: null });
  const queued = write({ skillsEnabled: false });
  state.shuttingDown = true;
  await saved;
  await expect(queued).rejects.toMatchObject({ name: "AbortError" });
  expect(calls).toEqual(["save", "pending 1", "pending -1"]);
  expect(state.settingsPromise).toBeNull();
});
