import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { bindWorkspaceDivider } from "./WebUiDivider.js";

describe("workspace divider", () => {
  for (const finish of ["pointerup", "pointercancel", "lostpointercapture"]) {
    it("preserves the grip and commits once on " + finish, () => {
      const listeners = new Map<string, (event: PointerEvent) => void>();
      const classes = new Set<string>();
      const classList = {
        add: (key: string) => classes.add(key),
        remove: (key: string) => classes.delete(key),
      };
      let capture: number | undefined;
      let commits = 0;
      const positions: number[] = [];
      const style = new Map<string, string>();
      const handle = {
        classList,
        style: { setProperty: (key: string, value: string) => style.set(key, value) },
        addEventListener: (name: string, fn: (event: PointerEvent) => void) =>
          listeners.set(name, fn),
        getBoundingClientRect: () => ({ left: 100, width: 12 }),
        setPointerCapture: (id: number) => {
          capture = id;
        },
        hasPointerCapture: (id: number) => capture === id,
        releasePointerCapture: () => {
          capture = undefined;
        },
      } as unknown as HTMLElement;
      const send = (name: string, props: Partial<PointerEvent> = {}) =>
        listeners.get(name)!({
          button: 0,
          pointerId: 1,
          isPrimary: true,
          clientX: 102,
          offsetY: 20,
          preventDefault() {},
          ...props,
        } as PointerEvent);
      bindWorkspaceDivider(
        handle,
        { classList } as unknown as HTMLElement,
        "resizing",
        x => {
          positions.push(x);
        },
        () => commits++,
      );
      send("pointerdown", { button: 2 });
      send("pointerdown", { isPrimary: false });
      expect(capture).toBeUndefined();
      send("pointerdown");
      expect(capture).toBe(1);
      expect(classes.size).toBe(2);
      send("pointermove", { pointerId: 2, clientX: 200 });
      send("pointerup", { pointerId: 2 });
      send("pointermove", { clientX: 112, offsetY: 30.7 });
      expect(positions).toEqual([116]);
      expect(style.get("--divider-y")).toBe("31px");
      if (finish === "lostpointercapture") capture = undefined;
      send(finish);
      send("lostpointercapture");
      send("pointermove");
      expect(positions).toEqual([116]);
      expect(classes.size).toBe(0);
      expect(capture).toBeUndefined();
      expect(commits).toBe(1);
    });
  }

  it("aborts drag without committing when move returns false", () => {
    const listeners = new Map<string, (event: PointerEvent) => void>();
    const classes = new Set<string>();
    const classList = {
      add: (key: string) => classes.add(key),
      remove: (key: string) => classes.delete(key),
    };
    let capture: number | undefined;
    let commits = 0;
    const handle = {
      classList,
      style: { setProperty: () => {} },
      removeAttribute: () => {},
      addEventListener: (name: string, fn: (event: PointerEvent) => void) =>
        listeners.set(name, fn),
      getBoundingClientRect: () => ({ left: 100, width: 12 }),
      setPointerCapture: (id: number) => {
        capture = id;
      },
      hasPointerCapture: (id: number) => capture === id,
      releasePointerCapture: () => {
        capture = undefined;
      },
    } as unknown as HTMLElement;
    const send = (name: string, props: Partial<PointerEvent> = {}) =>
      listeners.get(name)!({
        button: 0,
        pointerId: 1,
        isPrimary: true,
        clientX: 106,
        offsetY: 20,
        preventDefault() {},
        ...props,
      } as PointerEvent);
    bindWorkspaceDivider(
      handle,
      { classList } as unknown as HTMLElement,
      "resizing",
      x => (x < 60 ? false : undefined),
      () => commits++,
    );
    send("pointerdown");
    expect(capture).toBe(1);
    send("pointermove", { clientX: 50 });
    expect(capture).toBeUndefined();
    expect(classes.size).toBe(0);
    send("pointerup");
    expect(commits).toBe(0);
  });
});
