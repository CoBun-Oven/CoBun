const SECRET_PATTERNS: Array<{ pattern: RegExp; replacement: string }> = [
  {
    pattern: /\bsk-ant-[a-z0-9]+-[a-zA-Z0-9_\-]{40,}\b/gi,
    replacement: "sk-ant-***REDACTED***",
  },
  {
    pattern: /\bsk-(?:(?:proj|svcacct|live|test)-)?[A-Za-z0-9_-]{20,}\b/g,
    replacement: "sk-***REDACTED***",
  },
  {
    pattern: /Bearer\s+([a-zA-Z0-9_\-\.~+\/]+=*)/gi,
    replacement: "Bearer ***REDACTED***",
  },
  {
    pattern: /\brk-[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g,
    replacement: "rk-***REDACTED***",
  },
  {
    pattern: /-----BEGIN [A-Z ]+-----[\s\S]+?-----END [A-Z ]+-----/g,
    replacement: "***PRIVATE_KEY_REDACTED***",
  },
  {
    pattern:
      /\b((?:mongodb(?:\+srv)?|postgres(?:ql)?|mysql|rediss?|amqps?|https?):\/\/[^:\s/@]+:)([^@\s]+)(@)/gi,
    replacement: "$1***REDACTED***$3",
  },
  {
    // AWS access key ids (permanent AKIA / temporary ASIA).
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    replacement: "***AWS_KEY_REDACTED***",
  },
  {
    // GitHub personal/OAuth/server/refresh tokens and fine-grained PATs.
    pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
    replacement: "gh*_***REDACTED***",
  },
  {
    pattern: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/g,
    replacement: "github_pat_***REDACTED***",
  },
  {
    // Slack bot/app/user/legacy tokens.
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
    replacement: "xox*-***REDACTED***",
  },
  {
    // Three-part JWTs (header always decodes from "eyJ").
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replacement: "***JWT_REDACTED***",
  },
  {
    pattern: /\bnpm_[A-Za-z0-9]{30,}\b/g,
    replacement: "npm_***REDACTED***",
  },
  {
    // Google API keys.
    pattern: /\b(?:AIza[0-9A-Za-z_-]{35}|AQ\.[0-9A-Za-z_-]{30,})(?![0-9A-Za-z_-])/g,
    replacement: "***GOOGLE_KEY_REDACTED***",
  },
  {
    // Stripe secret/restricted keys (publishable pk_ keys are not secrets).
    pattern: /\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
    replacement: "***STRIPE_KEY_REDACTED***",
  },
  {
    // Env-style assignments: API_KEY=..., MY_SERVICE_TOKEN: "...".
    // Uppercase variable names only, to avoid rewriting ordinary prose/code.
    pattern:
      /\b([A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?)[A-Z0-9_]*)(\s*[=:]\s*)(["']?)[^\s"']{8,}\3/g,
    replacement: "$1$2$3***REDACTED***$3",
  },
];

const POTENTIAL_SECRET_CLUE =
  /(?:sk[-_]|rk[-_]|bearer\s|-----BEGIN |:\/\/|A[KS]IA|gh[pousr]_|github_pat_|xox[baprs]-|eyJ|npm_|AIza|AQ\.|(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)[A-Z0-9_]*\s*[=:])/i;
const MIN_BUILTIN_SECRET_LENGTH = 8;

const REGISTERED_SECRET_LIMIT = 256;
const registeredSecrets = new Map<string, number>();
let sortedRegisteredSecrets: string[] = [];
let minRegisteredSecretLength = Infinity;

function refreshSortedSecrets(): void {
  sortedRegisteredSecrets = [...registeredSecrets.keys()].sort(
    (left, right) => right.length - left.length,
  );
  minRegisteredSecretLength = sortedRegisteredSecrets.length > 0
    ? sortedRegisteredSecrets[sortedRegisteredSecrets.length - 1].length
    : Infinity;
}

/** Register an opaque credential so redaction does not depend on its format. */
export function registerSecretForRedaction(secret: string): void {
  const normalized = secret.trim();
  if (normalized.length < 6) return;
  const references = registeredSecrets.get(normalized);
  if (references !== undefined) {
    registeredSecrets.set(normalized, references + 1);
    return;
  }
  if (registeredSecrets.size >= REGISTERED_SECRET_LIMIT) {
    const oldest = registeredSecrets.keys().next().value;
    if (typeof oldest === "string") registeredSecrets.delete(oldest);
  }
  registeredSecrets.set(normalized, 1);
  refreshSortedSecrets();
}

/** Forget an opaque credential after it is deleted or the credential cache closes. */
export function unregisterSecretForRedaction(secret: string): void {
  const normalized = secret.trim();
  const references = registeredSecrets.get(normalized);
  if (references === undefined) return;
  if (references <= 1) {
    registeredSecrets.delete(normalized);
    refreshSortedSecrets();
  } else {
    registeredSecrets.set(normalized, references - 1);
  }
}

export function redactSecrets(text: string): string {
  if (!text) return text;
  let redacted = text;
  if (redacted.length >= minRegisteredSecretLength) {
    for (const secret of sortedRegisteredSecrets) {
      if (redacted.length >= secret.length && redacted.includes(secret)) {
        redacted = redacted.replaceAll(secret, "***REDACTED***");
      }
    }
  }
  if (
    redacted.length < MIN_BUILTIN_SECRET_LENGTH
    || !POTENTIAL_SECRET_CLUE.test(redacted)
  ) {
    return redacted;
  }
  for (const { pattern, replacement } of SECRET_PATTERNS) {
    redacted = redacted.replace(pattern, replacement);
  }
  return redacted;
}

/** Redact every string in an event/tool payload without mutating the source. */
export function redactSensitiveValue(value: unknown): unknown {
  return redactUnknown(value, new WeakSet<object>());
}

function redactUnknown(value: unknown, seen: WeakSet<object>): unknown {
  if (typeof value === "string") return redactSecrets(value);
  if (Array.isArray(value))
    return value.map((item) => redactUnknown(item, seen));
  if (!value || typeof value !== "object") return value;
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  const redacted: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    redacted[key] = redactUnknown(item, seen);
  }
  seen.delete(value);
  return redacted;
}
