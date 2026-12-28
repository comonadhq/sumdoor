import { createMiddleware } from "hono/factory";
import { routePath } from "hono/route";
import pino, { type DestinationStream, type Logger } from "pino";

const REDACTED = "[REDACTED]";

// Source: B04/S1 (DZ-81: no email, amount, account identifier, credential, or client IP in logs).
export const LOG_REDACT_PATHS: readonly string[] = [
  "file",
  "*.file",
  "email",
  "*.email",
  "authorization",
  "*.authorization",
  "cookie",
  "*.cookie",
  "set-cookie",
  'headers["set-cookie"]',
  "token",
  "*.token",
  "apiKey",
  "*.apiKey",
  "api_key",
  "*.api_key",
  "accessToken",
  "*.accessToken",
  "access_token",
  "*.access_token",
  "refreshToken",
  "*.refreshToken",
  "refresh_token",
  "*.refresh_token",
  "password",
  "*.password",
  "secret",
  "*.secret",
  "amount",
  "*.amount",
  "amount_minor",
  "*.amount_minor",
  "amountMinor",
  "*.amountMinor",
  "balance",
  "*.balance",
  "iban",
  "*.iban",
  "accountNumber",
  "*.accountNumber",
  "account_number",
  "*.account_number",
  "sortCode",
  "*.sortCode",
  "sort_code",
  "*.sort_code",
  "ip",
  "*.ip",
  "clientIp",
  "*.clientIp",
  "client_ip",
  "*.client_ip",
  "remoteAddress",
  "*.remoteAddress",
  'headers["fly-client-ip"]',
  'headers["x-forwarded-for"]',
  'headers["x-real-ip"]',
  'headers["x-internal-key"]',
  'headers["x-api-key"]',
  "headers.authorization",
  "headers.cookie",
  'req.headers["fly-client-ip"]',
  'req.headers["x-forwarded-for"]',
  'req.headers["x-real-ip"]',
  'req.headers["x-internal-key"]',
  'req.headers["x-api-key"]',
  "req.headers.authorization",
  "req.headers.cookie",
];

const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const BEARER_PATTERN = /\bBearer\s+\S+/gi;
const SUMDOOR_TOKEN_PATTERN =
  /\bsumdoor_(?:(?:pat|at|rt|code)_[A-Za-z0-9_-]+|cfm_[A-Za-z0-9_.-]+)\b/g;
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const CURRENCY_AMOUNT_PATTERN =
  /(?:[£$€]\s*[+-]?\d[\d,]*(?:\.\d+)?|\b(?:GBP|USD|EUR|CAD)\s+[+-]?\d[\d,]*(?:\.\d+)?\b|[+-]?\b\d[\d,]*(?:\.\d+)?\s+(?:GBP|USD|EUR|CAD)\b)/g;
const IBAN_PATTERN = /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g;
const SORT_CODE_PATTERN = /\b\d{2}-\d{2}-\d{2}\b/g;
const ACCOUNT_DIGITS_PATTERN = /(?<![0-9a-fA-F-])\b\d{8,19}\b(?![0-9a-fA-F-])/g;
const IPV4_PATTERN = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g;
const IPV6_PATTERN =
  /(?:\b(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}\b|\b(?:[0-9a-f]{1,4}:){1,7}:[0-9a-f:]*(?=\s|$|[^\w:])|::(?:[0-9a-f]{1,4}:){0,5}[0-9a-f]{1,4}\b)/gi;

const SENSITIVE_KEY_PATTERN =
  /^(?:file|email|authorization|cookie|set-cookie|token|apikey|api_key|accesstoken|access_token|refreshtoken|refresh_token|password|secret|amount|.*_minor|.*minor|balance|iban|accountnumber|account_number|sortcode|sort_code|ip|clientip|client_ip|remoteaddress|remote_addr|fly-client-ip|x-forwarded-for|x-real-ip|x-internal-key|x-api-key)$/i;

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key);
}

export function scrubSensitiveText(input: string): string {
  return input
    .replace(BEARER_PATTERN, `Bearer ${REDACTED}`)
    .replace(SUMDOOR_TOKEN_PATTERN, REDACTED)
    .replace(JWT_PATTERN, REDACTED)
    .replace(EMAIL_PATTERN, REDACTED)
    .replace(CURRENCY_AMOUNT_PATTERN, REDACTED)
    .replace(IBAN_PATTERN, REDACTED)
    .replace(SORT_CODE_PATTERN, REDACTED)
    .replace(IPV4_PATTERN, REDACTED)
    .replace(IPV6_PATTERN, REDACTED)
    .replace(ACCOUNT_DIGITS_PATTERN, REDACTED);
}

export function scrubSensitiveValue(
  value: unknown,
  seen: WeakSet<object> = new WeakSet(),
): unknown {
  if (typeof value === "string") return scrubSensitiveText(value);
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Date) return value.toISOString();
  if (seen.has(value)) return REDACTED;
  seen.add(value);
  try {
    if (value instanceof Error) {
      const out: Record<string, unknown> = {
        name: value.name,
        message: scrubSensitiveText(value.message),
      };
      if (value.stack !== undefined) {
        out.stack = scrubSensitiveText(value.stack);
      }
      if (value.cause !== undefined) {
        out.cause = scrubSensitiveValue(value.cause, seen);
      }
      for (const [key, entry] of Object.entries(value)) {
        out[key] = SENSITIVE_KEY_PATTERN.test(key) ? REDACTED : scrubSensitiveValue(entry, seen);
      }
      return out;
    }
    if (Array.isArray(value)) {
      return value.map((entry) => scrubSensitiveValue(entry, seen));
    }
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      out[key] = SENSITIVE_KEY_PATTERN.test(key) ? REDACTED : scrubSensitiveValue(entry, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

function scrubSerializedJsonLine(line: string): string {
  const hasTrailingNewline = line.endsWith("\n");
  const trimmed = hasTrailingNewline ? line.slice(0, -1) : line;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    const scrubbed = scrubSensitiveValue(parsed);
    return `${JSON.stringify(scrubbed)}${hasTrailingNewline ? "\n" : ""}`;
  } catch {
    return `${scrubSensitiveText(trimmed)}${hasTrailingNewline ? "\n" : ""}`;
  }
}

export function createApiLogger(destination?: DestinationStream): Logger {
  return pino(
    {
      level: "info",
      base: { service: "api" },
      timestamp: pino.stdTimeFunctions.isoTime,
      redact: {
        paths: [...LOG_REDACT_PATHS],
        censor: REDACTED,
      },
      formatters: {
        log(object) {
          const scrubbed = scrubSensitiveValue(object);
          return typeof scrubbed === "object" && scrubbed !== null && !Array.isArray(scrubbed)
            ? Object.fromEntries(Object.entries(scrubbed))
            : {};
        },
      },
      hooks: {
        streamWrite(line) {
          return scrubSerializedJsonLine(line);
        },
      },
    },
    destination,
  );
}

export function requestLoggerMiddleware(logger: Logger) {
  return createMiddleware<{ Variables: { requestId?: string } }>(async (c, next) => {
    const started = performance.now();
    await next();
    logger.info({
      event: "http_request",
      requestId: c.get("requestId") ?? "unknown",
      method: c.req.method,
      route: routePath(c),
      status: c.res.status,
      durationMs: Math.max(0, Math.round(performance.now() - started)),
    });
  });
}
