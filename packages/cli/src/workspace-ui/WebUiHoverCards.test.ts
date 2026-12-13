import { runInNewContext } from "node:vm";
import { expect, it } from "../../../../scripts/testing/support.mjs";
import { bindHoverCards } from "./WebUiHoverCards.js";

it("bridges the card gap and ignores stale leave events after switching previews", () => {
  const events = new Map<string, () => void>();
  const timers = new Map<number, () => void>();
  let id = 0;
  const createHover = runInNewContext(`(${bindHoverCards.toString()})()`, {
    HTMLDetailsElement: class {},
    document: { getElementById: () => null },
    window: {
      addEventListener: events.set.bind(events),
      clearTimeout: timers.delete.bind(timers),
      setTimeout(callback: () => void) {
        timers.set(++id, callback);
        return id;
      },
    },
  }) as ReturnType<typeof bindHoverCards>;
  const closed: string[] = [];
  const path = createHover(() => closed.push("path"));
  const usage = createHover(() => closed.push("usage"));
  path.enter();
  path.leave();
  expect(timers.size).toBe(1);
  path.enter();
  expect(timers.size).toBe(0);
  expect(closed).toEqual([]);
  usage.enter();
  path.leave();
  expect(timers.size).toBe(0);
  expect(closed).toEqual(["path"]);
  events.get("blur")!();
  expect(closed).toEqual(["path", "usage"]);
  path.enter();
  path.leave();
  timers.get(id)!();
  expect(closed).toEqual(["path", "usage", "path"]);
});
