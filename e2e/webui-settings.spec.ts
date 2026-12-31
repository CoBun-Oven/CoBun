import { navigateTab } from "./safari-keyboard.js";
import { expect, test } from "./screenshot-fixture.js";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG } from "../packages/config/src/defaults.js";
import { applyPermissionModePreset } from "../packages/config/src/PermissionMode.js";
import { eventBus } from "../packages/core/dist/index.js";
import { startCoBunWebUi, stopCoBunWebUi } from "../packages/cli/src/runtime/webui/WebUiServer.js";

test("creates a workflow from settings and exposes it as a slash command", async ({
  page,
}, testInfo) => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-webui-workflow-e2e-"));
  const browserErrors: string[] = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));
  try {
    const handle = await startCoBunWebUi({
      cwd,
      config: DEFAULT_CONFIG,
      port: 0,
      open: false,
    });
    await page.goto(handle.url);
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);

    await page.keyboard.press("Control+,");
    await page.locator("#settingsCapabilitiesTab").click();
    await page.locator("#addCapabilityButton").click();
    await page.locator("#capabilityTemplateTrigger").click();
    await page.locator('#capabilityTemplateMenu [data-value="mcm"]').click();
    await expect(page.locator("#capabilityScopeTrigger")).toBeHidden();
    await expect(page.locator("#capabilityDescription")).toHaveAttribute(
      "maxlength",
      "240",
    );
    await expect(page.locator("#capabilityArgumentHint")).toHaveValue(
      "<problem.pdf> <data.csv> [requirements]",
    );
    await page.locator("#capabilityName").fill("mcm-draft");
    await page
      .locator("#capabilityDescription")
      .fill("Draft a mathematical modeling paper");
    await page
      .locator("#capabilityInstructions")
      .fill("Analyze the supplied data and draft a structured paper.");
    await page
      .locator("#capabilityArgumentHint")
      .fill("<brief.pdf> <data.csv>");
    await expect(page.locator("#capabilityPreview")).toHaveText(
      "/mcm-draft <brief.pdf> <data.csv>",
    );
    await expect(page.locator("#capabilityStages")).toBeHidden();
    await page.locator("#capabilityStagesDetails summary").focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#capabilityStages")).toBeVisible();
    await navigateTab(page);
    await expect(page.locator("#capabilityStages")).toBeFocused();
    await expect(page.locator("#formatCapabilityStages")).toBeDisabled();
    await page.locator("#capabilityStages").fill("not-json");
    await page.locator("#createCapabilityButton").click();
    await expect(page.locator("#capabilityStages")).toBeFocused();
    await expect(page.locator("#capabilityFormError")).toBeVisible();
    await expect(page.locator("#capabilityStages")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    const verifyStage = {
      id: "verify",
      title: "Verify",
      prompt: "Run checks",
      verification: true,
    };
    for (
      const [invalid, message] of [
        [[{ ...verifyStage, title: "" }], "Stage 1: title is required"],
        [[{ ...verifyStage, verification: false }], "Stage 1: add an artifact"],
        [[verifyStage, verifyStage], "Stage 2: id must be unique"],
        [
          [{ ...verifyStage, artifacts: ["../escape"] }],
          "Stage 1: artifact paths",
        ],
        [
          [{ ...verifyStage, skills: ["missing-stage-skill"] }],
          "Stage 1: These Skills were not found",
        ],
      ] as const
    ) {
      await page.locator("#capabilityStages").fill(JSON.stringify(invalid));
      await page.locator("#capabilityStagesDetails summary").click();
      await page.locator("#createCapabilityButton").click();
      await expect(page.locator("#capabilityStages")).toBeFocused();
      await expect(page.locator("#capabilityFormError")).toContainText(message);
    }
    await page.locator("#capabilityStages").fill(
      JSON.stringify([
        {
          id: "verify",
          title: "Verify",
          prompt: "Run checks",
          verification: true,
        },
      ]),
    );
    await expect(page.locator("#capabilityFormError")).toBeHidden();
    await expect(page.locator("#capabilityStages")).toHaveAttribute(
      "aria-describedby",
      "capabilityStagesHint capabilityStagesStatus",
    );
    await expect(page.locator("#capabilityStagesStatus")).toHaveText(
      "1 stage ready",
    );
    await page.locator("#formatCapabilityStages").click();
    await expect(page.locator("#capabilityStages")).toHaveValue(
      JSON.stringify([verifyStage], null, 2),
    );
    await expect(page.locator("#capabilityStages")).toBeFocused();
    await page.setViewportSize({ width: 1280, height: 900 });
    expect(
      (await page.locator("#capabilityStages").boundingBox())!.height,
    ).toBeGreaterThanOrEqual(148);
    await page.screenshot({
      path: testInfo.outputPath("workflow-creator-desktop.png"),
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator("#capabilityStages").scrollIntoViewIfNeeded();
    expect(
      (await page.locator("#capabilityStages").boundingBox())!.height,
    ).toBeGreaterThanOrEqual(148);
    await page.screenshot({
      path: testInfo.outputPath("workflow-creator-narrow.png"),
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await page.emulateMedia({ colorScheme: "dark" });
    await page.screenshot({
      path: testInfo.outputPath("workflow-creator-narrow-dark.png"),
    });
    await page.emulateMedia({ colorScheme: "light" });
    await page.locator("#createCapabilityButton").click();
    await expect(page.locator("#workflowList")).toContainText("mcm-draft");
    await expect(page.locator("#workflowList")).toContainText("1 stage");
    await expect(page.locator("#workflowList")).not.toContainText("1 stages");
    expect(
      readFileSync(join(cwd, ".cobun/commands/mcm-draft.md"), "utf8"),
    ).toContain("verification: true");
    await page.setViewportSize({ width: 1440, height: 1000 });

    await page.locator("#inspectorClose").click();
    const composer = page.getByTestId("composer-input");
    await composer.fill("/mcm");
    await expect(
      page.locator(".slash-command-option").filter({ hasText: "/mcm-draft" }),
    ).toHaveCount(1);
    expect(browserErrors).toEqual([]);
  } finally {
    await stopCoBunWebUi();
    rmSync(cwd, { recursive: true, force: true });
  }
});

for (const language of ["zh", "zh-TW"] as const) {
  test(`localizes workflow editing and resets stage drafts in ${language}`, async ({
    page,
  }, testInfo) => {
    try {
      const handle = await startCoBunWebUi({
        cwd: process.cwd(),
        config: { ...structuredClone(DEFAULT_CONFIG), language },
        port: 0,
        open: false,
      });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(handle.url);
      await page.keyboard.press("Control+,");
      await page.locator("#settingsCapabilitiesTab").click();
      await page.locator("#addCapabilityButton").click();
      await page.locator("#capabilityTemplateTrigger").click();
      await page.locator('#capabilityTemplateMenu [data-value="mcm"]').click();
      await page.locator("#capabilityStagesDetails summary").click();
      await expect(
        page.locator("#capabilityStagesDetails summary"),
      ).toContainText(language === "zh" ? "结构化阶段" : "結構化階段");
      await page
        .locator("#capabilityStages")
        .fill('[{"id":"verify","title":"检查","prompt":"运行检查"}]');
      await page.locator("#formatCapabilityStages").focus();
      await page.keyboard.press("Enter");
      await expect(page.locator("#capabilityStages")).toBeFocused();
      await expect(page.locator("#capabilityFormError")).toContainText(
        language === "zh" ? "阶段 1：请添加产物" : "階段 1：請新增產物",
      );
      await page
        .locator("#capabilityStages")
        .fill(
          '[{"id":"verify","title":"检查","prompt":"运行检查","verification":true}]',
        );
      await page.locator("#formatCapabilityStages").click();
      await expect(page.locator("#capabilityStagesStatus")).toHaveText(
        language === "zh" ? "1 个阶段已就绪" : "1 個階段已就緒",
      );
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
      await page.screenshot({
        path: testInfo.outputPath(`workflow-${language}-narrow.png`),
      });
      await page.locator("#cancelCapabilityButton").click();
      await page.locator("#addCapabilityButton").click();
      await page.locator("#capabilityTemplateTrigger").click();
      await page.locator('#capabilityTemplateMenu [data-value="mcm"]').click();
      await expect(page.locator("#capabilityStages")).toBeHidden();
      await page.locator("#capabilityStagesDetails summary").click();
      await expect(page.locator("#capabilityStages")).toHaveValue("");
      await expect(page.locator("#formatCapabilityStages")).toBeDisabled();
      await expect(page.locator("#capabilityFormError")).toBeHidden();
    } finally {
      await page.setViewportSize({ width: 1280, height: 720 });
      await stopCoBunWebUi();
    }
  });
}

test("previews Task permission cards without changing permissions or stealing focus", async ({ page }) => {
  const config = structuredClone(DEFAULT_CONFIG);
  const changes: string[] = [];
  try {
    const handle = await startCoBunWebUi({
      cwd: process.cwd(),
      config,
      port: 0,
      open: false,
      workspaceMode: "task",
      loop: {
        getSessionId: () => "permission-cards",
        getHistory: () => [{ role: "user", content: "Previous request" }],
        getContextWindowStatus: () => ({
          model: "local",
          estimatedHistoryTokens: 160,
          compactAtTokens: 6000,
          maxContextTokens: 8000,
          utilization: 0.02,
        }),
      },
      updateSettings: async patch => {
        if (!patch.permissionMode) return { ok: true };
        changes.push(patch.permissionMode);
        return applyPermissionModePreset(config, patch.permissionMode);
      },
    });
    await page.goto(handle.url);
    const prompt = page.locator("#prompt");
    const trigger = page.locator("#permissionSelectTrigger");
    const menu = page.locator("#permissionSelectMenu");
    const card = (value: string) => menu.locator('[data-value="' + value + '"]');
    await prompt.fill("Keep typing");
    const changingSurface = () =>
      page.evaluate(() => document.dispatchEvent(new Event("cobun:surface-change")));
    await changingSurface();
    await trigger.hover();
    await prompt.hover();
    await page.waitForTimeout(320);
    await expect(menu).toBeHidden();
    await changingSurface();
    await trigger.hover();
    await expect(menu).toBeVisible();
    await expect(prompt).toBeFocused();
    await expect(menu.getByRole("option")).toHaveCount(4);
    await expect(card("normal")).toHaveAttribute("aria-selected", "true");
    const [plan, strict, normal] = await menu.getByRole("option").evaluateAll(cards =>
      cards.map(card => {
        const { x, y } = card.getBoundingClientRect();
        return { x, y };
      })
    );
    expect(strict!.y).toEqual(plan!.y);
    expect(normal!.x).toEqual(plan!.x);
    await card("strict").hover();
    await page.waitForTimeout(210);
    await expect(menu).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(prompt).toBeFocused();
    await trigger.hover();
    await page.locator("#contextMeter").hover();
    await expect(menu).toBeHidden();
    await trigger.hover();
    await expect(page.locator(".runtime-popover")).toBeHidden();
    await prompt.hover();
    await expect(menu).toBeHidden();
    await trigger.click();
    await expect(card("normal")).toBeFocused();
    await page.locator("#contextMeter").hover();
    await expect(menu).toBeHidden();
    await trigger.click();
    await expect(card("normal")).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(card("plan")).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(card("strict")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(card("auto")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("#fullAccessDialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveAttribute("data-value", "normal");
    expect(changes).toEqual([]);
    await trigger.click();
    await card("strict").click();
    await expect.poll(() => changes).toEqual(["strict"]);
    await expect(trigger).toHaveAttribute("data-value", "strict");
    await expect(prompt).toHaveValue("Keep typing");
    await page.setViewportSize({ width: 320, height: 568 });
    await trigger.hover();
    await expect(menu).toBeInViewport({ ratio: 1 });
    await card("normal").click();
    await expect.poll(() => changes).toEqual(["strict", "normal"]);
  } finally {
    await stopCoBunWebUi();
  }
});

test("enables unrestricted Full Access from settings across desktop and narrow layouts", async ({
  page,
}, testInfo) => {
  const config = structuredClone(DEFAULT_CONFIG);
  const settingsPatches: Array<{ permissionMode?: string }> = [];
  const browserErrors: string[] = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));
  try {
    const handle = await startCoBunWebUi({
      cwd: process.cwd(),
      config,
      port: 0,
      open: false,
      updateSettings: async (patch) => {
        settingsPatches.push(patch);
        if (patch.permissionMode) {
          return applyPermissionModePreset(config, patch.permissionMode);
        }
        return { ok: true };
      },
    });
    await page.goto(handle.url);
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);

    await page.keyboard.press("Control+,");
    await page.locator("#settingsSecurityTab").click();
    const trigger = page.locator("#permissionSelectTrigger");
    const modeMasks = new Set<string>();
    for (const mode of ["strict", "plan", "normal"]) {
      await page.locator("#permissionSegments [data-mode=" + mode + "]").click();
      await expect(trigger).toHaveAttribute("data-value", mode);
      const icon = await trigger.locator(".access-icon").evaluate(el =>
        getComputedStyle(el).maskImage
      );
      expect(icon).toEqual(
        await page.locator("#permissionSelectMenu [data-value=" + mode + "]")
          .evaluate(el => getComputedStyle(el, "::before").maskImage),
      );
      modeMasks.add(icon);
    }
    const fullAccessButton = page.locator('[data-mode="auto"]');
    await fullAccessButton.focus();
    await expect(fullAccessButton).toBeFocused();
    await fullAccessButton.press("Enter");

    const fullAccessDialog = page.getByRole("alertdialog", {
      name: "Grant unrestricted Full Access?",
    });
    await expect(fullAccessDialog).toBeVisible();
    await expect(page.locator("#appShell")).toHaveAttribute("inert", "");
    await expect(page.locator("#fullAccessConfirm")).toBeFocused();
    await expect(fullAccessDialog).toContainText(
      "permission policy will approve every enabled tool action without asking or requesting post-write review",
    );
    await expect(fullAccessDialog).toContainText("local/private network calls");
    await expect(page.locator("#fullAccessMore p")).toBeHidden();
    await page.keyboard.press("Tab");
    await expect(page.locator("#fullAccessMore summary")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("#fullAccessMore p")).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(fullAccessDialog).toContainText(
      "child commands inherit the CoBun process environment",
    );
    expect(settingsPatches).not.toContainEqual({ permissionMode: "auto" });
    await page.screenshot({
      path: testInfo.outputPath("full-access-confirmation-desktop.png"),
    });

    await page.keyboard.press("Escape");
    await expect(fullAccessDialog).toBeHidden();
    await expect(page.locator("#appShell")).not.toHaveAttribute("inert", "");
    await expect(fullAccessButton).toBeFocused();
    await expect(fullAccessButton).toHaveAttribute("aria-pressed", "false");

    await fullAccessButton.press("Enter");
    await page.locator("#fullAccessConfirm").click();

    await expect(page.locator("#appShell")).not.toHaveAttribute("inert", "");
    await expect(fullAccessButton).toHaveAttribute("aria-pressed", "true");
    await expect(trigger).toHaveAttribute("data-value", "auto");
    modeMasks.add(
      await trigger.locator(".access-icon").evaluate(el => getComputedStyle(el).maskImage),
    );
    expect(modeMasks.has("none")).toBe(false);
    expect(modeMasks.size).toBe(4);
    await expect(trigger).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(page.locator("#permissionSummary")).toContainText(
      "Unrestricted Full Access is on",
    );
    await expect(page.locator("#permissionSummary")).toContainText(
      "permission policy no longer blocks or reviews dangerous, protected, opaque, local-network, or outside-workspace actions",
    );
    await expect(page.locator("#permissionSummary")).toContainText(
      "host-account permissions",
    );
    await expect(page.locator("#permissionSummary")).toContainText(
      "inherit CoBun's process environment",
    );
    await expect(page.locator("#permissionSummary")).toContainText(
      "Intermediate iteration checkpoints continue automatically without asking",
    );
    await expect(page.locator("#agentMaxIterations")).toHaveValue("200");
    await expect(page.locator("#permissionSummary")).toContainText(
      "project hooks, verification contracts",
    );
    await expect(page.locator("#permissionSummary")).toHaveClass(
      /is-full-access/,
    );
    await expect
      .poll(() => settingsPatches.at(-1))
      .toMatchObject({
        permissionMode: "auto",
      });
    expect(config.permissions).toMatchObject({
      mode: "auto",
      requireApprovalForWrite: false,
      requireApprovalForBash: false,
      blockDangerousCommands: false,
      protectSecrets: false,
    });
    await page.screenshot({
      path: testInfo.outputPath("unrestricted-full-access-desktop.png"),
    });

    const normalButton = page.locator('[data-mode="normal"]');
    await normalButton.click();
    await expect(normalButton).toHaveAttribute("aria-pressed", "true");
    await page.setViewportSize({ width: 390, height: 844 });
    await fullAccessButton.click();
    await expect(fullAccessDialog).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath("full-access-confirmation-narrow.png"),
    });
    await page.locator("#fullAccessConfirm").click();
    await expect(fullAccessDialog).toBeHidden();
    await expect(page.locator("#appShell")).not.toHaveAttribute("inert", "");
    await expect(fullAccessButton).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#permissionSummary")).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath("unrestricted-full-access-narrow.png"),
    });
    expect(browserErrors).toEqual([]);
  } finally {
    await stopCoBunWebUi();
  }
});

