import type { Database } from "@sumdoor/db";
import type { FetchLike } from "@sumdoor/health";
import type { McpToolCallEvent } from "@sumdoor/mcp";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { Hono } from "hono";
import { requestId } from "hono/request-id";
import { routePath } from "hono/route";
import type { Logger } from "pino";

import { CONFIRM_TOKEN_HEADER } from "./api/confirm";
import { confirmRequiredOf, errorBody, refusal, refusalOfThrown } from "./api/errors";
import { buildRegistry } from "./api/registry";
import { createPrincipalResolver, jwksFrom } from "./api/resolve-principal";
import { apiCors } from "./cors";
import { createApiLogger, requestLoggerMiddleware, scrubSensitiveText } from "./logger";
import { type AuthVariables, bearerAuth } from "./rest/middleware/auth";
import { restRouter } from "./rest/router";
import { mcpRouter } from "./rest/routers/mcp";
import { oauthRouter } from "./rest/routers/oauth";
import { resendInbound } from "./rest/routers/webhooks/resend-inbound";
import { wellKnownRouter } from "./rest/routers/well-known";
import { emailUnsubscribe } from "./routes/email-unsubscribe";
import { createHealthRouter } from "./routes/health";
import type { RequestFile } from "./services/inbox/receive";
import { createJobDispatcher } from "./services/jobs/dispatch";
import { callInline } from "./services/jobs/dispatcher-of";
import { type EmailConfig, emailConfig } from "./services/notifications/transport";
import { createContext } from "./trpc/context";
import type { LadderRouter } from "./trpc/init";

type AppEnv = EmailConfig &
  Parameters<typeof apiCors>[0] &
  Parameters<typeof jwksFrom>[0] &
  Readonly<{
    INTERNAL_API_KEY?: string | undefined;
    RESEND_RECEIVING_API_KEY?: string | undefined;
    RESEND_WEBHOOK_SECRET?: string | undefined;
    SUMDOOR_BUILD_SHA?: string | undefined;
    SUMDOOR_ENCRYPTION_KEY?: string | undefined;
    NODE_ENV?: string | undefined;
    PORT?: string | undefined;
    TRIGGER_SECRET_KEY?: string | undefined;
  }>;

// Source: docs/DEPLOYMENT.md §5, the SUMDOOR_API_URL and SUMDOOR_APP_URL rows.
const DEFAULT_API_URL = "http://localhost:3502";
const DEFAULT_APP_URL = "http://localhost:3501";

const isBlank = (value: string | undefined) => value === undefined || value.trim() === "";

function logMissingEnv(env: AppEnv): void {
  const missing = [
    ...(isBlank(env.SUMDOOR_EMAIL_LINK_SECRET) ? ["SUMDOOR_EMAIL_LINK_SECRET"] : []),
    ...(isBlank(env.INTERNAL_API_KEY) ? ["INTERNAL_API_KEY"] : []),
    ...(isBlank(env.SUPABASE_URL) && isBlank(env.SUPABASE_JWKS_URL) ? ["SUPABASE_URL"] : []),
    ...(env.NODE_ENV === "production" && isBlank(env.TRIGGER_SECRET_KEY)
      ? ["TRIGGER_SECRET_KEY"]
      : []),
    ...(isBlank(env.SUMDOOR_ENCRYPTION_KEY) ? ["SUMDOOR_ENCRYPTION_KEY"] : []),
  ];
  for (const variable of missing) {
    console.error(JSON.stringify({ level: "error", event: "missing_env", variable }));
  }
}

function emitMcpToolCalled(event: McpToolCallEvent): void {
  console.info(
    JSON.stringify({
      level: "info",
      event: event.event,
      tool: event.tool,
      authKind: event.authKind,
      errored: event.errored,
      durationMs: event.durationMs,
    }),
  );
}

