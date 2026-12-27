import type { Database } from "@sumdoor/db";
import { Hono } from "hono";

import {
  ADDRESS_CALLS_PER_WINDOW,
  addressRateLimit,
  RATE_WINDOW_MS,
  rateLimit,
  REST_CALLS_PER_WINDOW,
} from "../api/rate-limit";
import type { Door } from "../api/registry";
import type { PrincipalResolver } from "../api/resolve-principal";
import { openApiDocument } from "../api/translate";
import type { LadderRouter } from "../trpc/init";
import { type AuthVariables, bearerAuth } from "./middleware/auth";
import { v1Routes } from "./v1";

// Source: ADR 0006 D2. The pinned bundle loads only when its SRI hash matches.
const SCALAR_BUNDLE =
  "https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.76.4/dist/browser/standalone.js";
const SCALAR_INTEGRITY = "sha384-hwB9WroDTpZaI38gr+u9CXA6ksz5gUYgD2GxXazKl/agT1L2GWUiRFWGJYNiFu4Q";

const REFERENCE_PAGE = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Sumdoor API</title>
  </head>
  <body>
    <div id="app"></div>
    <script src="${SCALAR_BUNDLE}" integrity="${SCALAR_INTEGRITY}" crossorigin="anonymous"></script>
    <script>Scalar.createApiReference("#app", { url: "/openapi.json" });</script>
  </body>
</html>
`;

export function restRouter(deps: {
  readonly database: Database;
  readonly router: LadderRouter;
  readonly doors: readonly Door[];
  readonly resolve: PrincipalResolver;
  readonly serverUrl: string;
  readonly encryptionKey?: string | undefined;
  readonly now?: () => number;
}) {
  const document = openApiDocument(deps.doors, deps.serverUrl);
  const clock = deps.now ?? Date.now;
  return new Hono<{ Variables: AuthVariables }>()
    .get("/", (c) => c.html(REFERENCE_PAGE))
    .get("/openapi.json", (c) => c.json(document))
    .use(
      "/v1/*",
      addressRateLimit({ limit: ADDRESS_CALLS_PER_WINDOW, windowMs: RATE_WINDOW_MS, now: clock }),
    )
    .use("/v1/*", bearerAuth(deps.resolve, { serverUrl: deps.serverUrl }))
    .use("/v1/*", rateLimit({ limit: REST_CALLS_PER_WINDOW, windowMs: RATE_WINDOW_MS, now: clock }))
    .route("/v1", v1Routes(deps));
}
