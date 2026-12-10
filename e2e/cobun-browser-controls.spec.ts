import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";

const source = readFileSync("native/cobun-browser/Targets.js", "utf8");
const diagnosticsSource = readFileSync("native/cobun-browser/Diagnostics.js", "utf8");
interface Surface {
  cobunObserve(): {
    controls: {
      id: string;
      label: string;
      role: string;
      href?: string;
      checked?: boolean;
      value?: string;
    }[];
  };
  cobunClick(id: string): string | false;
  cobunType(
    id: string,
    text: string,
    options?: { clear?: boolean; submit?: boolean },
  ): string | false;
  cobunScroll(direction?: string, amount?: number): { y: number; height: number; atTop: boolean };
  cobunRead(offset?: number, maxChars?: number): { text: string; truncated: boolean };
  cobunWait(options?: { text?: string; gone?: string; timeoutMs?: number }): Promise<{
    matched: boolean;
    reason: string;
  }>;
  cobunAnnotate(show?: boolean): {
    active: boolean;
    count?: number;
    annotations?: Array<{ index: number; id: string; role: string; label: string }>;
  };
  cobunPressKey(
    key: string,
    modifiers?: { shift?: boolean },
  ): { ok: boolean; key: string; target: string } | false;
  cobunStartPicker(): boolean;
  cobunStopPicker(): boolean;
}
test("browser control IDs follow a visible element and expire on change or reuse", async ({ page }) => {
  await page.route("https://cobun.example/**", route => route.fulfill({
    contentType: "text/html",
    body:
      '<button id="read" onclick="this.textContent=\'Done\'">Read</button><button hidden>Hidden</button><div style="opacity:0"><button>Invisible</button></div><input value="private"><button disabled>Disabled</button>',
  }));
  await page.goto("https://cobun.example/notes");
  await page.addScriptTag({ content: source });
  const observed = () => page.evaluate(() => (window as unknown as Surface).cobunObserve());
  const click = (id: string) =>
    page.evaluate(id => (window as unknown as Surface).cobunClick(id), id);
  const first = await observed();
  expect(first.controls.map(c => c.label)).toEqual(["Read"]);
  await page.locator("#read").evaluate(el => {
    el.textContent = "Updated";
  });
  expect(await click(first.controls[0]!.id)).toBe(false);
  const next = await observed();
  expect(await click(next.controls[0]!.id)).toBe("Updated");
  await expect(page.getByRole("button", { name: "Done" })).toBeVisible();
  expect(await click(next.controls[0]!.id)).toBe(false);
  const previous = await observed();
  await page.evaluate(() => history.pushState({}, "", "/other"));
  expect(await click(previous.controls[0]!.id)).toBe(false);
});

test("recognizes named icon controls without reading forms or hidden labels", async ({ page }) => {
  await page.route(
    "https://cobun.example/**",
    route => route.fulfill({
      contentType: "text/html",
      body: `
    <span id="save">Save</span><span id="draft">draft</span>
    <button id="save-button" aria-labelledby="save draft" aria-label="Fallback">+</button>
    <a href="#next"><img alt="Next page" width="24" height="24"></a>
    <span hidden id="hidden-name">Private label</span>
    <textarea id="note">Private note</textarea>
    <button aria-labelledby="hidden-name note" title="Help"></button>
  `,
    }),
  );
  await page.goto("https://cobun.example/notes");
  await page.addScriptTag({ content: source });
  const observed = await page.evaluate(() => (window as unknown as Surface).cobunObserve());
  expect(observed.controls.map(control => control.label)).toEqual([
    "Save draft",
    "Next page",
    "Help",
  ]);
  await page.locator("#draft").evaluate(node => {
    node.textContent = "changes";
  });
  expect(
    await page.evaluate(
      id => (window as unknown as Surface).cobunClick(id),
      observed.controls[0]!.id,
    ),
  ).toBe(false);
});

