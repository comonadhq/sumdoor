import type { Context, MiddlewareHandler } from "hono";

import { CONFIRM_TOKEN_HEADER } from "./api/confirm";

// Source: docs/DEPLOYMENT.md §1.2 (CORS).
const PRODUCTION_DASHBOARD_ORIGIN = "https://app.sumdoor.com";
const LOCAL_DASHBOARD_ORIGIN = "http://localhost:3501";
const ALLOW_METHODS = ["GET", "HEAD", "PUT", "POST", "DELETE", "PATCH", "QUERY"].join(",");
const ALLOW_HEADERS = ["Authorization", "Content-Type", CONFIRM_TOKEN_HEADER].join(",");

type CorsEnv = Readonly<{
  NODE_ENV?: string | undefined;
  SUMDOOR_APP_URL?: string | undefined;
  SUMDOOR_CORS_ORIGINS?: string | undefined;
}>;

function hasVaryToken(existing: string | null, token: string): boolean {
  if (existing === null) return false;
  const target = token.toLowerCase();
  return existing.split(",").some((part) => part.trim().toLowerCase() === target);
}

function appendVary(c: Context, token: string): void {
  const existing = c.res.headers.get("vary");
  if (hasVaryToken(existing, token)) return;
  const isBlank = existing === null || existing.trim() === "";
  try {
    c.header("Vary", token, isBlank ? undefined : { append: true });
  } catch {
    const headers = new Headers(c.res.headers);
    if (isBlank) {
      headers.set("Vary", token);
    } else {
      headers.append("Vary", token);
    }
    const { body, status, statusText } = c.res;
    c.res = new Response(body, { status, statusText, headers });
    if (!hasVaryToken(c.res.headers.get("vary"), token)) {
      if (isBlank) {
        c.res.headers.set("Vary", token);
      } else {
        c.res.headers.append("Vary", token);
      }
    }
  }
}

export function apiCors(env: CorsEnv): MiddlewareHandler {
  const listed = [
    env.SUMDOOR_APP_URL ?? "",
    PRODUCTION_DASHBOARD_ORIGIN,
    ...(env.SUMDOOR_CORS_ORIGINS ?? "").split(","),
    env.NODE_ENV === "production" ? "" : LOCAL_DASHBOARD_ORIGIN,
  ];
  const allowed = new Set(listed.map((origin) => origin.trim()).filter((origin) => origin !== ""));

  return async (c, next) => {
    const origin = c.req.header("origin");
    if (origin !== undefined && allowed.has(origin)) {
      c.res.headers.set("Access-Control-Allow-Origin", origin);
      c.res.headers.set("Access-Control-Allow-Credentials", "true");
      c.res.headers.set("Access-Control-Expose-Headers", CONFIRM_TOKEN_HEADER);
      if (c.req.method === "OPTIONS") {
        appendVary(c, "Origin");
        c.res.headers.set("Access-Control-Allow-Methods", ALLOW_METHODS);
        c.res.headers.set("Access-Control-Allow-Headers", ALLOW_HEADERS);
        appendVary(c, "Access-Control-Request-Headers");
        c.res.headers.delete("Content-Length");
        c.res.headers.delete("Content-Type");
        return new Response(null, {
          headers: c.res.headers,
          status: 204,
          statusText: "No Content",
        });
      }
    } else {
      // Hono copies middleware c.header() writes onto raw Response returns only when c.res exists first.
      void c.res;
    }

    await next();
    appendVary(c, "Origin");
  };
}
