import { type CoBunLanguage, localizeCoBun } from "@cobun-oven/config";

const messages = {
  browser: [
    "Could not open the sign-in page. Try again in CoBun.",
    "无法打开授权页，请回到 CoBun 重试。",
    "無法開啟授權頁，請回到 CoBun 重試。",
  ],
  timeout: [
    "Sign-in timed out. Start again in CoBun.",
    "授权超时，请回到 CoBun 重新登录。",
    "授權逾時，請回到 CoBun 重新登入。",
  ],
  cancelled: [
    "Sign-in was cancelled.",
    "已取消登录。",
    "已取消登入。",
  ],
  callback: [
    "Invalid authorization response. Start again in CoBun.",
    "授权回调无效，请回到 CoBun 重新登录。",
    "授權回呼無效，請回到 CoBun 重新登入。",
  ],
  exchange: [
    "Could not exchange the authorization code. Check your connection and sign in again.",
    "授权码兑换失败，请检查网络后重新登录。",
    "授權碼兌換失敗，請檢查網路後重新登入。",
  ],
  plan: [
    "ChatGPT plan access was not granted. Allow plan access when signing in.",
    "未获得 ChatGPT 套餐权限，请重新登录并允许使用套餐额度。",
    "未取得 ChatGPT 方案權限，請重新登入並允許使用方案額度。",
  ],
  identity: [
    "Account verification failed. Sign in again with the original ChatGPT account.",
    "身份验证失败，请使用原 ChatGPT 账户重新登录。",
    "身分驗證失敗，請使用原 ChatGPT 帳戶重新登入。",
  ],
  catalog: [
    "Could not load models. Check your connection and retry.",
    "无法获取模型列表，请检查网络后重试。",
    "無法取得模型清單，請檢查網路後重試。",
  ],
  empty: [
    "No models are available for this ChatGPT account. Check your plan permissions.",
    "当前 ChatGPT 账户没有可用模型，请检查套餐权限。",
    "目前的 ChatGPT 帳戶沒有可用模型，請檢查方案權限。",
  ],
  storage: [
    "Could not save the connection. Check local credentials and retry.",
    "无法保存连接，请检查本机凭据存储后重试。",
    "無法儲存連線，請檢查本機憑證儲存後重試。",
  ],
} as const;

/** Only fixed, localized messages may leave the authorization flow. */
export class SignInError extends Error {
  constructor(readonly reason: keyof typeof messages) {
    super(messages[reason][0]);
  }

  describe(language: CoBunLanguage) {
    const [en, zh, tw] = messages[this.reason];
    return localizeCoBun(language, en, zh, tw);
  }
}
