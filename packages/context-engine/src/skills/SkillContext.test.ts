import { DEFAULT_CONFIG } from "@cobun-oven/config";
import { describe, it, expect } from "../../../../scripts/testing/support.mjs";
import { SkillContext } from "./SkillContext.js";
import type { SkillCatalog } from "./types.js";

function catalog(name: string): SkillCatalog {
  return {
    directories: [],
    diagnostics: [],
    skills: [{
      name,
      content: "body",
      disabled: false,
      description: "local",
      path: "SKILL.md",
      rootDir: ".",
      allowImplicitInvocation: false,
      truncated: false,
      loadedBytes: 4,
    }],
  };
}

describe("skill context discovery", () => {
  it("shares discovery, expires after completion, and isolates activation and invalidation", async () => {
    let finish!: (value: SkillCatalog) => void;
    let calls = 0, now = 0;
    const config = structuredClone(DEFAULT_CONFIG);
    const cache = new SkillContext(".", async () => {
      calls++;
      return calls === 1
        ? new Promise<SkillCatalog>(resolve => {
          finish = resolve;
        })
        : catalog("after");
    }, () => now);
    const first = cache.load(config, undefined, ["before"]);
    now = 40000;
    const second = cache.load(config);
    expect(calls).toBe(1);
    cache.invalidate();
    await cache.load(config);
    finish(catalog("before"));
    expect((await first).active[0].name).toBe("before");
    expect((await second).active).toEqual([]);
    expect((await cache.load(config)).index[0].name).toBe("after");
    expect(calls).toBe(2);
    now += 30000;
    await cache.load(config);
    config.skills.disabled.push("after");
    await cache.load(config);
    expect(calls).toBe(4);
  });
  it("retries failed reads and lets one cancelled subscriber leave independently", async () => {
    let calls = 0;
    const cache = new SkillContext(".", async () => {
      if (++calls === 1) throw Error("transient");
      return catalog("after");
    });
    await expect(cache.load(DEFAULT_CONFIG)).rejects.toThrow("transient");
    const controller = new AbortController();
    const cancelled = cache.load(DEFAULT_CONFIG, undefined, [], controller.signal);
    controller.abort();
    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    expect((await cache.load(DEFAULT_CONFIG)).index[0].name).toBe("after");
    expect(calls).toBe(2);
  });
});
