import { readFileSync } from "node:fs";

interface DesktopLayoutSlots {
  documentLanguage: string;
  documentTitle: string;
  version: string;
  mode: "chat" | "task";
  chatPath: string;
  desktop: string;
  standaloneChat: string;
  layoutDataAttrs: string;
  shellClasses: string;
  sidebarWidthValue: string;
  closeLabel: string;
  detailsLabel: string;
  avatar: string;
  sidebar: string;
  windowControls: string;
  titlebar: string;
  workspaceNotices: string;
  conversation: string;
  workbench: string;
  settings: string;
  palette: string;
  dialogs: string;
}

let desktopLayout: string | undefined;

/** Fills the desktop HTML's localized labels and live surfaces in one pass. */
export function renderDesktopLayout(slots: DesktopLayoutSlots): string {
  desktopLayout ??= readFileSync(new URL("./layout/desktop.html", import.meta.url), "utf8");
  return desktopLayout.replace(/{{([a-zA-Z]+)}}/g, (placeholder, name: string) => {
    if (!Object.hasOwn(slots, name)) throw new Error(`Unknown desktop layout slot ${placeholder}`);
    return slots[name as keyof DesktopLayoutSlots];
  });
}
