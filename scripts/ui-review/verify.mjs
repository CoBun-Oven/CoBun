import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { webkit } from "@playwright/test";

const remoteSafari = process.argv.includes("--runner-safari");
const url = "http://127.0.0.1:8765/";
async function verify(evaluate) {
  async function ready(expression) {
    for (let i = 0; i < 100; i++) {
      if (await evaluate(expression)) return;
      await wait(100);
    }
    throw Error("Preview check failed: " + expression);
  }
  const click = selector =>
    evaluate("document.querySelector(" + JSON.stringify(selector) + ").click()");
  await ready("document.querySelectorAll('figure').length===3");
  for (const theme of ["light", "dark"]) {
    await click("#" + theme);
    const scene = theme === "light" ? ".day" : ".night";
    await ready(
      "document.querySelector('.bakery').getBoundingClientRect().width > 0 && getComputedStyle(document.querySelector('.bakery "
        + scene + "')).display !== 'none'",
    );
    for (const page of ["chat", "models", "tools", "settings", "task"]) {
      await click("[data-page=" + page + "]");
      await ready(
        "Array.from(document.querySelectorAll('figure img')).every(i=>i.complete && i.naturalWidth===1200 && i.naturalHeight===780) && document.querySelectorAll('figure img').length===3",
      );
      await ready(
        "document.documentElement.dataset.theme==='" + theme
          + "' && document.querySelector('#notice').hidden",
      );
    }
  }
  await click(".frame");
  await ready(
    "document.querySelector('dialog').open && document.querySelector('#detail').naturalWidth>0",
  );
  await click("#switcher button:last-child");
  await ready("document.querySelector('#detail').alt.includes('Linux')");
  await click("#zoom");
  await ready(
    "document.querySelector('#canvas').scrollWidth>document.querySelector('#canvas').clientWidth",
  );
  await click("#exit");
  await click("[data-page=motion]");
  await ready(
    "document.querySelectorAll('video').length===3 && Array.from(document.querySelectorAll('video')).every(v=>v.videoWidth===1200 && v.duration>1)",
  );
  await click("[data-page=task]");
}
if (remoteSafari) {
  assert.equal(process.env.GITHUB_ACTIONS, "true");
  const { startSafariWebDriver } = await import(
    "../../packages/cli/src/runtime/browser/SafariWebDriver.ts"
  );
  const safari = await startSafariWebDriver();
  try {
    await safari.command("POST", "/url", { url });
    await verify(code =>
      safari.command("POST", "/execute/sync", { script: "return " + code, args: [] })
    );
  } finally {
    await safari.close();
  }
} else {
  const browser = await webkit.launch({ headless: true });
  try {
    const errors = [];
    const page = await browser.newPage({ viewport: { width: 1440, height: 820 } });
    page.on("pageerror", e => errors.push(e.message));
    await page.goto(process.env.REVIEW_URL ?? url);
    await verify(code => page.evaluate(code));
    await page.locator("#light").click();
    await page.locator("[data-page=tools]").click();
    await page.screenshot({ path: "output/gallery.png" });
    await page.locator("#magnify").click();
    await page.locator(".frame").first().hover();
    assert.equal(await page.locator(".inspect .frame img").count(), 3);
    await page.keyboard.press("Escape");
    await page.locator(".frame").first().click();
    await page.keyboard.press("ArrowRight");
    assert.match(await page.locator("#detail").getAttribute("alt"), /Windows/);
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 375, height: 812 });
    await verify(code => page.evaluate(code));
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert(await page.locator("nav").evaluate(nav => nav.scrollWidth <= nav.clientWidth));
    await page.screenshot({ path: "output/phone.png" });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
console.log("Verified 30 images, three videos, theme switching and image viewer");
