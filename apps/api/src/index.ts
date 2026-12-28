import { createDatabase } from "@sumdoor/db";

import { extractionProvider } from "./api/extraction";
import { createApp } from "./app";
import { initInstrumentation } from "./instrument";
import { createApiLogger } from "./logger";
import { portFrom } from "./port";
import { EXPORT_PROCEDURE } from "./services/ledger/export-contract";
import { appRouter } from "./trpc/routers/_app";

initInstrumentation(process.env);

const logger = createApiLogger();
if (extractionProvider === null) {
  logger.warn({ event: "missing_env", variable: "AI_GATEWAY_API_KEY" });
}

const app = createApp({
  database: createDatabase(process.env.DATABASE_URL),
  env: process.env,
  router: appRouter,
  logger,
});

export default {
  port: portFrom(process.env.PORT),
  fetch(request: Request, server: Bun.Server<unknown>) {
    if (new URL(request.url).pathname === `/trpc/${EXPORT_PROCEDURE}`) server.timeout(request, 0);
    return app.fetch(request, server);
  },
};
