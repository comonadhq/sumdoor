import type { Database } from "@sumdoor/db";
import { type Context, Hono } from "hono";
import { createMiddleware } from "hono/factory";

import { refusal } from "../../api/errors";
import { MAX_TRACKED_KEYS, RATE_WINDOW_MS } from "../../api/rate-limit";
import type { PrincipalResolver } from "../../api/resolve-principal";
import {
  allowedOAuthOrigins,
  decideAuthorization,
  type EvictCredential,
  exchangeAuthorizationCode,
  exchangeRefreshToken,
  isAllowedOAuthOrigin,
  readAuthorizationRequest,
  registerDcrClient,
  revokeOAuthToken,
} from "../../services/access/oauth";
import { type AuthVariables, bearerAuth } from "../middleware/auth";

// Source: B05 Open question 4 (10/min per IP on DCR).
const DCR_CALLS_PER_WINDOW = 10;

type OAuthEnv = Readonly<{
  NODE_ENV?: string | undefined;
  SUMDOOR_CORS_ORIGINS?: string | undefined;
}>;

function dcrRateLimit(now: () => number, maxKeys = MAX_TRACKED_KEYS) {
  const calls = new Map<string, number>();
  let windowStart = Number.NEGATIVE_INFINITY;
  return createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
    const ip = c.req.header("fly-client-ip")?.trim() || "local";
    const current = now();
    const start = current - (current % RATE_WINDOW_MS);
    if (start !== windowStart) {
      calls.clear();
      windowStart = start;
    }
    const count = calls.get(ip) ?? 0;
    if (count >= DCR_CALLS_PER_WINDOW || (count === 0 && calls.size >= maxKeys)) {
      const { status, body } = refusal({ code: "RATE_LIMITED" }, c.get("requestId"));
      c.header(
        "Retry-After",
        String(Math.max(1, Math.ceil((start + RATE_WINDOW_MS - current) / 1000))),
      );
      return c.json(body, status);
    }
    calls.set(ip, count + 1);
    await next();
  });
}

async function readJsonBody(c: Context): Promise<{ ok: true; value: unknown } | { ok: false }> {
  try {
    return { ok: true, value: await c.req.json() };
  } catch {
    return { ok: false };
  }
}

async function readOAuthParams(
  c: Context,
): Promise<{ ok: true; params: Record<string, string | undefined> } | { ok: false }> {
  const contentType = c.req.header("content-type")?.toLowerCase() ?? "";
  if (contentType.includes("application/json")) {
    const json = await readJsonBody(c);
    if (
      !json.ok ||
      typeof json.value !== "object" ||
      json.value === null ||
      Array.isArray(json.value)
    ) {
      return { ok: false };
    }
    const params: Record<string, string | undefined> = {};
    for (const [key, value] of Object.entries(json.value)) {
      if (typeof value === "string") params[key] = value;
    }
    return { ok: true, params };
  }
  const text = await c.req.text();
  const parsed = new URLSearchParams(text);
  const params: Record<string, string | undefined> = {};
  for (const [key, value] of parsed.entries()) {
    if (params[key] === undefined) params[key] = value;
  }
  return { ok: true, params };
}

