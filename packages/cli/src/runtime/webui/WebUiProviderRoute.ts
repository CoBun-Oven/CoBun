import type { IncomingMessage, ServerResponse } from "node:http";
import { redactSecrets } from "@cobun-oven/shared";
import { ProviderAuthActionSchema } from "../../workspace-protocol/ProviderAuth.js";
import { applyWebUiProviderAuthAction } from "../providers/ProviderAuthService.js";
import type { WebUiOptions } from "./WebUiContracts.js";
import { readJsonBody, sendJson } from "./WebUiHttp.js";
import { safeWebErrorMessage, webRequestErrorStatus } from "./WebUiSecurity.js";

/** Handle authenticated POST /api/provider requests inside WebUiRuntime. */
export async function handleWebUiProviderAuthRequest(
  req: IncomingMessage,
  res: ServerResponse,
  options: WebUiOptions,
  busy: boolean,
): Promise<void> {
  if (busy) {
    sendJson(res, 409, {
      ok: false,
      message: "Wait for the current operation before changing provider credentials.",
    });
    return;
  }
  try {
    const action = ProviderAuthActionSchema.parse(await readJsonBody(req));
    const result = await applyWebUiProviderAuthAction(options.config, action, {
      activateProvider: options.activateProvider,
    });
    sendJson(res, result.ok ? 200 : 400, {
      ok: result.ok,
      ...(result.providerId ? { providerId: result.providerId } : {}),
      ...(result.discoveredModels !== undefined
        ? { discoveredModels: result.discoveredModels }
        : {}),
      ...(result.message ? { message: redactSecrets(result.message).slice(0, 500) } : {}),
    });
  } catch (error: unknown) {
    sendJson(res, webRequestErrorStatus(error), {
      ok: false,
      message: safeWebErrorMessage(error),
    });
  }
}
