import { createDatabase } from "@nech/db";
import { createApp } from "./app";
import { appRouter } from "./trpc/routers/_app";

const DEFAULT_PORT = 3502; // AGENTS.md §4

/**
 * The port the API binds: `PORT` when it is a decimal integer from 1 to 65535, 3502 when it is
 * unset or blank. Anything else throws naming `PORT`, because `Number("")` is 0 and Bun binds a
 * random port for 0 — the API would look up while nothing answers on 3502.
 */
export function portFrom(raw: string | undefined): number {
  const value = raw?.trim() ?? "";
  if (value === "") return DEFAULT_PORT;
  const port = /^[0-9]+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`PORT must be an integer from 1 to 65535, got ${JSON.stringify(raw)}`);
  }
  return port;
}

const app = createApp({
  database: createDatabase(process.env.DATABASE_URL),
  env: process.env,
  router: appRouter,
});

export default {
  port: portFrom(process.env.PORT),
  fetch: app.fetch,
};
