// Source: ADR 0006 D7 (CLI exit codes: 0 success, 1 error, 2 usage, 3 auth, 4 confirmation declined).
export const EXIT_CODES = {
  OK: 0,
  ERROR: 1,
  USAGE: 2,
  AUTH: 3,
  DECLINED: 4,
} as const;

export type ExitCode = (typeof EXIT_CODES)[keyof typeof EXIT_CODES];

export type CliErrorOptions = Readonly<{
  readonly code?: string | undefined;
  readonly reason?: string | undefined;
  readonly retryAfterSeconds?: number | undefined;
  readonly requiredScope?: string | undefined;
  readonly requestId?: string | undefined;
  readonly hint?: string | undefined;
}>;

/** Typed CLI failure carrying ADR 0006 D7's exit code and structured API error metadata. */
export class CliError extends Error {
  override readonly name = "CliError";
  readonly exitCode: ExitCode;
  readonly code?: string;
  readonly reason?: string;
  readonly retryAfterSeconds?: number;
  readonly requiredScope?: string;
  readonly requestId?: string;
  readonly hint?: string;

  constructor(exitCode: ExitCode, message: string, options: CliErrorOptions = {}) {
    super(message);
    this.exitCode = exitCode;
    if (options.code !== undefined) this.code = options.code;
    if (options.retryAfterSeconds !== undefined) this.retryAfterSeconds = options.retryAfterSeconds;
    if (options.reason !== undefined) this.reason = options.reason;
    if (options.requiredScope !== undefined) this.requiredScope = options.requiredScope;
    if (options.requestId !== undefined) this.requestId = options.requestId;
    if (options.hint !== undefined) this.hint = options.hint;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  if (!Object.hasOwn(record, key)) return undefined;
  const value = record[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function camelToFlag(field: string): string {
  return `--${field.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`;
}

/** Converts a BAD_REQUEST reason such as `homeCountry: unknown country` into a CLI flag hint. */
export function flagHintFromReason(reason: string | undefined): string | undefined {
  if (reason === undefined) return undefined;
  const match = /^([a-z][a-zA-Z0-9]*)\s*:/.exec(reason.trim());
  const field = match?.[1];
  if (field === undefined) return undefined;
  return `Check flag ${camelToFlag(field)}`;
}

/** Maps a REST API error status and JSON body into a CliError with ADR 0006 D7 exit codes. */
export function cliErrorFromApiFailure(
  status: number,
  body: unknown,
  retryAfter?: string | null,
): CliError {
  const record = isRecord(body) ? body : {};
  const error = stringField(record, "error") ?? `Request failed with HTTP ${status}`;
  const code = stringField(record, "code");
  const reason = stringField(record, "reason");
  const requiredScope = stringField(record, "requiredScope");
  const requestId = stringField(record, "requestId");

  if (status === 401 || status === 403 || code === "UNAUTHORIZED" || code === "SCOPE_REQUIRED") {
    return new CliError(EXIT_CODES.AUTH, error, { code, reason, requiredScope, requestId });
  }
  if (status === 412 || code === "CONFIRM_REQUIRED") {
    return new CliError(EXIT_CODES.DECLINED, error, { code, reason, requestId });
  }
  if (status === 400 || code === "BAD_REQUEST") {
    return new CliError(EXIT_CODES.USAGE, error, {
      code,
      reason,
      requestId,
      hint: flagHintFromReason(reason),
    });
  }
  const delay = record.retryAfterSeconds ?? Number(retryAfter);
  const retryAfterSeconds =
    status === 429 && typeof delay === "number" && Number.isSafeInteger(delay) && delay > 0
      ? delay
      : undefined;
  return new CliError(EXIT_CODES.ERROR, error, { code, reason, requestId, retryAfterSeconds });
}
