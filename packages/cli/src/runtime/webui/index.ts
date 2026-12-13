/** Internal entry point for CoBun's loopback-only Web UI runtime. */
export {
  parseWebUiArgs,
  startCoBunWebUi,
  stopCoBunWebUi,
  updateCoBunWebUiOptions,
} from "./WebUiServer.js";
export { WEB_UI_PROJECT_ERROR_CODES } from "./WebUiContracts.js";
export type {
  WebUiApprovalDecision,
  WebUiApprovalSnapshot,
  WebUiAgentAction,
  WebUiHandle,
  WebUiImageAttachment,
  WebUiInputQueueAction,
  WebUiOptions,
  WebUiProjectAction,
  WebUiProjectActionResult,
  WebUiProjectErrorCode,
  WebUiSessionAction,
  WebUiSettingsPatch,
  WebUiTaskAction,
  WebUiTurnResult,
} from "./WebUiContracts.js";
