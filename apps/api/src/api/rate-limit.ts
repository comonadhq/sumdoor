import { createMiddleware } from "hono/factory";

import type { AuthVariables } from "../rest/middleware/auth";
import { refusal } from "./errors";
import type { SpacePrincipal } from "./resolve-principal";

// Source: B05 Open question 4; ADR 0006 D2; DS-19; ADR 0028 D3 (DZ-97).
export const REST_CALLS_PER_WINDOW = 60;
export const ADDRESS_CALLS_PER_WINDOW = 300;
export const RATE_WINDOW_MS = 60_000;
// Source: docs/DEPLOYMENT.md §1 (1 GB Fly machine memory ceiling).
export const MAX_TRACKED_KEYS = 10_000;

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

function incrementBounded(calls: Map<string, number>, key: string): number {
  const existing = calls.get(key);
  if (existing !== undefined) {
    const next = existing + 1;
    calls.delete(key);
    calls.set(key, next);
    return next;
  }
  if (calls.size >= MAX_TRACKED_KEYS) {
    const oldest = calls.keys().next().value;
    if (oldest !== undefined) calls.delete(oldest);
  }
  calls.set(key, 1);
  return 1;
}

export function addressRateLimit(options: {
  readonly limit: number;
  readonly windowMs: number;
  readonly now: () => number;
}) {
  const calls = new Map<string, number>();
  let windowStart = Number.NEGATIVE_INFINITY;
  return createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
    // Source: ADR 0028 D3. Only Fly's proxy sets Fly-Client-IP; never read X-Forwarded-For.
    const address = c.req.header("fly-client-ip")?.trim() ?? "";
    if (address === "") return next();
    const now = options.now();
    const start = now - (now % options.windowMs);
    if (start !== windowStart) {
      calls.clear();
      windowStart = start;
    }
    const count = incrementBounded(calls, address);
    if (count > options.limit) {
      const { status, body } = refusal({ code: "RATE_LIMITED" }, c.get("requestId"));
      c.header("Retry-After", String(Math.ceil((start + options.windowMs - now) / 1000)));
      return c.json(body, status);
    }
    await next();
  });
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
    const count = incrementBounded(calls, callerOf(principal));
    if (count > options.limit) {
      const { status, body } = refusal({ code: "RATE_LIMITED" }, c.get("requestId"));
      c.header("Retry-After", String(Math.ceil((start + options.windowMs - now) / 1000)));
      return c.json(body, status);
    }
    await next();
  });
}
