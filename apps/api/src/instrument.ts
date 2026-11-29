import * as Sentry from "@sentry/bun";
import { isSensitiveKey, scrubSensitiveText, scrubSensitiveValue } from "./logger";

type SentryEnv = Readonly<{
  NODE_ENV?: string | undefined;
  SENTRY_DSN?: string | undefined;
  NECH_BUILD_SHA?: string | undefined;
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
  const scrubbed = scrubSensitiveValue(value);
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
    if (isSensitiveKey(key)) {
      cleaned[key] = "[REDACTED]";
    } else if (typeof value === "string") {
      cleaned[key] = scrubSensitiveText(value);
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
    next.message = scrubSensitiveText(next.message);
  }
  if (typeof next.transaction === "string") {
    next.transaction = scrubSensitiveText(next.transaction);
  }
  if (next.logentry !== undefined) {
    next.logentry = {
      ...next.logentry,
      message:
        typeof next.logentry.message === "string"
          ? scrubSensitiveText(next.logentry.message)
          : next.logentry.message,
      params: Array.isArray(next.logentry.params)
        ? next.logentry.params.map((entry) => scrubSensitiveValue(entry))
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
      data: scrubSensitiveValue(next.request.data),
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
        value: typeof entry.value === "string" ? scrubSensitiveText(entry.value) : entry.value,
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
      message:
        typeof crumb.message === "string" ? scrubSensitiveText(crumb.message) : crumb.message,
      data: scrubRecord(crumb.data),
    }));
  }
  if (next.extra !== undefined) {
    next.extra = scrubRecord(next.extra);
  }
  if (next.tags !== undefined) {
    const cleanTags: Record<string, string | number | boolean> = {};
    for (const [key, value] of Object.entries(next.tags)) {
      if (isSensitiveKey(key)) {
        cleanTags[key] = "[REDACTED]";
      } else if (typeof value === "string") {
        cleanTags[key] = scrubSensitiveText(value);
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
  context: { readonly requestId: string; readonly sqlstate?: string | null },
): void {
  const tags: Record<string, string> = { requestId: context.requestId };
  if (context.sqlstate !== undefined && context.sqlstate !== null) {
    tags.sqlstate = context.sqlstate;
  }
  Sentry.captureException(error, { tags });
}

export function initInstrumentation(env: SentryEnv): boolean {
  if (!shouldInitSentry(env)) return false;
  Sentry.init({
    dsn: env.SENTRY_DSN?.trim(),
    release: env.NECH_BUILD_SHA?.trim() || undefined,
    sendDefaultPii: false,
    beforeSend: (event) => scrubSentryEvent(event),
    integrations: (defaults) =>
      defaults.filter((integration) => !integration.name.toLowerCase().includes("replay")),
  });
  return true;
}
