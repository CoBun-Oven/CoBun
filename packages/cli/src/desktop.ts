import { fileURLToPath } from "node:url";
import { runLocalChat } from "./runtime/LocalChat.js";
import { createCliRunOverrides } from "./runtime/CliRunOverrides.js";

/** Run in the native shell's existing Node process. Only the ready URL uses its private stdout. */
export async function runDesktop(ready: (url: string) => void): Promise<void> {
  await runLocalChat({
    allowProjects: true,
    port: 0,
    open: false,
    ready,
    desktopEntry: fileURLToPath(import.meta.url),
    overrides: createCliRunOverrides({ direct: true }),
  });
}