test("supports Shadow DOM, form typing (excluding passwords), href hints, checkboxes, read, scroll, wait, and diagnostics", async ({ page }) => {
  await page.route("https://cobun.example/**", route => {
    if (route.request().url().includes("/api/fail")) {
      return route.fulfill({ status: 500, body: "Internal error" });
    }
    return route.fulfill({
      contentType: "text/html",
      body: `
        <main>
          <h1>CoBun AI Browser Test</h1>
          <label for="search-box">Search</label>
          <input id="search-box" type="text" placeholder="Type here" />
          <label for="pwd-box">Password</label>
          <input id="pwd-box" type="password" value="super-secret" />
          <label><input id="opt-in" type="checkbox" checked /> Enable alerts</label>
          <a href="/settings?token=secret#hash">Settings</a>
          <div id="shadow-host"></div>
          <div style="height: 1600px">Tall spacer</div>
        </main>
        <script>
          const host = document.getElementById("shadow-host");
          const shadow = host.attachShadow({ mode: "open" });
          shadow.innerHTML = '<p>Shadow content text</p><button id="shadow-btn">Shadow Action</button>';
          shadow.getElementById("shadow-btn").addEventListener("click", () => {
            const note = document.createElement("p");
            note.textContent = "Shadow clicked!";
            document.querySelector("main").appendChild(note);
          });
        </script>
      `,
    });
  });

  await page.addInitScript({
    content: `
      window.__diagEvents = [];
      window.webkit = {
        messageHandlers: {
          cobunBrowserDiagnostics: {
            postMessage: (msg) => window.__diagEvents.push(msg),
          },
        },
      };
    `,
  });
  await page.addInitScript({ content: diagnosticsSource });
  await page.goto("https://cobun.example/app");
  await page.addScriptTag({ content: source });

  const obs = await page.evaluate(() => (window as unknown as Surface).cobunObserve());
  const labels = obs.controls.map(c => c.label);
  expect(labels).toContain("Search");
  expect(labels).toContain("Enable alerts");
  expect(labels).toContain("Settings");
  expect(labels).toContain("Shadow Action");
  expect(labels).not.toContain("Password");

  const settingsLink = obs.controls.find(c => c.label === "Settings");
  expect(settingsLink?.href).toBe("/settings");

  const checkbox = obs.controls.find(c => c.label === "Enable alerts");
  expect(checkbox?.checked).toBe(true);

  const search = obs.controls.find(c => c.label === "Search")!;
  const typed = await page.evaluate(
    id => (window as unknown as Surface).cobunType(id, "hello world"),
    search.id,
  );
  expect(typed).toBe("Search");
  await expect(page.locator("#search-box")).toHaveValue("hello world");

  const obs2 = await page.evaluate(() => (window as unknown as Surface).cobunObserve());
  const shadowBtn = obs2.controls.find(c => c.label === "Shadow Action")!;
  const clicked = await page.evaluate(
    id => (window as unknown as Surface).cobunClick(id),
    shadowBtn.id,
  );
  expect(clicked).toBe("Shadow Action");

  const waited = await page.evaluate(() =>
    (window as unknown as Surface).cobunWait({ text: "Shadow clicked!", timeoutMs: 2000 })
  );
  expect(waited.matched).toBe(true);

  const read = await page.evaluate(() => (window as unknown as Surface).cobunRead(0, 4000));
  expect(read.text).toContain("CoBun AI Browser Test");
  expect(read.text).toContain("Shadow content text");
  expect(read.text).not.toContain("super-secret");

  const scrolled = await page.evaluate(() =>
    (window as unknown as Surface).cobunScroll("down", 500)
  );
  expect(scrolled.y).toBeGreaterThan(0);

  await page.evaluate(async () => {
    console.error("Demo error log");
    await fetch("/api/fail?secret=xyz");
  });
  const diag = await page.evaluate(
    () =>
      (window as unknown as {
        __diagEvents: Array<{ level: string; message: string; url?: string }>;
      }).__diagEvents,
  );
  expect(diag.some(e => e.level === "error" && e.message.includes("Demo error log"))).toBe(true);
  const net = diag.find(e => e.level === "network");
  expect(net?.url).toBe("https://cobun.example/api/fail");
  expect(net?.message).not.toContain("secret=xyz");
});

