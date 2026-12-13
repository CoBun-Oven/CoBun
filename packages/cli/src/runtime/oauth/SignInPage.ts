import { randomBytes } from "node:crypto";
import type { ServerResponse } from "node:http";
import { type CoBunLanguage, getCoBunLanguageTag, localizeCoBun } from "@cobun-oven/config";
import { signInStyle } from "./SignInStyle.js";
import { signInArtwork, type SignInProvider } from "./SignInMarks.js";
import type { SignInError } from "./SignInError.js";

/** Stream a single result page without sending the code or the upstream response to the DOM. */
export function startSignInPage(
  res: ServerResponse,
  language: CoBunLanguage,
  provider: SignInProvider = "ChatGPT",
  desktop = process.env.COBUN_DESKTOP_RUNTIME === "1",
) {
  const nonce = randomBytes(18).toString("base64");
  const t = (en: string, zh: string, tw: string) => localizeCoBun(language, en, zh, tw);
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader(
    "Content-Security-Policy",
    `default-src 'none'; img-src data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'`,
  );
  res.write(`<!doctype html><html lang="${getCoBunLanguageTag(language)}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>CoBun · ${provider}</title>
<script nonce="${nonce}">history.replaceState(null, "", "/auth/callback")</script>
<style nonce="${nonce}">${signInStyle}</style></head><body><main aria-live="polite" aria-atomic="true">
${signInArtwork(provider)}
<section class="pending"><h1>${
  t("Connecting to " + provider + "…", "正在连接 " + provider + "…", "正在連接 " + provider + "…")
}</h1>
<p>${
  t(
    "Checking your account and available models",
    "正在验证账户并获取可用模型",
    "正在驗證帳戶並取得可用模型",
  )
}</p></section>`);
  return (failure?: SignInError) => {
    if (res.destroyed || res.writableEnded) return;
    const cancelled = failure?.reason === "cancelled";
    const title = cancelled ? t("Sign-in cancelled", "已取消登录", "已取消登入") : failure
      ? t(provider + " not connected", "未连接 " + provider, "未連接 " + provider)
      : t(
        "Fresh out of the oven — let’s chat",
        "小面包出炉了，趁热开聊吧",
        "小麵包出爐了，趁熱開聊吧",
      );
    const note = cancelled
      ? t("Your connections are unchanged", "原有连接保持不变", "原有連線保持不變")
      : failure?.describe(language);
    const state = cancelled ? "cancelled" : failure ? "failed" : "connected";
    const label = failure ? "" : ` aria-label="${
      t(
        provider + " sign-in successful",
        provider + " 授权成功",
        provider + " 授權成功",
      )
    }"`;
    const hint = failure ? "" : t("Still here?", "咦，咋还没动静，", "咦，怎麼還沒動靜，");
    const back = t("Return to CoBun", "返回 CoBun", "返回 CoBun");
    const action = desktop
      ? `<div class="return">${hint}<a href="cobun://oauth/return" aria-label="${back}">${
        failure ? back : t("Click here", "点点我吧", "點點我吧")
      }
<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
<path d="M3.5 12.5l9-9m-8 0h8v8"/></svg></a></div>`
      : "";
    res.end(`<section class="${state}"${label}>
<h1>${title}</h1>${note ? `<p>${note}</p>` : ""}${action}</section></main></body></html>`);
  };
}
