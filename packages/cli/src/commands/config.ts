import { ConfigLoader, redactConfigForDisplay } from "@cobun-oven/config";
import picocolors from "picocolors";

export function runConfig(cwd: string): void {
  const config = ConfigLoader.loadSync(cwd);
  console.log(picocolors.bold("\nResolved CoBun Configuration:\n"));
  console.log(JSON.stringify(redactConfigForDisplay(config), null, 2));
}
