import { createDatabase } from "@nech/db";
import { createApp } from "./app";
import { portFrom } from "./port";
import { appRouter } from "./trpc/routers/_app";

const app = createApp({
  database: createDatabase(process.env.DATABASE_URL),
  env: process.env,
  router: appRouter,
});

export default {
  port: portFrom(process.env.PORT),
  fetch: app.fetch,
};
