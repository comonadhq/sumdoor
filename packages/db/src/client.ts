import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

const DATABASE_URL_SCHEMES: ReadonlySet<string> = new Set(["postgresql:", "postgres:"]);

function parseDatabaseUrl(raw: string | undefined): string {
  const value = raw?.trim() ?? "";
  if (value === "") throw new Error("DATABASE_URL is not set");
  const url = URL.parse(value);
  if (url === null || !DATABASE_URL_SCHEMES.has(url.protocol)) {
    throw new Error("DATABASE_URL is not a postgresql:// or postgres:// URL");
  }
  return value;
}

/**
 * The Drizzle client over the derived schema, on a pool of at most 8 connections to `databaseUrl`
 * (docs/DEPLOYMENT.md §1.1). It connects on the first statement. It throws when `databaseUrl` is
 * unset or not a Postgres URL, and the message never holds the URL, because the URL holds the
 * password. Wrap a statement or a transaction in `withReconnect` to survive a lost connection.
 */
export function createDatabase(databaseUrl: string | undefined) {
  return drizzle(postgres(parseDatabaseUrl(databaseUrl), { max: 8 }), { schema });
}

export type Database = ReturnType<typeof createDatabase>;
