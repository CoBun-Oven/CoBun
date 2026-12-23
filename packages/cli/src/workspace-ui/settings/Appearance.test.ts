import { expect, it } from "../../../../../scripts/testing/support.mjs";
import { createChatTextSize } from "./Appearance.js";

function preference(saved = "15", local = "15", interrupted?: string) {
  const rendered: number[] = [];
  const writes: number[] = [];
  const requests: { resolve(): void; reject(error: Error): void }[] = [];
  const size = createChatTextSize({
    saved,
    local,
    interrupted,
    render: value => rendered.push(value),
    write: value => {
      writes.push(value);
      return new Promise<void>((resolve, reject) => requests.push({ resolve, reject }));
    },
  });
  return { size, writes, rendered, requests };
}

it("shows every step and merges changes behind a slow response", async () => {
  const { size, writes, rendered, requests } = preference();
  size.step(1);
  size.step(1);
  size.step(1);
  expect(rendered).toEqual([15, 16, 17, 18]);
  expect(writes).toEqual([16]);
  requests[0].resolve();
  await Promise.resolve();
  expect(writes).toEqual([16, 18]);
  requests[1].resolve();
  await Promise.resolve();
  expect(size.leave()).toBe("");
});

it("restores a queued value only if the same tab still owns the latest change", async () => {
  const old = preference();
  old.size.step(1);
  old.size.step(1);
  const marker = old.size.leave();
  old.requests[0].resolve();
  await Promise.resolve();
  expect(old.writes).toEqual([16, 17]);

  const completed = preference("16", "17", marker);
  expect(completed.rendered).toEqual([17]);
  completed.size.resume(17);
  expect(completed.writes).toEqual([]);
  expect(completed.size.leave()).toBe("");

  const lost = preference("15", "17", marker);
  lost.size.resume(16);
  lost.size.resume(16);
  expect(lost.writes).toEqual([17]);

  const peer = preference("16", "17", marker);
  peer.size.resume(20);
  expect(peer.rendered.at(-1)).toBe(20);
  expect(peer.writes).toEqual([]);
  expect(preference("18", "17", marker).rendered).toEqual([18]);
  expect(preference("16", "19", marker).rendered).toEqual([16]);
});

it("reconciles a quick reversal without repeating an already saved click", () => {
  const click = preference("15", "16", "15/16/16");
  click.size.resume(16);
  expect(click.writes).toEqual([]);
  const reversal = preference("15", "15", "15/16/15");
  reversal.size.resume(16);
  expect(reversal.writes).toEqual([15]);
});

it("keeps a newer local or remote edit ahead of stale writes and startup data", async () => {
  const current = preference("16", "18", "15/16/18");
  current.size.step(1);
  current.size.resume(15);
  expect(current.writes).toEqual([19]);
  current.size.step(1);
  current.size.adopt("14");
  current.requests[0].resolve();
  await Promise.resolve();
  expect(current.rendered.at(-1)).toBe(14);
  expect(current.writes).toEqual([19]);
  expect(current.size.leave()).toBe("");
});

it("keeps failed saves local and retries the last value only on exit", async () => {
  const { size, requests, writes } = preference();
  size.step(-1);
  requests[0].reject(new Error("Offline"));
  await Promise.resolve();
  expect(writes).toEqual([14]);
  expect(size.leave()).toBe("15/15/14");
  expect(size.leave()).toBe("");
  expect(writes).toEqual([14, 14]);
});

it("rejects malformed recovery data and clamps user adjustments at both ends", () => {
  for (const marker of ["15/16/18/20", "15/x/18", "15/16/23", "15/16/1e1"]) {
    expect(preference("15", "18", marker).rendered).toEqual([15]);
  }
  expect(preference("11", "30").rendered).toEqual([14]);
  const small = preference("12"), large = preference("22");
  expect(small.size.step(-1)).toBe(12);
  expect(large.size.step(1)).toBe(22);
  expect(small.writes.concat(large.writes)).toEqual([]);
});
