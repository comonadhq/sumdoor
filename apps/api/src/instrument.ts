import * as Sentry from "@sentry/bun";

import { isSensitiveKey, scrubSensitiveText } from "./logger";

type SentryEnv = Readonly<{
  NODE_ENV?: string | undefined;
  SENTRY_DSN?: string | undefined;
  SUMDOOR_BUILD_SHA?: string | undefined;
}>;

const STRIPPED_HEADERS: ReadonlySet<string> = new Set([
  "authorization",
  "cookie",
  "set-cookie",
  "fly-client-ip",
  "x-forwarded-for",
  "x-real-ip",
  "x-internal-key",
  "x-api-key",
]);

const QUERY_ERROR_TYPES: ReadonlySet<string> = new Set(["DrizzleQueryError", "PostgresError"]);
const SENTRY_SENSITIVE_KEYS: ReadonlySet<string> = new Set([
  "query",
  "params",
  "parameters",
  "detail",
  "sql",
  "statement",
]);
const QUERY_ERROR_MESSAGE = /\bFailed query:|Key\s*\([^)]+\)\s*=\s*\(/i;
const SAFE_ERROR_NAME = /^[A-Za-z0-9_$.]{1,64}$/;
const STACK_FRAME_LINE = /^\s+at\s+(?:.+:\d+(?::\d+)?\)?|.*\[native code\])$/;

function isSentrySensitiveKey(key: string): boolean {
  return isSensitiveKey(key) || SENTRY_SENSITIVE_KEYS.has(key.toLowerCase());
}

function scrubSentryText(text: string): string {
  return QUERY_ERROR_MESSAGE.test(text) ? "[REDACTED_QUERY_ERROR]" : scrubSensitiveText(text);
}

function scrubSentryValue(value: unknown, seen = new Set<unknown>()): unknown {
  if (typeof value === "string") return scrubSentryText(value);
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Date) return value.toISOString();
  if (seen.has(value)) return "[REDACTED]";
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => scrubSentryValue(item, seen));
    }
    if (value instanceof Error) {
      return {
        name: value.name,
        message: scrubSentryText(value.message),
      };
    }
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      out[key] = isSentrySensitiveKey(key) ? "[REDACTED]" : scrubSentryValue(entry, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

function isDatabaseError(error: unknown): boolean {
  const seen = new Set<unknown>();
  for (let at: unknown = error; at instanceof Error && !seen.has(at); at = at.cause) {
    seen.add(at);
    const ctorName = typeof at.constructor?.name === "string" ? at.constructor.name : "";
    if (
      QUERY_ERROR_TYPES.has(at.name) ||
      QUERY_ERROR_TYPES.has(ctorName) ||
      QUERY_ERROR_MESSAGE.test(at.message)
    ) {
      return true;
    }
    if ("query" in at || "params" in at || "parameters" in at) return true;
  }
  return false;
}

function extractStackFrames(error: Error): string[] {
  if (typeof error.stack !== "string") return [];
  const prefixWithName = `${error.name}: ${error.message}`;
  let tail: string;
  if (error.stack.startsWith(`${prefixWithName}\n`)) {
    tail = error.stack.slice(prefixWithName.length + 1);
  } else if (error.message !== "" && error.stack.startsWith(`${error.message}\n`)) {
    tail = error.stack.slice(error.message.length + 1);
  } else {
    const headerLines = Math.max(1, error.message.split("\n").length);
    tail = error.stack.split("\n").slice(headerLines).join("\n");
  }
  return tail.split("\n").filter((line) => STACK_FRAME_LINE.test(line));
}

function sanitizeCapturedError(error: unknown, sqlstate?: string | null): Error {
  const ctorName =
    error instanceof Error && typeof error.constructor?.name === "string"
      ? error.constructor.name
      : "";
  const rawName =
    error instanceof Error
      ? error.name !== "Error"
        ? error.name
        : ctorName !== ""
          ? ctorName
          : error.name
      : "Error";
  const name = SAFE_ERROR_NAME.test(rawName) ? rawName : "Error";
  const hasSqlstate = sqlstate !== undefined && sqlstate !== null;
  const message = hasSqlstate
    ? `Unhandled database error (${sqlstate})`
    : isDatabaseError(error)
      ? "Unhandled database error"
      : "Unhandled internal error";
  const sanitized = new Error(message);
  sanitized.name = name;
  const frames = error instanceof Error ? extractStackFrames(error) : [];
  sanitized.stack =
    frames.length > 0 ? `${name}: ${message}\n${frames.join("\n")}` : `${name}: ${message}`;
  return sanitized;
}

// Source: B04/S1 (Sentry runs only when NODE_ENV=production && SENTRY_DSN).
export function shouldInitSentry(env: SentryEnv): boolean {
  return env.NODE_ENV === "production" && (env.SENTRY_DSN?.trim() ?? "") !== "";
}

function scrubHeaders(
  headers: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (headers === undefined) return undefined;
  const cleaned: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (STRIPPED_HEADERS.has(key.toLowerCase())) continue;
    cleaned[key] = scrubSensitiveText(value);
  }
  return cleaned;
}

