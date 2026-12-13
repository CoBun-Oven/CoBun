import { type CoBunLanguage, localizeCoBun } from "@cobun-oven/config";
import { isProviderError } from "@cobun-oven/model-providers";

/** Only fixed categories may cross the boundary from an upstream error into chat history. */
export function chatFailureCode(error: unknown) {
  if (!isProviderError(error)) return "unknown";
  switch (error.code) {
    case "MISSING_API_KEY":
      return "missing_key";
    case "AUTH":
      return error.status === 403 ? "access" : "auth";
    case "QUOTA":
      return "quota";
    case "RATE_LIMIT":
      return "rate";
    case "CONTEXT_WINDOW_EXCEEDED":
      return "context";
    case "INVALID_REQUEST":
      return error.status === 404 ? "endpoint" : "request";
    case "TRANSPORT":
      return "connection";
    case "TIMEOUT":
      return "timeout";
    case "SERVER":
    case "OVERLOADED":
      return "unavailable";
    case "OUTPUT_LIMIT":
      return "output";
    case "EMPTY_RESPONSE":
      return "empty";
    case "STREAM_CLOSED":
    case "MALFORMED_RESPONSE":
      return "stream";
    default:
      return "unknown";
  }
}

/** Render from a closed set even for imported sessions. Never echo stored or upstream text. */
export function describeChatFailure(code: unknown, language: CoBunLanguage = "en") {
  const t = (en: string, zh: string, tw: string) => localizeCoBun(language, en, zh, tw);
  switch (code) {
    case "missing_key":
      return t(
        "Add an API key for this provider or choose a connected model.",
        "当前供应商未配置密钥，请添加 API 密钥或切换到已连接的模型。",
        "目前供應商尚未設定金鑰，請新增 API 金鑰或切換到已連線的模型。",
      );
    case "auth":
      return t(
        "Authentication failed. Check your key or sign in again.",
        "身份验证失败，请检查密钥或重新登录。",
        "身分驗證失敗，請檢查金鑰或重新登入。",
      );
    case "access":
      return t(
        "Access denied. Check whether your account can use this model.",
        "访问被拒绝，请确认账户有权使用此模型。",
        "存取遭拒，請確認帳戶有權使用此模型。",
      );
    case "quota":
      return t(
        "Check your balance or usage limit.",
        "请检查账户余额或用量上限。",
        "請檢查帳戶餘額或用量上限。",
      );
    case "rate":
      return t(
        "Rate limit reached. Try again later.",
        "已达到请求频率限制，请稍后重试。",
        "已達到請求頻率限制，請稍後重試。",
      );
    case "context":
      return t(
        "The conversation is too long. Shorten the message or start a new chat.",
        "对话过长，请缩短消息或新建对话。",
        "對話過長，請縮短訊息或新增對話。",
      );
    case "endpoint":
      return t(
        "Check the provider URL and model name.",
        "请检查供应商地址和模型名称。",
        "請檢查供應商網址和模型名稱。",
      );
    case "request":
      return t(
        "The request is unsupported. Check the model and attachments.",
        "请求不受支持，请检查模型和附件。",
        "請求不受支援，請檢查模型和附件。",
      );
    case "connection":
      return t(
        "Could not reach the provider. Check your network and provider URL.",
        "无法连接供应商，请检查网络和供应商地址。",
        "無法連線至供應商，請檢查網路和供應商網址。",
      );
    case "timeout":
      return t(
        "The request timed out.",
        "请求超时，请稍后重试。",
        "請求逾時，請稍後重試。",
      );
    case "unavailable":
      return t(
        "The provider is temporarily unavailable. Try again later.",
        "供应商暂时不可用，请稍后重试。",
        "供應商暫時無法使用，請稍後重試。",
      );
    case "output":
      return t("The reply reached the output limit.", "回复已达到输出上限。", "回覆已達輸出上限。");
    case "empty":
      return t(
        "The model returned no text. Try another model.",
        "模型未返回文字，请尝试其他模型。",
        "模型未傳回文字，請嘗試其他模型。",
      );
    case "stream":
      return t(
        "The reply was incomplete. Check the connection and try again.",
        "回复未完整接收，请检查网络后重试。",
        "回覆未完整接收，請檢查網路後重試。",
      );
    default:
      return t(
        "Could not finish this reply. Please try again.",
        "未能完成本次回复，请重试。",
        "未能完成本次回覆，請重試。",
      );
  }
}
