import { createDatabase } from "@sumdoor/db";

import { createApp } from "./app";
import { initInstrumentation } from "./instrument";
import { createApiLogger } from "./logger";
import { portFrom } from "./port";
import { appRouter } from "./trpc/routers/_app";

initInstrumentation(process.env);

const app = createApp({
  database: createDatabase(process.env.DATABASE_URL),
  env: process.env,
  router: appRouter,
  logger: createApiLogger(),
});

export default {
  port: portFrom(process.env.PORT),
  fetch: app.fetch,
};
