import type { ServerResponse } from "node:http";
import { redactSecrets } from "@cobun-oven/shared";
import { ProviderAuthActionSchema } from "../../workspace-protocol/ProviderAuth.js";
import { applyWebUiProviderAuthAction } from "../providers/ProviderAuthService.js";
import type { WebUiOptions } from "./WebUiContracts.js";
import { sendJson } from "./WebUiHttp.js";
import { safeWebErrorMessage, webRequestErrorStatus } from "./WebUiSecurity.js";

/** Handle authenticated POST /api/provider requests inside WebUiRuntime. */
export async function handleWebUiProviderAuthRequest(
  body: unknown,
  res: ServerResponse,
  options: WebUiOptions,
): Promise<void> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  res.once("close", cancel);
  const finish = (status: number, payload: unknown) => {
    if (controller.signal.aborted) return;
    if (res.headersSent) res.end(JSON.stringify(payload));
    else sendJson(res, status, payload);
  };
  try {
    const action = ProviderAuthActionSchema.parse(body);
    const result = await applyWebUiProviderAuthAction(options.config, action, {
      signal: controller.signal,
      activateProvider: options.activateProvider,
      onDeviceCode(code) {
        // Only the requesting window needs the pairing prompt. Never broadcast or persist it.
        if (controller.signal.aborted || res.headersSent) return;
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
          "X-Content-Type-Options": "nosniff",
          "X-CoBun-Pairing-Code": code,
        });
        res.write(" ");
      },
    });
    if (controller.signal.aborted) return;
    finish(result.ok ? 200 : 400, {
      ok: result.ok,
      ...(result.catalog ? { catalog: result.catalog } : {}),
      ...(result.firstSignIn ? { firstSignIn: true } : {}),
      ...(result.providerId ? { providerId: result.providerId } : {}),
      ...(result.discoveredModels !== undefined
        ? { discoveredModels: result.discoveredModels }
        : {}),
      ...(result.message ? { message: redactSecrets(result.message).slice(0, 500) } : {}),
    });
  } catch (error: unknown) {
    finish(webRequestErrorStatus(error), {
      ok: false,
      message: safeWebErrorMessage(error),
    });
  } finally {
    res.off("close", cancel);
  }
}
