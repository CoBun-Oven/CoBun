import { expect, test } from "./screenshot-fixture.js";
import { chatDirectory } from "../packages/cli/src/runtime/ChatWorkspace.js";
import { DEFAULT_CONFIG } from "../packages/config/src/defaults.js";
import { startCoBunWebUi, stopCoBunWebUi } from "../packages/cli/src/runtime/webui/WebUiServer.js";
import {
  toolApprovalCopy,
  WebUiApprovalBroker,
} from "../packages/cli/src/runtime/webui/WebUiApprovalBroker.js";

test("keeps media decisions clear and tool details optional", async ({ page }, info) => {
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => {
    if (m.type() === "error") errors.push(m.text());
  });
  const broker = new WebUiApprovalBroker();
  const handle = await startCoBunWebUi({
    cwd: process.cwd(),
    config: { ...structuredClone(DEFAULT_CONFIG), language: "zh" },
    port: 0,
    open: false,
    getPendingApproval: () => broker.getPending(),
    respondToApproval: d => broker.respond(d),
    loop: {
      getSessionId: () => "active",
      getHistory: () => [
        { id: "ask", role: "user", content: "给我画一张雪山吧" },
        {
          id: "tools",
          role: "assistant",
          content: [
            {
              type: "tool_call",
              toolCall: { id: "image", name: "generate_image", arguments: { path: "snow.png" } },
            },
            {
              type: "tool_call",
              toolCall: { id: "files", name: "glob", arguments: { pattern: "*.png" } },
            },
            {
              type: "tool_call",
              toolCall: { id: "video", name: "generate_video", arguments: { path: "snow.mp4" } },
            },
          ],
        },
        {
          id: "results",
          role: "tool",
          content: [
            {
              type: "tool_result",
              toolResult: {
                toolCallId: "image",
                name: "generate_image",
                isError: true,
                content:
                  "HTTP 504. Generation or saving unconfirmed. Check the provider before any paid retry.",
              },
            },
            {
              type: "tool_result",
              toolResult: { toolCallId: "files", name: "glob", isError: false, content: "ok" },
            },
          ],
        },
      ],
    },
  });
  try {
    const decision = broker.request({
      kind: "tool",
      toolCallId: "video",
      ...toolApprovalCopy(
        "zh",
        "generate_video",
        'Tool requested access to protected path "snow.mp4".',
        "snow.mp4",
      ),
    });
    await page.goto(handle.url);
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
    await expect(page.locator("#approvalTitle")).toHaveText("允许生成视频吗？");
    await expect(page.locator("#approvalReason")).toHaveText(
      "保存至受保护路径「snow.mp4」 · 可能产生费用",
    );
    await expect(page.locator("#turnStatus")).toBeHidden();
    await expect(page.locator("#approvalPreview")).toBeHidden();
    const request = page.locator('[data-tool-id="video"]');
    await expect(request).toHaveCount(1);
    await expect(request).toBeHidden();
    const image = page.locator('[data-tool-id="image"]');
    const files = page.locator('[data-tool-id="files"]');
    await expect(image.locator("summary")).toContainText("结果未确认");
    await expect(image.locator("pre")).toBeHidden();
    await expect(files.locator("summary")).toContainText("查找文件");
    await expect(files.locator(".tool-context")).toHaveText("*.png");
    await expect(files.locator(".tool-chevron")).toBeHidden();
    const aligned = async () => {
      await expect.poll(async () => page.evaluate(() => {
        const panel = document.querySelector("#approvalPanel")!.getBoundingClientRect();
        const input = document.querySelector("#composer")!.getBoundingClientRect();
        return Math.abs(panel.left - input.left) < 1 && Math.abs(panel.right - input.right) < 1
          && input.top - panel.bottom >= 15 && input.top - panel.bottom <= 19;
      })).toBe(true);
    };
    for (const width of [1380, 1100, 800, 390]) {
      await page.setViewportSize({ width, height: 740 });
      await page.emulateMedia({
        colorScheme: width === 390 ? "dark" : "light",
        reducedMotion: "reduce",
      });
      await page.locator("#jumpApproval").click();
      await expect(page.locator("#approveApprovalButton")).toBeInViewport();
      await expect(page.locator("#approvalPanel")).toBeFocused();
      await expect(page.locator("#approvalPanel").evaluate(n => n.scrollWidth <= n.clientWidth))
        .resolves.toBe(true);
      await aligned();
      if (width === 1380) {
        await page.locator("#tasksButton").click();
        await expect(page.locator("#workbench")).toBeVisible();
        await page.screenshot({ path: info.outputPath("approval.png") });
        await aligned();
        await page.locator("#tasksButton").click();
        await expect(page.locator("#workbench")).toBeHidden();
        await aligned();
      }
    }
    const prompt = page.locator("#prompt");
    await prompt.focus();
    await prompt.dispatchEvent("keydown", { key: "Enter", repeat: true });
    await prompt.dispatchEvent("keydown", { key: "Enter", isComposing: true });
    await expect(page.locator("#approvalPanel")).toBeVisible();
    // A shortcut from older messages must reveal the decision before it can approve.
    await page.setViewportSize({ width: 390, height: 338 });
    await page.locator("#messageScroll").evaluate(el => el.scrollTop = 0);
    await expect(page.locator("#approveApprovalButton")).not.toBeInViewport();
    await prompt.press("Enter");
    await expect(page.locator("#approvalTitle")).toBeInViewport();
    await expect(page.locator("#approveApprovalButton")).toBeInViewport();
    await expect(page.locator("#approvalPanel")).toBeFocused();
    expect(broker.getPending()?.kind).toBe("tool");
    await page.locator("#approvalPanel").press("Enter");
    await expect(page.locator("#approvalPanel")).toBeHidden();
    await page.setViewportSize({ width: 390, height: 740 });
    expect(await decision).toBe(true);
    await image.locator("summary").press("Enter");
    await expect(image.locator("pre")).toBeVisible();
    await expect(image.locator("pre")).toContainText("重复扣费");
    await expect(image.locator("pre")).toContainText("HTTP 504");

    await image.locator("summary").press("Space");
    await expect(image.locator("pre")).toBeHidden();
    await image.locator("summary").press("Enter");
    await image.getByRole("button", { name: "查看产物" }).press("Enter");
    await expect(page.locator(".toast").filter({ hasText: "暂无已保存的产物" })).toBeVisible();
    await expect(page.locator("#workbench")).toBeHidden();
    expect(errors).toEqual([]);
  } finally {
    broker.cancel();
    await stopCoBunWebUi();
  }
});

