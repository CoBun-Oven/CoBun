import { WEB_UI_ACTIVITY_STYLES } from "./activity/Styles.js";
import { readFileSync } from "node:fs";
import { WEB_UI_OUTPUT_STYLES } from "./outputs/OutputStyles.js";
import { WEB_UI_WORKBENCH_DESK_STYLES } from "./styles/WorkbenchDeskStyles.js";
import { WEB_UI_COMPOSER_STYLES } from "./styles/WebUiComposerStyles.js";
import { WEB_UI_APPROVAL_STYLES } from "./styles/WebUiApprovalStyles.js";
import { WEB_UI_CONTEXT_STYLES } from "./styles/WebUiContextStyles.js";
import { WEB_UI_CONVERSATION_STYLES } from "./styles/WebUiConversationStyles.js";
import { WEB_UI_FEEDBACK_STYLES } from "./styles/WebUiFeedbackStyles.js";
import { WEB_UI_FOUNDATION_STYLES } from "./styles/WebUiFoundationStyles.js";
import { WEB_UI_INSPECTOR_STYLES } from "./styles/WebUiInspectorStyles.js";
import { WEB_UI_CAPABILITIES_STYLES } from "./styles/WebUiCapabilitiesStyles.js";
import { WEB_UI_PALETTE_STYLES } from "./styles/WebUiPaletteStyles.js";
import { WEB_UI_RESPONSIVE_STYLES } from "./styles/WebUiResponsiveStyles.js";
import { WEB_UI_SELECT_STYLES } from "./styles/WebUiSelectStyles.js";
import { WEB_UI_SHELL_STYLES } from "./styles/WebUiShellStyles.js";
import { WEB_UI_BROWSER_PREVIEW_STYLES } from "./browser-preview/PreviewStyles.js";
import { WEB_UI_WORKBENCH_STYLES } from "./styles/WebUiWorkbenchStyles.js";

import { WEB_UI_PICKER_STYLES } from "./model-picker/Styles.js";
import { WEB_UI_PROVIDER_MODEL_STYLES } from "./styles/ProviderModelStyles.js";

// These layers also ship as individual assets. The order preserves the desktop cascade
// across the built CLI, desktop app and dev server. Keep feature styles with their controller.
const desktopLayers = [
  "desktop.css",
  "workspace.css",
  "settings.css",
  "composer.css",
  "overlays.css",
  "browser.css",
  "theme.css",
  "conversation.css",
  "controls.css",
  "sidebar.css",
  "providers.css",
  "interactions.css",
] as const;

const WEB_UI_STYLE_SECTIONS = [
  WEB_UI_FOUNDATION_STYLES,
  WEB_UI_SHELL_STYLES,
  WEB_UI_SELECT_STYLES,
  WEB_UI_CONVERSATION_STYLES,
  WEB_UI_COMPOSER_STYLES,
  WEB_UI_APPROVAL_STYLES,
  WEB_UI_CONTEXT_STYLES,
  WEB_UI_INSPECTOR_STYLES,
  WEB_UI_CAPABILITIES_STYLES,
  WEB_UI_PALETTE_STYLES,
  WEB_UI_FEEDBACK_STYLES,
  WEB_UI_BROWSER_PREVIEW_STYLES,
  WEB_UI_WORKBENCH_STYLES,
  WEB_UI_RESPONSIVE_STYLES,
  ...desktopLayers.map(file => readFileSync(new URL("./layout/" + file, import.meta.url), "utf8")),
  WEB_UI_PICKER_STYLES,
  WEB_UI_PROVIDER_MODEL_STYLES,
  WEB_UI_WORKBENCH_DESK_STYLES,
  WEB_UI_ACTIVITY_STYLES,
  WEB_UI_OUTPUT_STYLES,
] as const;

/**
 * Complete visual system for the local CoBun web workspace.
 *
 * Shared styles precede the desktop layers and the workbench feature styles.
 */
export const WEB_UI_STYLES = WEB_UI_STYLE_SECTIONS.join("");