test("supports same-origin iframes, Set-of-Mark annotations, keyboard keys, and visual element picker", async ({ page }) => {
  await page.route("https://cobun.example/**", route => {
    const url = route.request().url();
    if (url.endsWith("/embed")) {
      return route.fulfill({
        contentType: "text/html",
        body:
          '<main><p>Inside same-origin frame</p><button id="frame-btn">Frame CTA</button></main>',
      });
    }
    return route.fulfill({
      contentType: "text/html",
      body: `
        <main>
          <button id="primary-cta" data-testid="hero-cta" style="padding: 10px 18px; border-radius: 8px;">Launch Preview</button>
          <input id="cmd-input" type="text" placeholder="Command" />
          <p id="key-log"></p>
          <iframe src="/embed" width="320" height="120" style="border: 0;"></iframe>
        </main>
        <script>
          document.getElementById("cmd-input").addEventListener("keydown", (e) => {
            document.getElementById("key-log").textContent = "KEY:" + e.key;
          });
        </script>
      `,
    });
  });

  await page.addInitScript({
    content: `
      window.__pickedEvents = [];
      window.webkit = {
        messageHandlers: {
          cobunBrowserPicker: {
            postMessage: (msg) => window.__pickedEvents.push(msg),
          },
        },
      };
    `,
  });
  await page.goto("https://cobun.example/workbench");
  await page.addScriptTag({ content: source });

  const obs = await page.evaluate(() => (window as unknown as Surface).cobunObserve());
  expect(obs.controls.map(c => c.label)).toContain("Launch Preview");
  expect(obs.controls.map(c => c.label)).toContain("Frame CTA");

  const read = await page.evaluate(() => (window as unknown as Surface).cobunRead(0, 4000));
  expect(read.text).toContain("Inside same-origin frame");

  const annotated = await page.evaluate(() => (window as unknown as Surface).cobunAnnotate(true));
  expect(annotated.active).toBe(true);
  expect(annotated.annotations?.length).toBeGreaterThanOrEqual(2);
  expect(annotated.annotations?.[0]?.index).toBe(1);
  const cleared = await page.evaluate(() => (window as unknown as Surface).cobunAnnotate(false));
  expect(cleared.active).toBe(false);

  await page.locator("#cmd-input").focus();
  const keyResult = await page.evaluate(() =>
    (window as unknown as Surface).cobunPressKey("Enter")
  );
  expect(keyResult).toEqual({ ok: true, key: "Enter", target: "input" });
  await expect(page.locator("#key-log")).toHaveText("KEY:Enter");

  await page.evaluate(() => (window as unknown as Surface).cobunStartPicker());
  await page.locator("#primary-cta").click();
  const picked = await page.evaluate(
    () =>
      (window as unknown as {
        __pickedEvents: Array<{
          kind: string;
          element?: { tag: string; id?: string; componentHint?: string; text?: string };
        }>;
      }).__pickedEvents,
  );
  expect(picked.length).toBe(1);
  expect(picked[0]?.kind).toBe("picked");
  expect(picked[0]?.element?.tag).toBe("button");
  expect(picked[0]?.element?.id).toBe("primary-cta");
  expect(picked[0]?.element?.componentHint).toBe("hero-cta");
  expect(picked[0]?.element?.text).toBe("Launch Preview");
  // Clean crop invariant: overlay host must be absent right after pick (until cobunFlashPicked runs).
  const overlayAfterPick = await page.evaluate(() =>
    Boolean(document.getElementById("__cobun_browser_overlay__"))
  );
  expect(overlayAfterPick).toBe(false);

  // Picking inside a same-origin iframe must also report the inner element.
  await page.evaluate(() => (window as unknown as Surface).cobunStartPicker());
  await page.frameLocator("iframe").locator("#frame-btn").click();
  const pickedAfterFrame = await page.evaluate(
    () =>
      (window as unknown as {
        __pickedEvents: Array<{
          kind: string;
          element?: { tag: string; id?: string; text?: string; point?: { x: number; y: number } };
        }>;
      }).__pickedEvents,
  );
  expect(pickedAfterFrame.length).toBe(2);
  expect(pickedAfterFrame[1]?.element?.id).toBe("frame-btn");
  expect(pickedAfterFrame[1]?.element?.text).toBe("Frame CTA");
  expect(pickedAfterFrame[1]?.element?.point?.x).toBeGreaterThan(0);
});

test("resolves React dev Fiber component and source location cleanly via Diagnostics.js", async ({ page }) => {
  await page.route("https://cobun.example/**", route =>
    route.fulfill({
      contentType: "text/html",
      body: `<main><button id="buy-btn">Upgrade</button></main>`,
    }));
  await page.addInitScript({
    content: `
      window.webkit = {
        messageHandlers: {
          cobunBrowserDiagnostics: { postMessage: () => {} },
        },
      };
    `,
  });
  await page.addInitScript({ content: diagnosticsSource });
  await page.goto("https://cobun.example/pricing");
  const info = await page.evaluate(() => {
    const btn = document.getElementById("buy-btn") as unknown as Record<string, unknown>;
    function PricingCard() {}
    btn.__reactFiber$test123 = {
      type: "button",
      _debugSource: { fileName: "src/components/PricingCard.tsx", lineNumber: 42, columnNumber: 7 },
      _debugOwner: { type: PricingCard },
    };
    const r = (document.getElementById("buy-btn")!).getBoundingClientRect();
    return (
      window as unknown as {
        __cobunInspectSourceAt: (x: number, y: number) => { component?: string; source?: string };
      }
    ).__cobunInspectSourceAt(r.left + r.width / 2, r.top + r.height / 2);
  });
  expect(info).toEqual({
    component: "PricingCard",
    source: "src/components/PricingCard.tsx:42:7",
  });
});
