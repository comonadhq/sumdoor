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
 * The Drizzle client over the derived schema, on a pool of at most `max` connections (default 8
 * for the API, 1 per Trigger run; docs/DEPLOYMENT.md §1.1). It connects on the first statement. It
 * throws when `databaseUrl` is unset or not a Postgres URL, and the message never holds the URL.
 */
export function createDatabase(
  databaseUrl: string | undefined,
  options?: { readonly max?: number },
) {
  const max = options?.max ?? 8;
  if (!Number.isInteger(max) || max < 1 || max > 8) {
    throw new RangeError("createDatabase: max must be an integer between 1 and 8");
  }
  return drizzle(postgres(parseDatabaseUrl(databaseUrl), { max }), { schema });
}

export type Database = ReturnType<typeof createDatabase>;