test("creates a complete versioned Skill from settings", async ({
  page,
}, testInfo) => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-webui-skill-e2e-"));
  const browserErrors: string[] = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));
  try {
    const handle = await startCoBunWebUi({
      cwd,
      config: DEFAULT_CONFIG,
      port: 0,
      open: false,
    });
    await page.goto(handle.url);
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);

    await page.keyboard.press("Control+,");
    await page.locator("#settingsCapabilitiesTab").click();
    await page.locator("#addCapabilityButton").click();
    await expect(page.locator("#capabilityScopeTrigger")).toBeVisible();
    await page.locator("#capabilityScopeTrigger").click();
    await page.locator('#capabilityScopeMenu [data-value="versioned"]').click();
    await page.locator("#capabilityName").fill("data-review");
    await page
      .locator("#capabilityDescription")
      .fill("Review structured data and report anomalies.");
    await page
      .locator("#capabilityInstructions")
      .fill(
        "Inspect the supplied data, validate assumptions, and report evidence.",
      );
    await page.screenshot({
      path: testInfo.outputPath("versioned-skill-form.png"),
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator("#capabilityScopeTrigger")).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.locator("#createCapabilityButton").click();
    await expect(page.locator("#skillList")).toContainText("data-review");

    const skillRoot = join(cwd, ".agents", "skills", "data-review");
    expect(existsSync(join(skillRoot, "SKILL.md"))).toBe(true);
    for (const directory of ["agents", "references", "scripts", "assets"]) {
      expect(existsSync(join(skillRoot, directory))).toBe(true);
    }
    expect(browserErrors).toEqual([]);
  } finally {
    await stopCoBunWebUi();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("keeps the empty workspace polished in light, dark, and narrow layouts", async ({ page }) => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-webui-empty-e2e-"));
  try {
    const handle = await startCoBunWebUi({
      cwd,
      config: structuredClone(DEFAULT_CONFIG),
      port: 0,
      open: false,
      updateSettings: async () => ({ ok: true }),
      loop: {
        getHistory: () => [],
        getSessions: () => [],
        getRelevantFiles: () => [],
        getSessionId: () => "empty-e2e-session",
      },
    });
    await page.goto(handle.url);
    const heading = page.locator("#emptyState h1");
    await expect(heading).toBeVisible();
    const desktopLineCount = await heading.evaluate((element) => {
      const lineHeight = Number.parseFloat(
        getComputedStyle(element).lineHeight,
      );
      return Math.round(element.getBoundingClientRect().height / lineHeight);
    });
    expect(desktopLineCount).toBe(1);
    const composerHeight = await page
      .getByTestId("composer-input")
      .evaluate((element) => element.getBoundingClientRect().height);
    expect(composerHeight).toBeGreaterThanOrEqual(42);
    expect(composerHeight).toBeLessThanOrEqual(58);

    // The chat half of a short CoBun Browser window must fit the initial send action.
    await page.setViewportSize({ width: 420, height: 248 });
    await expect(heading).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId("composer-send")).toBeInViewport({ ratio: 1 });
    await page.setViewportSize({ width: 1280, height: 720 });

    await page.keyboard.press("Control+,");
    await page.locator("#settingsModelsTab").click();
    await expect(page.locator("#customModel,#settingsModelSelect")).toHaveCount(0);
    await expect(page.locator("#imageModelTrigger")).toBeVisible();
    await expect(page.locator("#videoModelTrigger")).toBeVisible();
    await page.locator('[data-settings-target="settingsCapabilities"]').click();
    await expect(page.locator("#settingsCapabilities")).toBeInViewport();
    await page.locator('[data-settings-target="settingsAppearance"]').click();
    await expect(page.locator("#settingsAppearance")).toBeInViewport();
    await page.locator('[data-theme-value="dark"]').click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.locator("#inspectorClose").click();

    await page.setViewportSize({ width: 390, height: 844 });
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            document.documentElement.scrollWidth
            <= document.documentElement.clientWidth,
        )
      )
      .toBe(true);
    await page.getByTestId("composer-input").focus();
    await expect(page.getByTestId("composer-input")).toBeFocused();
    await page.keyboard.press("Control+,");
    await page.locator('[data-settings-target="settingsGeneral"]').click();
    await expect(page.locator("#languageOptions").getByRole("button")).toHaveCount(3);

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    await expect(heading).toBeVisible();
    await expect(page.locator("#settingsGeneral")).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            document.documentElement.scrollWidth
            <= document.documentElement.clientWidth,
        )
      )
      .toBe(true);
    await page.locator("#settingsGeneral").scrollIntoViewIfNeeded();
    await expect(page.locator("#languageOptions").getByRole("button").first()).toBeVisible();
    await page.locator('[data-settings-target="settingsAppearance"]').click();
    await expect(page.locator('[data-theme-value="dark"]')).toBeVisible();

    await page.emulateMedia({
      reducedMotion: "reduce",
      forcedColors: "active",
    });
    await expect(page.locator("#inspector")).toHaveAttribute(
      "aria-hidden",
      "false",
    );
    await expect(page.locator("#settingsPanel")).toBeVisible();
  } finally {
    await stopCoBunWebUi();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("restores a Skill toggle after a failed save and rejects missing workflow Skills", async ({ page }) => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-webui-skill-e2e-"));
  const skillDirectory = join(cwd, ".agents", "skills", "audit-skill");
  mkdirSync(skillDirectory, { recursive: true });
  writeFileSync(
    join(skillDirectory, "SKILL.md"),
    [
      "---",
      "name: audit-skill",
      "description: Audit a change before release.",
      "---",
      "",
      "# Audit Skill",
      "",
      "Inspect the change and report evidence.",
      "",
    ].join("\n"),
    "utf8",
  );
  try {
    const handle = await startCoBunWebUi({
      cwd,
      config: structuredClone(DEFAULT_CONFIG),
      port: 0,
      open: false,
      updateSettings: async () => ({
        ok: false,
        message: "Simulated settings failure",
      }),
    });
    await page.goto(handle.url);
    // Do not publish synthetic CoBun events until the browser has completed
    // its authenticated SSE handshake.  Sending earlier makes the test depend
    // on an incidental scheduling window and can lose the first event.
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
    await page.keyboard.press("Control+,");
    await page.locator("#settingsCapabilitiesTab").click();
    const skillRow = page
      .locator(".skill-row")
      .filter({ hasText: "audit-skill" });
    const skillToggle = skillRow.locator('input[type="checkbox"]');
    await expect(skillToggle).toBeChecked();
    await skillRow.locator("label.switch").click();
    await expect(page.locator(".toast.is-error")).toContainText(
      "Simulated settings failure",
    );
    await expect(skillToggle).toBeChecked();

    await page.locator("#addCapabilityButton").click();
    await page.locator('[data-capability-kind="workflow"]').click();
    await page.locator("#capabilityName").fill("invalid-workflow");
    await page
      .locator("#capabilityDescription")
      .fill("Exercise composed Skill validation.");
    await page
      .locator("#capabilityInstructions")
      .fill("Run the configured Skill and summarize its findings.");
    await page.locator("#capabilitySkills").fill("missing-skill");
    await page.locator("#createCapabilityButton").click();
    await expect(page.locator("#capabilityFormError")).toContainText(
      "missing-skill",
    );
    await expect(page.locator("#capabilityFormError")).toBeVisible();
  } finally {
    await stopCoBunWebUi();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("shows draft review gates and activation explanations at desktop and narrow widths", async ({
  page,
}, testInfo) => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-skill-review-e2e-"));
  const dir = join(cwd, ".agents", "skills", "draft-review");
  mkdirSync(join(dir, "agents"), { recursive: true });
  writeFileSync(
    join(dir, "SKILL.md"),
    "---\nname: draft-review\ndescription: Review code before reuse\n---\nReview the procedure.",
  );
  const policy = join(dir, "agents", "openai.yaml");
  writeFileSync(
    policy,
    "policy:\n  review_status: draft\n  allow_implicit_invocation: false\n",
  );
  const config = structuredClone(DEFAULT_CONFIG);
  config.skills.directories = [".agents/skills"];
  config.language = "en";
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    const handle = await startCoBunWebUi({
      cwd,
      config,
      port: 0,
      open: false,
      updateSettings: async (patch) => {
        if (patch.skillsDisabled) config.skills.disabled = patch.skillsDisabled;
        return { ok: true };
      },
    });
    await page.goto(handle.url);
    await page.keyboard.press("Control+,");
    await page.locator("#settingsCapabilitiesTab").click();
    const row = page.locator(".skill-row").filter({ hasText: "draft-review" });
    await expect(row.locator(".skill-review-badge")).toHaveText(
      "Review required",
    );
    await expect(row.locator(".skill-review-note")).toBeVisible();
    await expect(row.locator(".skill-review-note")).toContainText(
      "agents/openai.yaml",
    );
    await expect(row.locator(".skill-use")).toBeDisabled();
    await expect(row.locator('input[type="checkbox"]')).toHaveCount(0);
    await expect(page.locator("#skillSummary")).toHaveText(
      "0 ready · 1 discovered",
    );
    await page.locator("#refreshSkills").click();
    await expect(page.locator("#refreshSkills")).toBeEnabled();
    await expect(row.locator(".skill-use")).toBeDisabled();
    for (const viewport of [
      { width: 1280, height: 900 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await row.scrollIntoViewIfNeeded();
      await expect(row).toContainText("policy.review_status");
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
      await page.screenshot({
        path: testInfo.outputPath(`skill-draft-${viewport.width}.png`),
      });
    }
    await page.emulateMedia({ colorScheme: "dark" });
    await page.screenshot({
      path: testInfo.outputPath("skill-draft-narrow-dark.png"),
    });
    await page.emulateMedia({ colorScheme: "light" });
    writeFileSync(
      policy,
      "policy:\n  review_status: approved\n  allow_implicit_invocation: false\n",
    );
    await page.locator("#refreshSkills").focus();
    await page.keyboard.press("Enter");
    await expect(row.locator(".skill-use")).toBeEnabled();
    await expect(row.locator(".skill-review-badge")).toHaveCount(0);
    await expect(row.locator(".skill-review-note")).toHaveCount(0);
    await expect(row.locator('input[type="checkbox"]')).toBeChecked();
    await expect(page.locator("#skillSummary")).toHaveText(
      "1 ready · 1 discovered",
    );
    await row.locator("label.switch").click();
    await expect(row.locator(".skill-use")).toBeDisabled();
    await expect(row.locator('input[type="checkbox"]')).not.toBeChecked();
    await row.locator("label.switch").click();
    await expect(row.locator(".skill-use")).toBeEnabled();
    await row.locator(".skill-use").click();
    await expect(page.locator("#prompt")).toHaveValue(/\$draft-review/);
    eventBus.emitEvent("skill_activated", {
      name: "draft-review",
      activation: "auto",
      activationReason: "metadata-match",
      matchedTerms: 3,
      loadedBytes: 512,
      truncated: true,
      truncationReason: "context-budget",
    });
    await page.locator("#tasksButton").click();
    await page.locator("#activityTab").click();
    await expect(
      page.getByText(/\$draft-review · metadata match \(3\).*truncated/),
    ).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath("skill-activation-narrow.png"),
    });
    expect(errors).toEqual([]);
  } finally {
    await page.setViewportSize({ width: 1280, height: 720 });
    await stopCoBunWebUi();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("preserves rapid consecutive Skill toggles without losing an update", async ({ page }) => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-webui-skill-race-e2e-"));
  for (const name of ["audit-one", "audit-two"]) {
    const skillDirectory = join(cwd, ".agents", "skills", name);
    mkdirSync(skillDirectory, { recursive: true });
    writeFileSync(
      join(skillDirectory, "SKILL.md"),
      `---\nname: ${name}\ndescription: ${name} workflow\n---\nInspect carefully.\n`,
      "utf8",
    );
  }
  const config = structuredClone(DEFAULT_CONFIG);
  const savedDisabled: string[][] = [];
  try {
    const handle = await startCoBunWebUi({
      cwd,
      config,
      port: 0,
      open: false,
      updateSettings: async (patch) => {
        if (patch.skillsDisabled) {
          savedDisabled.push([...patch.skillsDisabled]);
          config.skills.disabled = [...patch.skillsDisabled];
        }
        return { ok: true };
      },
    });
    await page.goto(handle.url);
    await page.keyboard.press("Control+,");
    await page.locator("#settingsCapabilitiesTab").click();
    const first = page
      .locator(".skill-row")
      .filter({ hasText: "audit-one" })
      .locator("label.switch");
    const second = page
      .locator(".skill-row")
      .filter({ hasText: "audit-two" })
      .locator("label.switch");
    await first.click();
    await second.click();

    await expect.poll(() => savedDisabled).toHaveLength(2);
    expect(new Set(savedDisabled.at(-1))).toEqual(
      new Set(["audit-one", "audit-two"]),
    );
    await expect(
      page
        .locator(".skill-row")
        .filter({ hasText: "audit-one" })
        .locator('input[type="checkbox"]'),
    ).not.toBeChecked();
    await expect(
      page
        .locator(".skill-row")
        .filter({ hasText: "audit-two" })
        .locator('input[type="checkbox"]'),
    ).not.toBeChecked();
    const disabledUseButton = page
      .locator(".skill-row")
      .filter({ hasText: "audit-one" })
      .locator(".skill-use");
    await expect(disabledUseButton).toBeDisabled();

    eventBus.emitEvent("ui_turn_started", {
      turnId: "skill-busy-cycle",
      source: "terminal",
      prompt: "exercise busy state",
    });
    await expect(page.getByTestId("cobun-app")).toHaveClass(/is-busy/);
    eventBus.emitEvent("ui_turn_completed", {
      turnId: "skill-busy-cycle",
      source: "terminal",
      status: "completed",
    });
    await expect(page.getByTestId("cobun-app")).not.toHaveClass(/is-busy/);
    await expect(disabledUseButton).toBeDisabled();
  } finally {
    await stopCoBunWebUi();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("dismisses old permissions and commands when another window switches conversations", async ({ page, context }) => {
  const cwd = mkdtempSync(join(tmpdir(), "cb-settings-owner-"));
  let active = "first", writes = 0;
  const other = await context.newPage();
  try {
    const handle = await startCoBunWebUi({
      cwd,
      config: structuredClone(DEFAULT_CONFIG),
      port: 0,
      open: false,
      loop: { getSessionId: () => active, getHistory: () => [] },
      async updateSession() {
        active = active === "first" ? "next" : "last";
        return { ok: true };
      },
      async updateSettings() {
        writes++;
        return { ok: true };
      },
    });
    for (const tab of [page, other]) {
      await tab.goto(handle.url);
      await expect(tab.locator("#connectionState")).toHaveClass(/is-connected/);
    }
    await page.keyboard.press("Control+,");
    await page.locator("#settingsSecurityTab").click();
    await page.locator("#permissionSegments [data-mode=auto]").click();
    const dialog = page.locator("#fullAccessDialog");
    await expect(dialog).toBeVisible();
    await other.getByTestId("new-chat").click();
    await expect.poll(() => active).toBe("next");
    await expect(dialog).toBeHidden();
    await expect(page.locator("#appShell")).not.toHaveAttribute("inert", "");
    await page.keyboard.press("Control+k");
    const search = page.locator("#commandSearch");
    await search.fill("model deepseek-flash");
    await expect(page.locator("#commandResults button")).toHaveText([/DeepSeek Flash/]);
    await other.getByTestId("new-chat").click();
    await expect.poll(() => active).toBe("last");
    await expect(search).toBeHidden();
    await expect(page.locator("#appShell")).not.toHaveAttribute("inert", "");
    expect(writes).toBe(0);
  } finally {
    await other.close();
    await stopCoBunWebUi();
    rmSync(cwd, { recursive: true, force: true });
  }
});
