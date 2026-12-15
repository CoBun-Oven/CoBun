import { it } from "node:test";
import { deepEqual, equal } from "node:assert/strict";
import { desktopBudget } from "./DesktopResources.js";

it("bounds worker and peer counts, reserving interactive capacity under memory pressure", () => {
  const GB = 1024 ** 3;
  const desktop = { memory: 16 * GB, cores: 8, available: 4 * GB };
  deepEqual(desktopBudget(desktop), { tasks: 4, chats: 16, warmMs: 30_000 });
  deepEqual(desktopBudget({ ...desktop, available: 0 }), { tasks: 1, chats: 2, warmMs: 0 });
  equal(desktopBudget({ ...desktop, cores: 2 }).tasks, 1);
  equal(desktopBudget({ ...desktop, memory: 4 * GB }).tasks, 2);
  const large = desktopBudget({ memory: 256 * GB, cores: 64, available: 128 * GB });
  equal(large.tasks + large.chats, 32);
});

it("allows two live projects on a three-core Mac while respecting memory limits", () => {
  const GiB = 1024 ** 3;
  const mac = { cores: 3, memory: 7 * GiB, available: 2 * GiB };
  equal(desktopBudget(mac).tasks, 2);
  equal(desktopBudget({ ...mac, available: 512 * 1024 ** 2 }).tasks, 1);
  equal(desktopBudget({ ...mac, memory: 3 * GiB }).tasks, 1);
});
