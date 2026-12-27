import { TRPCError } from "@trpc/server";
import { type TRPC_ERROR_CODE_KEY, TRPC_ERROR_CODES_BY_KEY } from "@trpc/server/rpc";

import { captureUnhandledException } from "../instrument";
import type { Principal } from "./resolve-principal";
import { sqlstateOf } from "./sqlstate";

export { sqlstateOf };

export type ConfirmRequired = {
  readonly code: "CONFIRM_REQUIRED";
  readonly reason: string;
  readonly confirmToken: string;
  readonly expiresAt: string;
};

export type DoorError =
  | {
      readonly code:
        | "UNAUTHORIZED"
        | "FORBIDDEN"
        | "CAPABILITY_REQUIRED"
        | "NOT_FOUND"
        | "RATE_LIMITED"
        | "INTERNAL";
    }
  | { readonly code: "BAD_REQUEST"; readonly reason: string }
  | { readonly code: "CONFLICT"; readonly reason: string; readonly error?: string }
  | { readonly code: "SERVICE_UNAVAILABLE"; readonly reason?: string }
  | { readonly code: "SCOPE_REQUIRED"; readonly requiredScope: string | null }
  | ConfirmRequired;

export type ErrorBody = {
  readonly error: string;
  readonly code: DoorError["code"];
  readonly reason?: string;
  readonly requiredScope?: string;
  readonly requestId: string;
};

// Source: ADR 0006 D7.
const DOOR_CODES = {
  UNAUTHORIZED: { trpc: "UNAUTHORIZED", status: 401, error: "Authentication required" },
  FORBIDDEN: { trpc: "FORBIDDEN", status: 403, error: "Forbidden" },
  SCOPE_REQUIRED: { trpc: "FORBIDDEN", status: 403, error: "Scope required" },
  CAPABILITY_REQUIRED: { trpc: "FORBIDDEN", status: 403, error: "Capability required" },
  BAD_REQUEST: { trpc: "BAD_REQUEST", status: 400, error: "Invalid input" },
  NOT_FOUND: { trpc: "NOT_FOUND", status: 404, error: "Not found" },
  CONFLICT: { trpc: "CONFLICT", status: 409, error: "Conflict" },
  CONFIRM_REQUIRED: { trpc: "PRECONDITION_FAILED", status: 412, error: "Confirmation required" },
  RATE_LIMITED: { trpc: "TOO_MANY_REQUESTS", status: 429, error: "Too many requests" },
  SERVICE_UNAVAILABLE: { trpc: "SERVICE_UNAVAILABLE", status: 503, error: "Service unavailable" },
  INTERNAL: { trpc: "INTERNAL_SERVER_ERROR", status: 500, error: "Internal error" },
} as const satisfies Record<
  DoorError["code"],
  { trpc: TRPC_ERROR_CODE_KEY; status: number; error: string }
>;

// Source: DS-12.
const UNREADABLE_INPUT = "the input could not be read";

class DoorErrorCause extends Error {
  constructor(readonly doorError: DoorError) {
    super(doorError.code);
  }
}

function messageOf(door: DoorError): string {
  return "error" in door && door.error !== undefined ? door.error : DOOR_CODES[door.code].error;
}

export function doorError(error: DoorError): TRPCError {
  const row = DOOR_CODES[error.code];
  return new TRPCError({
    code: row.trpc,
    message: messageOf(error),
    cause: new DoorErrorCause(error),
  });
}

function firstIssue(cause: unknown): string | undefined {
  if (typeof cause !== "object" || cause === null || !("issues" in cause)) return undefined;
  const issues: unknown = cause.issues;
  const [issue]: unknown[] = Array.isArray(issues) ? issues : [];
  if (typeof issue !== "object" || issue === null) return undefined;
  if (!("message" in issue) || typeof issue.message !== "string") return undefined;
  const path = "path" in issue && Array.isArray(issue.path) ? issue.path.map(String).join(".") : "";
  return path === "" ? issue.message : `${path}: ${issue.message}`;
}

