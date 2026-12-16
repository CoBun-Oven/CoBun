import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";

const source = readFileSync("native/cobun-browser/Targets.js", "utf8");
const diagnosticsSource = readFileSync("native/cobun-browser/Diagnostics.js", "utf8");
interface Surface {
  cobunObserve(options?: { query?: string; offset?: number; limit?: number }): {
    nextOffset?: number;
    truncated?: number;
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
  cobunRead(offset?: number, maxChars?: number, query?: string): {
    text: string;
    truncated: boolean;
    offset: number;
    totalLength: number;
    matchOffset?: number | null;
    nextSearchOffset?: number;
  };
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

test("chat can continue a long paragraph and reads the clean page address without editable drafts", async ({ page }) => {
  const paragraph = "0123456789".repeat(350) + " END";
  await page.route(
    "https://cobun.example/**",
    route =>
      route.fulfill({
        contentType: "text/html",
        body: "<main><p>" + paragraph
          + '</p><div contenteditable="true">Unsent editor draft</div></main>',
      }),
  );
  await page.goto("https://cobun.example/guide?q=private#position");
  await page.addScriptTag({ content: source });
  const chunks = await page.evaluate(() => {
    const reader = (window as unknown as Surface).cobunRead;
    return [reader(0, 2000), reader(2000, 2000)];
  });
  expect(chunks[0]).toMatchObject({ url: "https://cobun.example/guide", truncated: true });
  expect(chunks[1].truncated).toBe(false);
  expect(chunks.map(chunk => chunk.text).join("")).toBe(paragraph);
});

test("paginates rendered text consistently and waits across the whole page", async ({ page }) => {
  const paragraph = "0123456789".repeat(1350);
  await page.setContent(
    "<header>Outside article</header><main><p>" + paragraph
      + '</p><div id="host"><b slot="shown">chapter</b><i>not projected</i></div>'
      + '<div id="pending">Loading</div><div hidden>hidden text</div></main>',
  );
  await page.evaluate(() => {
    document.querySelector("#host")!.attachShadow({ mode: "open" }).innerHTML =
      'Final <slot name="shown"></slot>';
  });
  await page.addScriptTag({ content: source });
  const expected = paragraph + " Final chapter Loading";
  const parts = await page.evaluate(() => {
    const browser = window as unknown as Surface;
    return [0, 6000, 12000].map(offset => browser.cobunRead(offset, 6000));
  });
  expect(parts.map(part => part.text).join("")).toBe(expected);
  for (const part of parts) expect(part).toMatchObject({ totalLength: expected.length });
  const wait = (options: { text?: string; gone?: string }) =>
    page.evaluate(
      options => (window as unknown as Surface).cobunWait({ ...options, timeoutMs: 500 }),
      options,
    );
  expect(await wait({ text: "final chapter" })).toMatchObject({ matched: true });
  expect(await wait({ text: "Outside article" })).toMatchObject({ matched: true });
  expect(await wait({ gone: "Loading" })).toMatchObject({ matched: false, reason: "timeout" });
  expect(await wait({ text: "Outside article", gone: "Loading" })).toMatchObject({
    matched: false,
  });
  await page.locator("#pending").evaluate(node => node.remove());
  expect(await wait({ text: "final chapter", gone: "Loading" })).toMatchObject({ matched: true });
});

test("reports a timeout when visible text keeps changing", async ({ page }) => {
  await page.setContent("<p>Updating</p>");
  await page.addScriptTag({ content: source });
  const result = await page.evaluate(async () => {
    const shadow = document.querySelector("p")!.attachShadow({ mode: "open" });
    const text = document.createTextNode("Updating");
    shadow.append(text);
    const timer = setInterval(() => {
      text.nodeValue += ".";
    }, 50);
    try {
      return await (window as unknown as Surface).cobunWait({ timeoutMs: 600 });
    } finally {
      clearInterval(timer);
    }
  });
  expect(result).toMatchObject({ matched: false, reason: "timeout" });
  expect(await page.evaluate(() => (window as unknown as Surface).cobunWait()))
    .toMatchObject({ matched: true, reason: "settled" });
});

test("observes only reachable controls throughout long documents and respects readonly fields", async ({ page }) => {
  await page.route("https://cobun.example/**", route => route.fulfill({
    contentType: "text/html",
    body: "<main>" + "<span></span>".repeat(3000)
      + '<button style="pointer-events:none">Unavailable</button><input aria-label="Fixed" readonly value="original">'
      + '<div style="position:relative;width:340px"><iframe srcdoc="<button>Frame action</button>" style="border:12px solid black;transform:scale(.8);transform-origin:top left"></iframe>'
      + '<div id="cover" style="position:absolute;inset:0;background:white"></div></div><button>Continue</button></main>',
  }));
  await page.goto("https://cobun.example/controls");
  await page.addScriptTag({ content: source });
  const observe = () => page.evaluate(() => (window as unknown as Surface).cobunObserve());
  const result = await observe();
  expect(result.controls.map(item => item.label)).toEqual(["Fixed", "Continue"]);
  expect(
    await page.evaluate(
      id => (window as unknown as Surface).cobunType(id, "changed"),
      result.controls[0]!.id,
    ),
  ).toBe(false);
  await expect(page.getByRole("textbox")).toHaveValue("original");
  await page.locator("#cover").evaluate(node => node.remove());
  expect((await observe()).controls.map(item => item.label)).toContain("Frame action");
});

test("routes Enter to the focused form control and honors cancelled keyboard events", async ({ page }) => {
  await page.setContent(
    '<form><textarea></textarea><input type="checkbox"><button>Send</button></form>',
  );
  await page.addScriptTag({ content: source });
  const result = await page.evaluate(() => {
    const api = window as unknown as Surface;
    const form = document.querySelector("form")!;
    const editor = document.querySelector("textarea")!;
    const checkbox = document.querySelector("input")!;
    let submits = 0;
    form.onsubmit = event => {
      event.preventDefault();
      submits++;
    };
    editor.focus();
    api.cobunPressKey("Enter");
    checkbox.focus();
    api.cobunPressKey("Space");
    const checked = checkbox.checked;
    checkbox.addEventListener("keydown", event => event.preventDefault(), { once: true });
    api.cobunPressKey("Space");
    return { submits, text: editor.value, checked, afterCancel: checkbox.checked };
  });
  expect(result).toEqual({ submits: 0, text: "\n", checked: true, afterCancel: true });
});

test("an observation expires when a form value or switch changes", async ({ page }) => {
  await page.route(
    "https://cobun.example/**",
    route =>
      route.fulfill({
        contentType: "text/html",
        body: '<label><input type="checkbox">Alerts</label><input aria-label="Notes">',
      }),
  );
  await page.goto("https://cobun.example/form");
  await page.addScriptTag({ content: source });
  const result = await page.evaluate(() => {
    const api = window as unknown as Surface;
    const checkbox = document.querySelector("input")!;
    const text = document.querySelectorAll("input")[1]!;
    const checkboxId = api.cobunObserve().controls.find(c => c.label === "Alerts")!.id;
    checkbox.checked = true;
    const click = api.cobunClick(checkboxId);
    text.value = "x".repeat(100);
    const textId = api.cobunObserve().controls.find(c => c.label === "Notes")!.id;
    text.value += " user edit";
    const typed = api.cobunType(textId, "replacement");
    return {
      click,
      checked: checkbox.checked,
      typed,
      preserved: text.value.endsWith(" user edit"),
    };
  });
  expect(result).toEqual({ click: false, checked: true, typed: false, preserved: true });
});

test("a native capture detects shifted annotations and retires their IDs", async ({ page }) => {
  await page.route(
    "https://cobun.example/**",
    route => route.fulfill({ contentType: "text/html", body: "<button>Save draft</button>" }),
  );
  await page.goto("https://cobun.example/snapshot");
  await page.addScriptTag({ content: source });
  const result = await page.evaluate(() => {
    const api = window as unknown as Surface & { cobunFinishAnnotations: () => boolean };
    const first = api.cobunAnnotate(true).annotations![0]!;
    document.querySelector("button")!.style.marginLeft = "80px";
    const stable = api.cobunFinishAnnotations();
    const oldAction = api.cobunClick(first.id);
    const second = api.cobunAnnotate(true).annotations![0]!;
    return [stable, oldAction, api.cobunFinishAnnotations(), api.cobunClick(second.id)];
  });
  expect(result).toEqual([false, false, true, "Save draft"]);
});

test("form entry preserves existing values and rich text when a requested edit cannot be applied", async ({ page }) => {
  await page.route("https://cobun.example/**", route => route.fulfill({
    contentType: "text/html",
    body:
      '<input type="number" aria-label="Count" value="3"><input aria-label="Code" maxlength="4" value="123">'
      + '<select aria-label="Names" multiple><option value="same" selected>One</option><option value="same">Two</option></select>'
      + '<div aria-label="Editor" contenteditable><strong>Draft</strong></div>',
  }));
  await page.goto("https://cobun.example/form");
  await page.addScriptTag({ content: source });
  const data = await page.evaluate(() => {
    const api = window as unknown as Surface;
    const type = (name: string, value: string, clear = true) =>
      api.cobunType(api.cobunObserve().controls.find(item => item.label === name)!.id, value, {
        clear,
      });
    const number = type("Count", "abc");
    const code = type("Code", "45", false);
    const ambiguous = type("Names", "same");
    const second = type("Names", "Two", false);
    const edited = type("Editor", " more", false);
    return {
      number,
      code,
      ambiguous,
      second,
      edited,
      values: Array.from(document.querySelectorAll("input"), el => el.value),
      selected: Array.from(document.querySelector("select")!.selectedOptions, opt => opt.label),
      html: document.querySelector("[contenteditable]")!.innerHTML,
    };
  });
  expect(data).toEqual({
    number: false,
    code: false,
    ambiguous: false,
    second: "Names",
    edited: "Editor",
    values: ["3", "123"],
    selected: ["One", "Two"],
    html: "<strong>Draft</strong> more",
  });
});

test("scrolls the primary reading pane in app layouts and reports the new position immediately", async ({ page }) => {
  await page.setContent(`<style>
    html,body {height:100%; margin:0; overflow:hidden}
    body {display:flex} nav, .reader {height:90vh; overflow-y:auto; scroll-behavior:smooth}
    nav {width:20%} main {width:80%}
    </style><nav><div style="height:4000px">Topics</div></nav>
    <main><section class="reader"><h1>Article</h1><div style="height:3200px"></div>End</section></main>`);
  await page.addScriptTag({ content: source });
  const results = await page.evaluate(() => {
    const api = window as unknown as Surface;
    const down = api.cobunScroll("down", 450);
    const end = api.cobunScroll("bottom");
    const start = api.cobunScroll("top");
    return { down, end, start, sidebar: document.querySelector("nav")!.scrollTop };
  });
  expect(results.down).toMatchObject({ y: 450, atBottom: false });
  expect(results.end).toMatchObject({ atBottom: true });
  expect(results.start).toMatchObject({ y: 0, atTop: true });
  expect(results.sidebar).toBe(0);
});

test("typing issues fresh submit handles only for the edited form", async ({ page }) => {
  await page.route(
    "https://cobun.example/**",
    route =>
      route.fulfill({
        contentType: "text/html",
        body:
          '<form id="entry"><label>Batch<input></label><button>Save</button><button disabled>Unavailable</button></form><form><button>Other form</button></form>',
      }),
  );
  await page.goto("https://cobun.example/form");
  await page.addScriptTag({ content: source });
  const result = await page.evaluate(() => {
    const api = window as unknown as Omit<Surface, "cobunType"> & {
      cobunType(
        id: string,
        text: string,
        opts: { includeSubmitControls: true },
      ): { submitControls: { id: string; label: string }[] };
    };
    const form = document.querySelector("form")!;
    let saves = 0;
    form.onsubmit = e => {
      e.preventDefault();
      saves++;
    };
    function edit() {
      const controls = api.cobunObserve().controls;
      const old = controls.find(c => c.label === "Save")!.id;
      const input = controls.find(c => c.label === "Batch")!.id;
      const fresh =
        api.cobunType(input, "batch-code", { includeSubmitControls: true }).submitControls;
      return { old, fresh };
    }
    const first = edit();
    const oldClick = api.cobunClick(first.old);
    const second = edit();
    document.querySelector("input")!.value = "user edit";
    const staleClick = api.cobunClick(second.fresh[0]!.id);
    const next = edit();
    form.action = "/other";
    const redirected = api.cobunClick(next.fresh[0]!.id);
    const last = edit();
    const clicked = api.cobunClick(last.fresh[0]!.id);
    return {
      labels: first.fresh.map(x => x.label),
      oldClick,
      staleClick,
      redirected,
      clicked,
      saves,
    };
  });
  expect(result).toEqual({
    labels: ["Save"],
    oldClick: false,
    staleClick: false,
    redirected: false,
    clicked: "Save",
    saves: 1,
  });
});

test("reads sibling articles and finds literal evidence across inline markup", async ({ page }) => {
  await page.setContent(
    "<article>First offer <b>£</b><span>17</span>.90</article><article>"
      + "<span>pad </span>".repeat(800)
      + "<p>检查<span>条目</span> <strong>A+(B)</strong> costs <span>£</span>51.77</p>"
      + "<p>Second a+(b) costs £22.10</p><textarea>Private note</textarea></article>",
  );
  await page.addScriptTag({ content: source });
  const result = await page.evaluate(async () => {
    const api = window as unknown as Surface;
    const full = api.cobunRead(0, 6000);
    const hit = api.cobunRead(0, 200, "目 a+(b)");
    const first = api.cobunRead(0, 200, "A+(B)");
    const next = api.cobunRead(first.nextSearchOffset, 200, "A+(B)");
    const missing = api.cobunRead(0, 200, "Private note");
    const wait = await api.cobunWait({ text: "£51.77", timeoutMs: 500 });
    return { full, hit, first, next, missing, wait };
  });
  expect(result.full.text).toContain("First offer £17.90");
  expect(result.full.text).toContain("检查条目 A+(B) costs £51.77 Second a+(b) costs £22.10");
  expect(result.hit.matchOffset).toBe(result.full.text.indexOf("目 A+(B)"));
  expect(result.hit.text).toBe(result.full.text.slice(result.hit.offset, result.hit.offset + 200));
  expect(result.first.matchOffset).toBe(result.full.text.indexOf("A+(B)"));
  expect(result.next.matchOffset).toBe(result.full.text.indexOf("a+(b)"));
  expect(result.missing).toMatchObject({ text: "", matchOffset: null, truncated: false });
  expect(result.wait.matched).toBe(true);
  await page.evaluate(() => {
    document.body.innerHTML =
      "<details><summary>Info</summary><article>Collapsed text</article></details>"
      + "<p>Public list</p>";
  });
  const visible = await page.evaluate(() => (window as unknown as Surface).cobunRead().text);
  expect(visible).toContain("Public list");
  expect(visible).not.toContain("Collapsed text");
});

test("filters and pages dense control lists before assigning one-use IDs", async ({ page }) => {
  await page.route(
    "https://cobun.example/**",
    route =>
      route.fulfill({
        contentType: "text/html",
        body: '<main style="display:grid;grid-template-columns:repeat(10,1fr)">'
          + Array.from(
            { length: 72 },
            (_, i) =>
              '<button onclick="this.dataset.clicked=1">Item ' + String(i + 1).padStart(2, "0")
              + "</button>",
          ).join("")
          + "<button hidden>Item private</button></main>",
      }),
  );
  await page.goto("https://cobun.example/list");
  await page.addScriptTag({ content: source });
  const data = await page.evaluate(() => {
    const api = window as unknown as Surface;
    const first = api.cobunObserve();
    const last = api.cobunObserve({ offset: first.nextOffset });
    const stale = api.cobunClick(first.controls[0]!.id);
    const filtered = api.cobunObserve({ query: "ITEM 6", limit: 3 });
    const more = api.cobunObserve({ query: "ITEM 6", offset: filtered.nextOffset, limit: 3 });
    const clicked = api.cobunClick(more.controls[0]!.id);
    return { first, last, stale, filtered, more, clicked };
  });
  expect(data.first.nextOffset).toBe(48);
  expect(data.last.controls).toHaveLength(24);
  expect(data.last.controls[0]?.label).toBe("Item 49");
  expect(data.stale).toBe(false);
  expect(data.filtered).toMatchObject({ nextOffset: 3, truncated: 7 });
  expect(data.more.controls.map(c => c.label)).toEqual(["Item 63", "Item 64", "Item 65"]);
  expect(data.clicked).toBe("Item 63");
});

test("layout audit detects a mobile-only overflow and overlay without exporting page data", async ({ page }) => {
  await page.setContent(`<style>body{margin:0}button{width:200px;height:40px}
 @media(max-width:500px){button{width:580px}aside{position:fixed;inset:0;background:white}}</style>
 <button>private</button><aside></aside><input type="password" value="secret">`);
  await page.addScriptTag({ content: source });
  for (const width of [1080, 768, 390, 1080]) {
    await page.setViewportSize({ width, height: 720 });
    const result = await page.evaluate(() =>
      (window as unknown as { cobunLayout: () => Record<string, number> }).cobunLayout()
    );
    expect(result).toMatchObject({
      width,
      sampled: 1,
      clipped: width === 390 ? 1 : 0,
      covered: width === 390 ? 1 : 0,
      overflowX: width === 390 ? 190 : 0,
    });
    expect(JSON.stringify(result)).not.toMatch(/private|secret/);
  }
});