export function oauthRouter(deps: {
  readonly database: Database;
  readonly resolve: PrincipalResolver;
  readonly evict: EvictCredential;
  readonly serverUrl: string;
  readonly appUrl: string;
  readonly env: OAuthEnv;
  readonly now?: () => number;
  readonly maxDcrRateKeys?: number | undefined;
}) {
  const now = deps.now ?? Date.now;
  const allowedOrigins = allowedOAuthOrigins(deps.serverUrl, deps.appUrl, deps.env);

  return new Hono<{ Variables: AuthVariables }>()
    .use("/oauth/*", async (c, next) => {
      if (!isAllowedOAuthOrigin(c.req.header("origin"), allowedOrigins)) {
        const { status, body } = refusal({ code: "FORBIDDEN" }, c.get("requestId"));
        return c.json(body, status);
      }
      await next();
    })
    .post("/oauth/register", dcrRateLimit(now, deps.maxDcrRateKeys), async (c) => {
      const parsed = await readJsonBody(c);
      if (!parsed.ok) {
        return c.json(
          { error: "invalid_client_metadata", error_description: "the body is not valid JSON" },
          400,
        );
      }
      const result = await registerDcrClient(deps.database, parsed.value, now());
      if (!result.ok) {
        return c.json({ error: result.error, error_description: result.description }, 400);
      }
      return c.json(result.client, 201);
    })
    .get("/oauth/authorize", async (c) => {
      const result = await readAuthorizationRequest(
        deps.database,
        {
          client_id: c.req.query("client_id"),
          redirect_uri: c.req.query("redirect_uri"),
          response_type: c.req.query("response_type"),
          scope: c.req.query("scope"),
          state: c.req.query("state"),
          code_challenge: c.req.query("code_challenge"),
          code_challenge_method: c.req.query("code_challenge_method"),
          resource: c.req.query("resource"),
        },
        now(),
      );
      if (!result.ok) {
        return c.json({ error: result.error, error_description: result.description }, 400);
      }
      return c.json(result.preview, 200);
    })
    .post("/oauth/authorize", bearerAuth(deps.resolve), async (c) => {
      const principal = c.get("principal");
      if (principal === null) {
        const { status, body } = refusal({ code: "UNAUTHORIZED" }, c.get("requestId"));
        return c.json(body, status);
      }
      if (principal.kind !== "user") {
        const { status, body } = refusal({ code: "FORBIDDEN" }, c.get("requestId"));
        return c.json(body, status);
      }
      const parsed = await readJsonBody(c);
      if (!parsed.ok) {
        return c.json(
          { error: "invalid_request", error_description: "the body is not valid JSON" },
          400,
        );
      }
      const result = await decideAuthorization(
        deps.database,
        principal,
        deps.serverUrl,
        parsed.value,
        c.get("requestId"),
        now(),
      );
      if (!result.ok) {
        if ("kind" in result) {
          const { status, body } = refusal(
            { code: "CONFLICT", reason: "onboarding_incomplete" },
            c.get("requestId"),
          );
          return c.json(body, status);
        }
        return c.json({ error: result.error, error_description: result.description }, 400);
      }
      return c.json({ redirectUrl: result.redirectUrl }, 200);
    })
    .post("/oauth/token", async (c) => {
      c.header("Cache-Control", "no-store");
      c.header("Pragma", "no-cache");
      const parsed = await readOAuthParams(c);
      if (!parsed.ok) {
        return c.json(
          { error: "invalid_request", error_description: "the request body could not be parsed" },
          400,
        );
      }
      const grantType = parsed.params.grant_type;
      if (grantType === "authorization_code") {
        const result = await exchangeAuthorizationCode(
          deps.database,
          deps.evict,
          parsed.params,
          c.get("requestId"),
          now(),
        );
        if (!result.ok) {
          return c.json({ error: result.error, error_description: result.description }, 400);
        }
        return c.json(result.token, 200);
      }
      if (grantType === "refresh_token") {
        const result = await exchangeRefreshToken(
          deps.database,
          deps.evict,
          parsed.params,
          c.get("requestId"),
          now(),
        );
        if (!result.ok) {
          return c.json({ error: result.error, error_description: result.description }, 400);
        }
        return c.json(result.token, 200);
      }
      return c.json(
        {
          error: "unsupported_grant_type",
          error_description: "grant_type must be authorization_code or refresh_token",
        },
        400,
      );
    })
    .post("/oauth/revoke", async (c) => {
      const parsed = await readOAuthParams(c);
      if (!parsed.ok || !parsed.params.token) {
        return c.json({ error: "invalid_request", error_description: "token is required" }, 400);
      }
      await revokeOAuthToken(deps.database, deps.evict, parsed.params, c.get("requestId"));
      return c.body(null, 200);
    });
}
