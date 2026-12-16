import { expect, test } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { previewDocument } from "../packages/cli/src/commands/preview.js";

const patch =
  "diff --git a/one.txt b/one.txt\n--- a/one.txt\n+++ b/one.txt\n@@ -1 +1 @@\n-old\n+新\n";
const sample = {
  base: "a".repeat(40),
  head: "b".repeat(40),
  changes: [
    { file: "one.txt", patch },
    { file: "two.txt", patch: patch.replaceAll("one.txt", "two.txt") },
    { file: "binary.dat", patch: null },
  ],
  html: '<p>Candidate</p><img src="https://example.invalid/asset">'
    + "<script>document.body.textContent='executed'</script>",
};

for (
  const [locale, label] of [["zh-CN", "导出补丁"], ["zh-TW", "匯出修補檔"], ["en", "Export patch"]]
) {
  test("offline stage review and exact selective export · " + locale, async ({ page }, info) => {
    const path = info.outputPath("report.html");
    writeFileSync(path, previewDocument(sample, 1, locale));
    const network: string[] = [];
    await page.route(/^https?:/, route => {
      network.push(route.request().url());
      return route.abort();
    });
    await page.goto(pathToFileURL(path).href);
    await expect(page.frameLocator("iframe").locator("p")).toHaveText("Candidate");
    const button = page.getByRole("button", { name: label });
    await expect(button).toBeDisabled();
    await expect(page.getByRole("checkbox", { name: /binary\.dat/ })).toBeDisabled();
    for (const width of [360, 768, 1280]) {
      await page.setViewportSize({ width, height: 720 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
    }
    const first = page.getByRole("checkbox", { name: /one\.txt/ });
    await first.focus();
    await page.keyboard.press("Space");
    const saving = page.waitForEvent("download");
    await button.click();
    const download = await saving;
    expect(readFileSync(await download.path(), "utf8")).toBe(patch);
    await first.uncheck();
    await expect(button).toBeDisabled();
    expect(network).toEqual([]);
  });
}