function asDoorError(error: TRPCError): DoorError | undefined {
  if (error.cause instanceof DoorErrorCause) return error.cause.doorError;
  const code: TRPC_ERROR_CODE_KEY = error.code;
  switch (code) {
    case "BAD_REQUEST":
    case "PARSE_ERROR":
    case "PAYLOAD_TOO_LARGE":
    case "UNSUPPORTED_MEDIA_TYPE":
      return { code: "BAD_REQUEST", reason: firstIssue(error.cause) ?? UNREADABLE_INPUT };
    case "NOT_FOUND":
    case "METHOD_NOT_SUPPORTED":
      return { code: "NOT_FOUND" };
    case "INTERNAL_SERVER_ERROR":
    case "NOT_IMPLEMENTED":
    case "BAD_GATEWAY":
    case "SERVICE_UNAVAILABLE":
    case "GATEWAY_TIMEOUT":
    case "UNAUTHORIZED":
    case "PAYMENT_REQUIRED":
    case "FORBIDDEN":
    case "TIMEOUT":
    case "CONFLICT":
    case "PRECONDITION_FAILED":
    case "UNPROCESSABLE_CONTENT":
    case "PRECONDITION_REQUIRED":
    case "TOO_MANY_REQUESTS":
    case "CLIENT_CLOSED_REQUEST":
      return undefined;
    default: {
      const unmapped: never = code;
      return unmapped;
    }
  }
}

export type DatabaseRefusal = { readonly sqlstate: string; readonly constraint: string | null };

export function databaseRefusalOf(error: unknown): DatabaseRefusal | null {
  const seen = new Set<unknown>();
  for (let at: unknown = error; at instanceof Error && !seen.has(at); at = at.cause) {
    seen.add(at);
    if (at.name === "PostgresError" && "code" in at && typeof at.code === "string") {
      const constraint = "constraint_name" in at ? at.constraint_name : undefined;
      return {
        sqlstate: at.code,
        constraint: typeof constraint === "string" ? constraint : null,
      };
    }
  }
  return null;
}

export type UnhandledAt = {
  readonly requestId: string;
  readonly path: string | undefined;
  readonly type: string;
  readonly principalKind: Principal["kind"] | null;
};

// Source: DS-6. A driver error holds the SQL and its bound values.
export function logAndRedactUnhandled(error: unknown, at: UnhandledAt): TRPCError {
  if (error instanceof TRPCError && asDoorError(error) !== undefined) return error;
  const line = {
    level: "error",
    event: "unhandled_error",
    requestId: at.requestId,
    path: at.path,
    type: at.type,
    principalKind: at.principalKind,
    sqlstate: sqlstateOf(error),
  };
  console.error(JSON.stringify(line));
  captureUnhandledException(error, { requestId: at.requestId, sqlstate: line.sqlstate });
  return doorError({ code: "INTERNAL" });
}

function bodyOf(door: DoorError, requestId: string): ErrorBody {
  const reason = "reason" in door ? door.reason : undefined;
  return {
    error: messageOf(door),
    code: door.code,
    ...(reason !== undefined ? { reason } : {}),
    ...(door.code === "SCOPE_REQUIRED" && door.requiredScope !== null
      ? { requiredScope: door.requiredScope }
      : {}),
    requestId,
  };
}

function doorOf(error: TRPCError): DoorError {
  return asDoorError(error) ?? { code: "INTERNAL" };
}

export function confirmRequiredOf(error: unknown): ConfirmRequired | null {
  const door = error instanceof TRPCError ? asDoorError(error) : undefined;
  return door?.code === "CONFIRM_REQUIRED" ? door : null;
}

export function errorBody(error: TRPCError, requestId: string): ErrorBody {
  return bodyOf(doorOf(error), requestId);
}

export function refusal(door: DoorError, requestId: string) {
  return { status: DOOR_CODES[door.code].status, body: bodyOf(door, requestId) };
}

export function refusalOfThrown(error: unknown, at: UnhandledAt) {
  return refusal(doorOf(logAndRedactUnhandled(error, at)), at.requestId);
}

export function errorShape(error: TRPCError, requestId: string) {
  const door = doorOf(error);
  const row = DOOR_CODES[door.code];
  return {
    message: messageOf(door),
    code: TRPC_ERROR_CODES_BY_KEY[row.trpc],
    data: {
      ...bodyOf(door, requestId),
      ...(door.code === "CONFIRM_REQUIRED" ? { confirmToken: door.confirmToken } : {}),
      httpStatus: row.status,
    },
  };
}