for (const mode of ["chat", "task"] as const) {
  test(mode + " shows complete project tool names even without a path", async ({ page }) => {
    const tools = ["inspect_project", "list_files"];
    const handle = await startCoBunWebUi({
      cwd: mode === "chat" ? chatDirectory() : process.cwd(),
      workspaceMode: mode,
      config: { ...structuredClone(DEFAULT_CONFIG), language: "zh" },
      port: 0,
      open: false,
      loop: {
        getSessionId: () => "tool-names",
        getHistory: () => [
          { id: "ask", role: "user", content: "看看项目" },
          {
            id: "inspect",
            role: "assistant",
            content: tools.map(name => ({
              type: "tool_call",
              toolCall: { id: name, name, arguments: {} },
            })),
          },
          {
            id: "result",
            role: "tool",
            content: tools.map(name => ({
              type: "tool_result",
              toolResult: { toolCallId: name, name, content: "ok" },
            })),
          },
        ],
      },
    });
    try {
      await page.goto(handle.url);
      const labels = page.locator(".message-content .tool-name");
      await expect(labels).toHaveText(["检查项目", "列出文件"]);
      for (const width of [1100, 390]) {
        await page.setViewportSize({ width, height: 760 });
        await page.evaluate(() => document.fonts.ready);
        for (const label of await labels.all()) {
          await expect(label).toBeVisible();
          expect(await label.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
        }
      }
    } finally {
      await stopCoBunWebUi();
    }
  });

  test(
    mode + " aligns thinking and tool disclosures without widening on expansion",
    async ({ page }) => {
      const errors: string[] = [];
      page.on("pageerror", e => errors.push(e.message));
      page.on("console", m => {
        if (m.type() === "error") errors.push(m.text());
      });
      const handle = await startCoBunWebUi({
        cwd: mode === "chat" ? chatDirectory() : process.cwd(),
        workspaceMode: mode,
        config: { ...structuredClone(DEFAULT_CONFIG), language: "zh" },
        port: 0,
        open: false,
        loop: {
          getSessionId: () => "spacing",
          getHistory: () => [
            { id: "ask", role: "user", content: "换成雪山背景吧" },
            {
              id: "response",
              role: "assistant",
              content: [
                { type: "thinking", text: "检查原图尺寸，并保留湖面和岸边的细节。" },
                {
                  type: "tool_call",
                  toolCall: {
                    id: "image",
                    name: "generate_image",
                    arguments: { path: "snow.png" },
                  },
                },
                { type: "thinking", text: "核对工作区里的输出文件，确认图片是否已保存。" },
                { type: "text", text: "暂时无法确认生成结果。" },
              ],
            },
            {
              id: "result",
              role: "tool",
              content: [{
                type: "tool_result",
                toolResult: {
                  toolCallId: "image",
                  name: "generate_image",
                  isError: true,
                  content:
                    "Generation or saving unconfirmed. Check the provider before any paid retry.",
                },
              }],
            },
          ],
        },
      });
      try {
        await page.goto(handle.url);
        await expect(page.locator("body")).toHaveAttribute("data-mode", mode);
        const rows = page.locator(".message-content > :is(.thinking-block, .tool-card)");
        await expect(rows).toHaveCount(3);
        for (const width of [1100, 390]) {
          await page.emulateMedia({
            colorScheme: width === 390 ? "dark" : "light",
            reducedMotion: "reduce",
          });
          await page.setViewportSize({ width, height: 760 });
          await page.evaluate(() => document.fonts.ready);
          for (const row of await rows.all()) {
            const summary = row.locator("summary");
            const body = row.locator(".thinking-body, .tool-detail");
            const geometry = () => summary.evaluate(el => {
              const rect = el.getBoundingClientRect();
              const parent = el.parentElement!.getBoundingClientRect();
              return {
                x: rect.x - parent.x,
                y: rect.y - parent.y,
                width: rect.width,
                height: rect.height,
              };
            });
            const closed = await geometry();
            expect(closed.height).toBe(26);
            expect(closed.width).toBeLessThan(await row.evaluate(el => el.clientWidth));
            await summary.press("Enter");
            await expect(body).toBeVisible();
            expect(await geometry()).toEqual(closed);
            const layout = await row.evaluate(el => {
              const label = el.querySelector(".thinking-label, .tool-name")!
                .getBoundingClientRect();
              const body = el.querySelector(".thinking-body, .tool-detail")!;
              const text = document.createRange();
              text.selectNodeContents(body);
              const style = getComputedStyle(body);
              return {
                aligned: Math.abs(text.getBoundingClientRect().left - label.left) < 1,
                fits: body.scrollWidth <= body.clientWidth && el.scrollWidth <= el.clientWidth,
                inset: label.left - el.getBoundingClientRect().left,
                padding: [style.paddingTop, style.paddingBottom],
                border: style.borderLeftWidth,
              };
            });
            expect(layout).toEqual({
              aligned: true,
              fits: true,
              inset: 28,
              padding: ["5px", "8px"],
              border: "0px",
            });
          }
          const check = rows.nth(1).getByRole("button", { name: "查看产物" });
          await expect(check).toBeVisible();
          expect(
            await check.evaluate(el => {
              const label = el.closest("details")!.querySelector(".tool-name")!;
              return Math.abs(el.getBoundingClientRect().left - label.getBoundingClientRect().left);
            }),
          ).toBeLessThan(1);
          await rows.nth(1).locator("summary").hover();
          const gaps = await rows.evaluateAll(elements =>
            elements.slice(1).map((el, i) =>
              el.getBoundingClientRect().top - elements[i].getBoundingClientRect().bottom
            )
          );
          expect(gaps).toEqual([2, 2]);
          for (const row of await rows.all()) await row.locator("summary").press("Space");
          await expect(page.locator(".message-content > details[open]")).toHaveCount(0);
        }
        expect(errors).toEqual([]);
      } finally {
        await stopCoBunWebUi();
      }
    },
  );
}

test(
  "outline shows the prompt on hover and keyboard focus without stealing focus",
  async ({ page }, info) => {
    const handle = await startCoBunWebUi({
      cwd: process.cwd(),
      config: { ...DEFAULT_CONFIG, language: "zh" },
      port: 0,
      open: false,
      loop: {
        getSessionId: () => "ticks",
        getHistory: () =>
          Array.from(
            { length: 6 },
            (
              _,
              i,
            ) => [
              {
                id: "p" + i,
                role: "user" as const,
                content: i === 3 ? "再试一下吧" : "Prompt " + i + " " + "long ".repeat(40),
              },
              {
                id: "a" + i,
                role: "assistant" as const,
                content: i === 3
                  ? "第二段视频生成成功，已保存为 healing-cat-2.mp4。"
                  : "Answer " + i + " with a little more detail.",
              },
            ],
          ).flat(),
      },
    });
    try {
      await page.goto(handle.url);
      const ticks = page.locator(".message-outline-tick");
      const tip = page.locator(".message-outline-preview");
      await expect(ticks).toHaveCount(6);
      await page.locator("#prompt").focus();
      await ticks.nth(3).hover();
      await expect(tip).toBeVisible();
      await expect(tip).toContainText("再试一下吧");
      await expect(tip.locator("small")).toContainText("第二段视频生成成功");
      await page.screenshot({ path: info.outputPath("outline.png") });
      await expect(page.locator("#prompt")).toBeFocused();
      await ticks.nth(1).hover();
      await expect(tip).toContainText("Prompt 1");
      await page.keyboard.press("Escape");
      await expect(tip).toBeHidden();
      await ticks.nth(1).focus();
      await expect(tip).toContainText("Prompt 1");
      await page.keyboard.press("Enter");
      await expect(tip).toBeHidden();
      await expect(page.locator(".is-outline-target")).toContainText("Prompt 1");
    } finally {
      await stopCoBunWebUi();
    }
  },
);