export function createApp(deps: {
  readonly database: Database;
  readonly env: AppEnv;
  readonly router: LadderRouter;
  readonly onToolCalled?: (event: McpToolCallEvent) => void;
  readonly logger?: Logger;
  readonly fetchImpl?: FetchLike;
  readonly receiveRequest?: RequestFile;
  readonly dispatchInbox?: (emailId: string) => Promise<unknown>;
  readonly cacheTtlMs?: number;
}) {
  const { database, env, router } = deps;
  const onToolCalled = deps.onToolCalled ?? emitMcpToolCalled;
  const logger = deps.logger ?? createApiLogger();
  const doors = buildRegistry(router);
  logMissingEnv(env);
  const key = env.RESEND_RECEIVING_API_KEY?.trim();
  if (!key) logger.error({ event: "missing_env", variable: "RESEND_RECEIVING_API_KEY" });
  const receiving = key ? { key, request: deps.receiveRequest ?? fetch } : undefined;
  const inboundDispatcher = createJobDispatcher({
    database,
    env,
    callApi: (procedure, input) => callInline(database, procedure, input, receiving),
  });
  const dispatchInbox =
    deps.dispatchInbox ??
    ((emailId: string) =>
      inboundDispatcher.dispatchNow(
        "inbox.ingest",
        { emailId },
        { idempotencyKey: "inbox.ingest:" + emailId },
      ));
  const { resolve, resolveForMcp, evict } = createPrincipalResolver({
    database,
    jwks: jwksFrom(env),
    ...(deps.cacheTtlMs !== undefined ? { cacheTtlMs: deps.cacheTtlMs } : {}),
  });
  const encryptionKey = env.SUMDOOR_ENCRYPTION_KEY;
  const apiUrl = env.SUMDOOR_API_URL?.trim();
  const serverUrl = apiUrl === undefined || apiUrl === "" ? DEFAULT_API_URL : apiUrl;
  const rawAppUrl = env.SUMDOOR_APP_URL?.trim();
  const appUrl = rawAppUrl === undefined || rawAppUrl === "" ? DEFAULT_APP_URL : rawAppUrl;
  return new Hono<{ Variables: AuthVariables }>()
    .onError((error, c) => {
      const safePath = c.req.path.startsWith("/trpc/")
        ? scrubSensitiveText(c.req.path)
        : scrubSensitiveText(routePath(c));
      const { status, body } = refusalOfThrown(error, {
        requestId: c.get("requestId"),
        path: safePath,
        type: c.req.method,
        principalKind: c.get("principal")?.kind ?? null,
      });
      if (body.retryAfterSeconds !== undefined)
        c.header("Retry-After", String(body.retryAfterSeconds));
      const required = confirmRequiredOf(error);
      if (required !== null) c.header(CONFIRM_TOKEN_HEADER, required.confirmToken);
      return c.json(body, status);
    })
    .notFound((c) => {
      const { status, body } = refusal({ code: "NOT_FOUND" }, c.get("requestId"));
      return c.json(body, status);
    })
    .use(apiCors(env))
    .route("/", resendInbound(database, env.RESEND_WEBHOOK_SECRET, logger, dispatchInbox))
    .use(requestId())
    .use(requestLoggerMiddleware(logger))
    .route("/", emailUnsubscribe(database, env.SUMDOOR_EMAIL_LINK_SECRET))
    .route("/", createHealthRouter({ database, env, fetchImpl: deps.fetchImpl }))
    .route("/", wellKnownRouter({ serverUrl, appUrl }))
    .route("/", oauthRouter({ database, resolve, evict, serverUrl, appUrl, env }))
    .route("/", restRouter({ database, router, doors, resolve, serverUrl, encryptionKey }))
    .route(
      "/",
      mcpRouter({
        database,
        router,
        doors,
        resolve: resolveForMcp,
        serverUrl,
        appUrl,
        env,
        onToolCalled,
      }),
    )
    .use("/trpc/*", bearerAuth(resolve))
    .all("/trpc/*", (c) =>
      fetchRequestHandler({
        endpoint: "/trpc",
        req: c.req.raw,
        router,
        allowBatching: false,
        responseMeta: ({ errors: [error] }) => {
          const delay = error && errorBody(error, c.get("requestId")).retryAfterSeconds;
          return delay === undefined
            ? {}
            : { headers: new Headers({ "Retry-After": String(delay) }) };
        },
        allowMethodOverride: true,
        createContext: () =>
          createContext({
            database,
            requestId: c.get("requestId"),
            entryDoor: "trpc",
            principal: c.get("principal"),
            request: c.req.raw,
            receiving,
            emailConfig: emailConfig(env),
            internalApiKey: env.INTERNAL_API_KEY,
            encryptionKey,
            evictCredential: evict,
          }),
      }),
    );
}