function scrubRequestUrl(rawUrl: string | undefined): string | undefined {
  if (rawUrl === undefined) return undefined;
  try {
    const parsed = new URL(rawUrl);
    parsed.username = "";
    parsed.password = "";
    parsed.search = "";
    parsed.hash = "";
    return scrubSensitiveText(parsed.toString());
  } catch {
    return scrubSensitiveText(rawUrl.split(/[?#]/)[0] ?? rawUrl);
  }
}

function scrubRecord(
  value: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (value === undefined) return undefined;
  const scrubbed = scrubSentryValue(value);
  return typeof scrubbed === "object" && scrubbed !== null && !Array.isArray(scrubbed)
    ? Object.fromEntries(Object.entries(scrubbed))
    : undefined;
}

function scrubContexts(contexts: Sentry.Event["contexts"]): Sentry.Event["contexts"] {
  if (contexts === undefined) return undefined;
  const out: NonNullable<Sentry.Event["contexts"]> = {};
  for (const [key, entry] of Object.entries(contexts)) {
    out[key] = scrubRecord(entry);
  }
  return out;
}

function scrubMechanismData(
  data: Record<string, string | boolean> | undefined,
): Record<string, string | boolean> | undefined {
  if (data === undefined) return undefined;
  const cleaned: Record<string, string | boolean> = {};
  for (const [key, value] of Object.entries(data)) {
    if (isSentrySensitiveKey(key)) {
      cleaned[key] = "[REDACTED]";
    } else if (typeof value === "string") {
      cleaned[key] = scrubSentryText(value);
    } else {
      cleaned[key] = value;
    }
  }
  return cleaned;
}

// Source: B04/S1 (sendDefaultPii: false, scrubbing beforeSend, no Replay).
export function scrubSentryEvent<T extends Sentry.Event>(event: T): T {
  const next: T = { ...event };
  if (typeof next.message === "string") {
    next.message = scrubSentryText(next.message);
  }
  if (typeof next.transaction === "string") {
    next.transaction = scrubSensitiveText(next.transaction);
  }
  if (next.logentry !== undefined) {
    next.logentry = {
      ...next.logentry,
      message:
        typeof next.logentry.message === "string"
          ? scrubSentryText(next.logentry.message)
          : next.logentry.message,
      params: Array.isArray(next.logentry.params)
        ? next.logentry.params.map((entry) => scrubSentryValue(entry))
        : next.logentry.params,
    };
  }
  if (next.user !== undefined) {
    next.user =
      next.user.id !== undefined ? { id: scrubSensitiveText(String(next.user.id)) } : undefined;
  }
  if (next.request !== undefined) {
    next.request = {
      ...next.request,
      url: scrubRequestUrl(next.request.url),
      cookies: undefined,
      env: undefined,
      headers: scrubHeaders(next.request.headers),
      query_string: undefined,
      data: typeof next.request.data === "string" ? undefined : scrubSentryValue(next.request.data),
    };
  }
  if (next.contexts !== undefined) {
    next.contexts = scrubContexts(next.contexts);
  }
  if (next.exception?.values !== undefined) {
    next.exception = {
      ...next.exception,
      values: next.exception.values.map((entry) => ({
        ...entry,
        value:
          typeof entry.value === "string"
            ? entry.type !== undefined && QUERY_ERROR_TYPES.has(entry.type)
              ? "[REDACTED_QUERY_ERROR]"
              : scrubSentryText(entry.value)
            : entry.value,
        ...(entry.mechanism !== undefined
          ? {
              mechanism: {
                ...entry.mechanism,
                data: scrubMechanismData(entry.mechanism.data),
              },
            }
          : {}),
      })),
    };
  }
  if (next.breadcrumbs !== undefined) {
    next.breadcrumbs = next.breadcrumbs.map((crumb) => ({
      ...crumb,
      message: typeof crumb.message === "string" ? scrubSentryText(crumb.message) : crumb.message,
      data: scrubRecord(crumb.data),
    }));
  }
  if (next.extra !== undefined) {
    next.extra = scrubRecord(next.extra);
  }
  if (next.tags !== undefined) {
    const cleanTags: Record<string, string | number | boolean> = {};
    for (const [key, value] of Object.entries(next.tags)) {
      if (isSentrySensitiveKey(key)) {
        cleanTags[key] = "[REDACTED]";
      } else if (typeof value === "string") {
        cleanTags[key] = scrubSentryText(value);
      } else if (typeof value === "number" || typeof value === "boolean") {
        cleanTags[key] = value;
      }
    }
    next.tags = cleanTags;
  }
  return next;
}

export function captureUnhandledException(
  error: unknown,
  context: {
    readonly requestId: string;
    readonly spaceId?: string;
    readonly sqlstate?: string | null;
  },
): void {
  const tags: Record<string, string> = { requestId: context.requestId };
  if (context.spaceId !== undefined) tags.spaceId = context.spaceId;
  if (context.sqlstate !== undefined && context.sqlstate !== null) {
    tags.sqlstate = context.sqlstate;
  }
  Sentry.captureException(sanitizeCapturedError(error, context.sqlstate), { tags });
}

export function initInstrumentation(env: SentryEnv): boolean {
  if (!shouldInitSentry(env)) return false;
  Sentry.init({
    dsn: env.SENTRY_DSN?.trim(),
    release: env.SUMDOOR_BUILD_SHA?.trim() || undefined,
    sendDefaultPii: false,
    beforeSend: (event) => scrubSentryEvent(event),
    integrations: (defaults) =>
      defaults.filter((integration) => !integration.name.toLowerCase().includes("replay")),
  });
  return true;
}
