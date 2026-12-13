import { dirname } from "node:path";
import { webkit } from "@playwright/test";
import { testEnvironment } from "./environment.mjs";

/** Keep the installed browser cache while isolating app data in Playwright workers. */
export default function setup() {
  process.env.PLAYWRIGHT_BROWSERS_PATH ??= dirname(dirname(webkit.executablePath()));
  Object.assign(process.env, testEnvironment());
}
