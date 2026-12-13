import { runInNewContext } from "node:vm";
import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { projectPathKey } from "../workspace-protocol/ProjectHandoff.js";
import {
  createNavigationRows,
  createSessionButton,
  projectFolderHints,
} from "./WebUiNavigationRows.js";

describe("live navigation rows", () => {
  it("preserves distinct Unix directories and recognizes equivalent Windows paths", () => {
    expect(projectPathKey("/src/Web")).not.toBe(projectPathKey("/src/web"));
    expect(projectPathKey("C:\\Projects\\COBUN")).toBe("c:/projects/cobun");
    expect(projectPathKey("\\\\Server\\Repo")).toBe("//server/repo");
  });

  it("only shows directory context where equal folder names need it", () => {
    const paths = ["/Work/current/CoBun", "/Archive/current/CoBun", "/Docs", "C:\\Code\\CoBun"];
    const hints = projectFolderHints(
      paths.map(path => ({ path, name: path === "/Docs" ? "Docs" : "CoBun" })),
    );
    expect([...hints.values()]).toEqual(["Work/current", "Archive/current", "Code"]);
    expect(hints.has("/Docs")).toBe(false);
  });

  it("keeps the full title and current state accessible on single-line session buttons", () => {
    const createButton = runInNewContext(`(${createSessionButton.toString()})`, {
      document: {
        createElement: () => {
          const attrs = new Map<string, string>();
          return {
            dataset: {},
            setAttribute: attrs.set.bind(attrs),
            getAttribute: (key: string) => attrs.get(key) ?? null,
            append() {},
          };
        },
      },
    }) as typeof createSessionButton;
    const title = "整理本周讨论过的设计细节和需要调整的地方";
    const button = createButton({ id: "one", active: true }, false, title, "最近会话", "刚刚");
    expect(button.dataset.sidebarTip).toBe(title);
    expect(button.getAttribute("aria-label")).toBe("最近会话: " + title);
    expect(button.getAttribute("aria-current")).toBe("page");
    expect(button.dataset.sessionId).toBe("one");
    const standalone = createButton({ id: "two" }, true, title, "最近会话", "刚刚");
    expect(standalone.dataset.projectSessionId).toBe("two");
    expect(standalone.getAttribute("aria-current")).toBeNull();
  });

  it("reuses controls during a status refresh and moves matching rows when their order changes", () => {
    interface TestRow {
      id: string;
      dataset: Record<string, string>;
      remove(): void;
      replaceWith(next: TestRow): void;
    }
    const children: TestRow[] = [];
    function row(id: string): TestRow {
      return {
        id,
        dataset: {} as Record<string, string>,
        remove() {
          children.splice(children.indexOf(this), 1);
        },
        replaceWith(next: TestRow) {
          children[children.indexOf(this)] = next;
        },
      };
    }
    const container = {
      children,
      contains: () => false,
      insertBefore(item: TestRow, before: TestRow | null) {
        if (children.includes(item)) item.remove();
        children.splice(before ? children.indexOf(before) : children.length, 0, item);
      },
    };
    const reconcile = runInNewContext(`(${createNavigationRows.toString()})()`, {
      document: { activeElement: null },
    }) as ReturnType<typeof createNavigationRows>;
    function update(items: string[], suffix = "") {
      reconcile(
        container as unknown as HTMLElement,
        items,
        id => id,
        id => [id, suffix],
        id => row(id) as unknown as HTMLElement,
      );
    }
    update(["a", "b"]);
    const [a, b] = children;
    update(["b", "a"]);
    expect(children[0]).toBe(b);
    expect(children[1]).toBe(a);
    update(["a"]);
    expect(children).toEqual([a]);
    a.dataset.editing = "true";
    update(["a"], "updated while editing");
    expect(children[0]).toBe(a);
    delete a.dataset.editing;
    update(["a"], "renamed");
    expect(children[0]).not.toBe(a);
  });
});
