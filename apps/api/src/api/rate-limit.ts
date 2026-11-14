import { createMiddleware } from "hono/factory";
import type { AuthVariables } from "../rest/middleware/auth";
import { refusal } from "./errors";
import type { SpacePrincipal } from "./resolve-principal";

// Source: B05 Open question 4; ADR 0006 D2; DS-19.
export const REST_CALLS_PER_WINDOW = 60;
export const RATE_WINDOW_MS = 60_000;

function callerOf(principal: SpacePrincipal): string {
  switch (principal.kind) {
    case "user":
      return `user:${principal.userId}`;
    case "api_key":
      return `api_key:${principal.keyId}`;
    case "oauth":
      return `oauth:${principal.clientId}:${principal.userId}`;
    default: {
      const unknownKind: never = principal;
      return unknownKind;
    }
  }
}

export function rateLimit(options: {
  readonly limit: number;
  readonly windowMs: number;
  readonly now: () => number;
}) {
  const calls = new Map<string, number>();
  let windowStart = Number.NEGATIVE_INFINITY;
  return createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
    const principal = c.get("principal");
    if (principal === null) return next();
    const now = options.now();
    const start = now - (now % options.windowMs);
    if (start !== windowStart) {
      calls.clear();
      windowStart = start;
    }
    const caller = callerOf(principal);
    const count = (calls.get(caller) ?? 0) + 1;
    calls.set(caller, count);
    if (count > options.limit) {
      const { status, body } = refusal({ code: "RATE_LIMITED" }, c.get("requestId"));
      c.header("Retry-After", String(Math.ceil((start + options.windowMs - now) / 1000)));
      return c.json(body, status);
    }
    await next();
  });
}
