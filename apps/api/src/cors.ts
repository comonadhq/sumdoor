import type { MiddlewareHandler } from "hono";
import { cors } from "hono/cors";

import { CONFIRM_TOKEN_HEADER } from "./api/confirm";

// Source: docs/DEPLOYMENT.md §1.2 (CORS).
const PRODUCTION_DASHBOARD_ORIGIN = "https://app.sumdoor.com";
const LOCAL_DASHBOARD_ORIGIN = "http://localhost:3501";

type CorsEnv = Readonly<{
  NODE_ENV?: string | undefined;
  SUMDOOR_APP_URL?: string | undefined;
  SUMDOOR_CORS_ORIGINS?: string | undefined;
}>;

export function apiCors(env: CorsEnv): MiddlewareHandler {
  const listed = [
    env.SUMDOOR_APP_URL ?? "",
    PRODUCTION_DASHBOARD_ORIGIN,
    ...(env.SUMDOOR_CORS_ORIGINS ?? "").split(","),
    env.NODE_ENV === "production" ? "" : LOCAL_DASHBOARD_ORIGIN,
  ];
  const allowed = new Set(listed.map((origin) => origin.trim()).filter((origin) => origin !== ""));
  const allowedCors = cors({
    origin: (origin) => (allowed.has(origin) ? origin : null),
    credentials: true,
    allowHeaders: ["Authorization", "Content-Type", CONFIRM_TOKEN_HEADER],
    exposeHeaders: [CONFIRM_TOKEN_HEADER],
  });
  return async (c, next) => {
    const origin = c.req.header("origin");
    if (origin !== undefined && allowed.has(origin)) {
      return allowedCors(c, next);
    }
    c.res.headers.append("Vary", "Origin");
    await next();
  };
}
