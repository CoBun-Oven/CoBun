import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionStore } from "@cobun-oven/session";
import { afterEach, describe, expect, it } from "../../../../../scripts/testing/support.mjs";
import {
  bindConversation,
  importConversation,
  movedFrom,
  takeMovedDraft,
  takeProjectLaunch,
} from "../ProjectConversation.js";

const roots: string[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "cobun-move-"));
  roots.push(root);
  const project = join(root, "project");
  const target = join(root, "other");
  mkdirSync(project);
  mkdirSync(target);
  const source = new SessionStore(project);
  const session = source.createSession("test", "model");
  return { target, destination: new SessionStore(target), source, session };
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("workspace conversation handoff", () => {
  it("imports history into a new identity and delivers the text draft only to that conversation", () => {
    const { target, destination, source, session } = fixture();
    const history = [{
      id: "msg",
      role: "user",
      createdAt: session.createdAt,
      content: [{ type: "text", text: "Hello" }],
    }];
    const arrival = importConversation(destination, {
      session: { ...session, title: "One", pinnedAt: session.createdAt },
      history,
      draft: "unsent",
    });
    expect(destination.getSession(arrival.id)).toMatchObject({
      cwd: target,
      title: "One",
      pinnedAt: session.createdAt,
    });
    expect(destination.getHistory(arrival.id)).toEqual(history);
    expect(source.getSession(session.id)?.archivedAt).toBeUndefined();
    let current = arrival.id;
    const loop = { getSessionId: () => current };
    bindConversation(loop, arrival);
    expect(movedFrom(loop)).toBe(session.id);
    current = "different";
    expect(takeMovedDraft(loop)).toBeUndefined();
    current = arrival.id;
    expect(takeMovedDraft(loop)).toBe("unsent");
    expect(takeMovedDraft(loop)).toBeUndefined();
  });
  it("keeps the fork link in the source project only", () => {
    const { source, session, destination } = fixture();
    const fork = source.forkSession(session.id, { surface: "task" })!;
    const arrival = importConversation(destination, { session: fork, history: [], draft: "" });
    expect(destination.getSession(arrival.id)?.forkedFrom).toBeUndefined();
    expect(source.getSession(fork.id)?.forkedFrom?.sessionId).toBe(session.id);
  });
  it("rejects invalid or archived inputs before creating a session", () => {
    const { session, destination } = fixture();
    expect(() => importConversation(destination, { session, history: [{}], draft: "" })).toThrow();
    expect(() =>
      importConversation(destination, {
        session: { ...session, archivedAt: session.createdAt },
        history: [],
        draft: "",
      })
    ).toThrow();
    expect(destination.listSessions()).toEqual([]);
  });
  it("consumes an explicit language only once and ignores unknown values", () => {
    process.env.COBUN_HANDOFF_LANGUAGE = "zh-TW";
    process.env.COBUN_HANDOFF_INTENT = "new";
    expect(takeProjectLaunch()).toEqual({ language: "zh-TW", fresh: true, moving: false });
    expect(takeProjectLaunch().fresh).toBe(false);
    process.env.COBUN_HANDOFF_LANGUAGE = "bogus";
    expect(takeProjectLaunch().language).toBeUndefined();
  });
});
