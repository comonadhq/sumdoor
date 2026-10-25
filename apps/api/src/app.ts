import type { Database } from "@nech/db";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { Hono } from "hono";
import { type RequestIdVariables, requestId } from "hono/request-id";
import { apiCors } from "./cors";
import { health } from "./routes/health";
import { createContext } from "./trpc/context";
import type { LadderRouter } from "./trpc/init";

type AppEnv = Parameters<typeof apiCors>[0] & Readonly<{ INTERNAL_API_KEY?: string | undefined }>;

export function createApp(deps: {
  readonly database: Database;
  readonly env: AppEnv;
  readonly router: LadderRouter;
}) {
  const { database, env, router } = deps;
  return new Hono<{ Variables: RequestIdVariables }>()
    .use(apiCors(env))
    .use(requestId())
    .route("/", health)
    .all("/trpc/*", (c) =>
      fetchRequestHandler({
        endpoint: "/trpc",
        req: c.req.raw,
        router,
        createContext: () =>
          createContext({
            database,
            requestId: c.get("requestId"),
            principal: null,
            request: c.req.raw,
            internalApiKey: env.INTERNAL_API_KEY,
          }),
      }),
    );
}
