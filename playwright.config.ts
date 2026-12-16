import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./scripts/testing/browser-environment.mjs",
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: process.env.CI ? "github" : "list",
  projects: [
    // Native Safari is opt-in via playwright.safari.config.ts, including on macOS.
    {
      name: "webkit",
      testIgnore: "**/*.native-safari.spec.ts",
      use: {
        browserName: "webkit",
        headless: true,
        locale: "en-US",
        trace: "retain-on-failure",
      },
    },
  ],
});
