import { once } from "node:events";
import { describe, expect, it } from "../../../../../scripts/testing/support.mjs";
import { CoBunBrowserSession, PageObservation } from "./CoBunBrowserSession.js";

describe("native browser transport", () => {
  it("rejects an untrusted workspace before spawning and tolerates repeated close", async () => {
    const browser = new CoBunBrowserSession();
    await expect(browser.start("https://example.com", "en")).rejects.toThrow();
    expect(browser.open).toBe(false);
    await expect(browser.request({ action: "observe" })).rejects.toThrow();
    browser.close();
    browser.close();
  });
  it("accepts only bounded, labelled visible control references", () => {
    const control = { id: "ac5d2696-133d-45aa-bdd9-c7420901b800", role: "button", label: "Read" };
    const page = { site: "https://example.com", title: "Notes", controls: [control] };
    expect(PageObservation.safeParse(page).success).toBe(true);
    expect(PageObservation.safeParse({ ...page, controls: Array(49).fill(control) }).success).toBe(
      false,
    );
    expect(
      PageObservation.safeParse({ ...page, controls: [{ ...control, formValue: "private" }] })
        .success,
    ).toBe(false);
  });
});

it("returns only shared tab details and removes private URL components from navigation replies", async () => {
  const { NavigateResult } = await import("./CoBunBrowserSession.js");
  const shared = {
    url: "https://name:secret@docs.example.org/guide?token=private#fragment",
    title: "Guide",
    agentGranted: true,
  };
  const privateTab = {
    url: "https://mail.example.org/private/inbox?q=private",
    title: "Private inbox",
    agentGranted: false,
  };
  const result = NavigateResult.parse({
    ...privateTab,
    ok: true,
    operation: "switch_tab",
    activeTabId: "second",
    tabs: [
      { ...shared, id: "first", active: false },
      { ...privateTab, id: "second", active: true },
    ],
  });
  expect(result.tabs[0]).toMatchObject({ url: "https://docs.example.org/guide", title: "Guide" });
  expect(result.tabs[1]).toMatchObject({ url: "https://mail.example.org", title: "" });
  expect(result).toMatchObject({ url: "https://mail.example.org", title: "" });
  expect(JSON.stringify(result)).not.toMatch(/secret|private|fragment|Private inbox/);
});

it("cleans up failed startup and ignores late output and exit from the retired host", async () => {
  const { spawn } = await import("node:child_process");
  const child = (body: string) =>
    spawn(process.execPath, ["-e", body], { stdio: ["pipe", "pipe", "pipe"] });
  const failed = child(`
    process.on("SIGTERM", () => {});
    process.stdin.once("data", data => {
      const {id} = JSON.parse(data);
      console.log(JSON.stringify({id,error:"Startup failed"}));
      setTimeout(() => { console.log("late retired output"); process.exit(0); }, 200);
    });
  `);
  const exited = once(failed, "exit");
  let attempts = 0;
  const session = new CoBunBrowserSession(() =>
    ++attempts === 1 ? failed : child(`
    const lines = require("node:readline").createInterface({input:process.stdin});
    lines.on("line", line => { const {id} = JSON.parse(line); console.log(JSON.stringify({id,data:true})); });
  `)
  );
  const workspace = "http://127.0.0.1:6047/#token=" + "a".repeat(43);
  try {
    await expect(session.start(workspace, "en")).rejects.toThrow("Startup failed");
    expect(session.open).toBe(false);
    await session.start(workspace, "en");
    await expect(session.start(workspace, "en")).rejects.toThrow("already open");
    await exited;
    expect(await session.request({ action: "revoke" })).toBe(true);
  } finally {
    session.close();
    failed.kill();
  }
});

it("routes parallel text reads by ID and keeps changes exclusive", async () => {
  const { spawn } = await import("node:child_process");
  const child = spawn(process.execPath, [
    "-e",
    `
    const lines = require("node:readline").createInterface({ input: process.stdin });
    const batch = [];
    const reply = ({id, query}) => console.log(JSON.stringify({id, data: query || true}));
    lines.on("line", line => {
      const command = JSON.parse(line);
      if (command.action !== "read") return reply(command);
      batch.push(command);
      if (batch.length === 4) batch.splice(0).reverse().forEach(reply);
    });
  `,
  ], { stdio: ["pipe", "pipe", "pipe"] });
  const session = new CoBunBrowserSession(() => child);
  const read = (query: string, signal?: AbortSignal) =>
    session.request({ action: "read", query }, signal);
  try {
    await session.start("http://127.0.0.1:6047/#token=" + "a".repeat(43), "en");
    const controller = new AbortController();
    const first = read("first", controller.signal);
    const second = read("second");
    const third = read("third");
    const fourth = read("fourth");
    await expect(read("overflow")).rejects.toThrow("another action");
    await expect(session.request({ action: "observe" })).rejects.toThrow("another action");
    controller.abort();
    await expect(first).rejects.toThrow("cancelled");
    expect(await Promise.all([second, third, fourth])).toEqual(["second", "third", "fourth"]);
    expect(await session.request({ action: "observe" })).toBe(true);
    const pending = [read("A"), read("B")];
    session.close();
    for (const result of pending) await expect(result).rejects.toThrow("closed");
  } finally {
    session.close();
  }
});

it("a cancelled native action stays blocked through unrelated replies", async () => {
  const { spawn } = await import("node:child_process");
  const child = spawn(process.execPath, [
    "-e",
    `
    const lines = require("node:readline").createInterface({input:process.stdin});
    const reply = (id, data=true) => console.log(JSON.stringify({id,data}));
    let late;
    lines.on("line",line => {
      const {id,action,query} = JSON.parse(line);
      if (action==="click") return late=id;
      if (query==="settle") reply(late);
      reply(id,action==="observe"? {site:"example",title:"Receipt",controls:[]}:true);
    });
  `,
  ], { stdio: ["pipe", "pipe", "pipe"] });
  const browser = new CoBunBrowserSession(() => child);
  const enter = () => browser.request({ action: "press_key", key: "Enter" });
  try {
    await browser.start("http://127.0.0.1:6047/#token=" + "a".repeat(43), "en");
    const controller = new AbortController();
    const click = browser.request({ action: "click", target: "checkout" }, controller.signal);
    controller.abort();
    await expect(click).rejects.toThrow("may have succeeded");
    await browser.request({ action: "read" });
    await expect(enter()).rejects.toThrow("Do not repeat");
    await browser.request({ action: "read", query: "settle" });
    await expect(enter()).rejects.toThrow("browser_observe");
    await browser.request({ action: "observe" });
    expect(await enter()).toBe(true);
  } finally {
    browser.close();
  }
});
