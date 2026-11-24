import { createMiddleware } from "hono/factory";
import { routePath } from "hono/route";
import pino, { type DestinationStream, type Logger } from "pino";

const REDACTED = "[REDACTED]";

// Source: B04/S1 (DZ-81: no email, amount, account identifier, credential, or client IP in logs).
export const LOG_REDACT_PATHS: readonly string[] = [
  "email",
  "*.email",
  "authorization",
  "*.authorization",
  "cookie",
  "*.cookie",
  "token",
  "*.token",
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
  "headers.authorization",
  "headers.cookie",
  'req.headers["fly-client-ip"]',
  'req.headers["x-forwarded-for"]',
  "req.headers.authorization",
  "req.headers.cookie",
];

const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const CURRENCY_AMOUNT_PATTERN =
  /(?:[£$€]\s*\d[\d,]*(?:\.\d+)?|\b(?:GBP|USD|EUR|CAD)\s+\d[\d,]*(?:\.\d+)?\b|\b\d[\d,]*(?:\.\d+)?\s+(?:GBP|USD|EUR|CAD)\b)/g;
const IBAN_PATTERN = /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g;
const SORT_CODE_PATTERN = /\b\d{2}-\d{2}-\d{2}\b/g;
const ACCOUNT_DIGITS_PATTERN = /(?<![0-9a-fA-F-])\b\d{8,19}\b(?![0-9a-fA-F-])/g;
const IPV4_PATTERN = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g;
const IPV6_PATTERN =
  /(?:\b(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}\b|\b(?:[0-9a-f]{1,4}:){1,7}:[0-9a-f:]*(?=\s|$|[^\w:])|::(?:[0-9a-f]{1,4}:){0,5}[0-9a-f]{1,4}\b)/gi;

const SENSITIVE_KEY_PATTERN =
  /^(?:email|authorization|cookie|token|password|secret|amount|amount_minor|amountminor|balance|iban|accountnumber|account_number|sortcode|sort_code|ip|clientip|client_ip|remoteaddress|fly-client-ip|x-forwarded-for)$/i;

export function scrubSensitiveText(input: string): string {
  return input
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
  if (seen.has(value)) return REDACTED;
  seen.add(value);
  if (value instanceof Error) {
    const out: Record<string, unknown> = {
      name: value.name,
      message: scrubSensitiveText(value.message),
    };
    if (value.stack !== undefined) {
      out.stack = scrubSensitiveText(value.stack);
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
}

export function createApiLogger(destination?: DestinationStream): Logger {
  return pino(
    {
      level: "info",
      base: { service: "api" },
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
          return scrubSensitiveText(line);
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
