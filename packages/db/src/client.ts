import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import * as schema from "./schema";
import { loadBundledSupabaseCa } from "./supabase-ca";

const DATABASE_URL_SCHEMES: ReadonlySet<string> = new Set(["postgresql:", "postgres:"]);

export type DatabaseSslOption =
  undefined | "require" | "prefer" | { readonly ca: string; readonly rejectUnauthorized: true };

export interface CreateDatabaseOptions {
  readonly max?: number;
  readonly sslCa?: string;
}

function parseDatabaseUrl(raw: string | undefined): { readonly raw: string; readonly url: URL } {
  const value = raw?.trim() ?? "";
  if (value === "") throw new Error("DATABASE_URL is not set");
  const url = URL.parse(value);
  if (url === null || !DATABASE_URL_SCHEMES.has(url.protocol)) {
    throw new Error("DATABASE_URL is not a postgresql:// or postgres:// URL");
  }
  return { raw: value, url };
}

/**
 * Resolves the `postgres.js` TLS option from `sslmode` and optional explicit CA PEM.
 * postgres 3.4.9 ignores `sslrootcert`, so `verify-full` and `verify-ca` pass the bundled
 * Supabase Root 2021 CA explicitly via `ssl: { ca, rejectUnauthorized: true }` (B04/S4).
 */
export function resolveDatabaseSsl(databaseUrl: string, sslCa?: string): DatabaseSslOption {
  const { url } = parseDatabaseUrl(databaseUrl);
  if (url.searchParams.has("sslrootcert")) {
    throw new Error(
      "createDatabase: sslrootcert is not supported by postgres.js; use sslmode=verify-full or pass options.sslCa",
    );
  }
  const sslModeParam = url.searchParams.get("sslmode")?.trim().toLowerCase() ?? "";
  const sslParam = url.searchParams.get("ssl")?.trim().toLowerCase() ?? "";
  if (sslModeParam !== "" && sslParam !== "" && sslModeParam !== sslParam) {
    throw new Error("createDatabase: conflicting ssl and sslmode query parameters");
  }
  const mode = sslModeParam || sslParam;
  if (sslCa !== undefined) {
    if (sslCa.trim() === "") {
      throw new Error("createDatabase: sslCa must not be empty");
    }
    if (mode === "disable" || mode === "false") {
      throw new Error("createDatabase: sslmode=disable conflicts with sslCa");
    }
    return { ca: sslCa, rejectUnauthorized: true };
  }
  if (mode === "" || mode === "disable" || mode === "false") return undefined;
  if (mode === "verify-full" || mode === "verify-ca") {
    return { ca: loadBundledSupabaseCa(), rejectUnauthorized: true };
  }
  if (mode === "require") return "require";
  if (mode === "prefer") return "prefer";
  throw new Error(`createDatabase: unsupported sslmode "${mode}"`);
}

/**
 * The Drizzle client over the derived schema, on a pool of at most `max` connections (default 8
 * for the API, 1 per Trigger run; docs/DEPLOYMENT.md §1.1). It connects on the first statement. It
 * throws when `databaseUrl` is unset or not a Postgres URL, and the message never holds the URL.
 */
export function createDatabase(databaseUrl: string | undefined, options?: CreateDatabaseOptions) {
  const max = options?.max ?? 8;
  if (!Number.isInteger(max) || max < 1 || max > 8) {
    throw new RangeError("createDatabase: max must be an integer between 1 and 8");
  }
  const { raw } = parseDatabaseUrl(databaseUrl);
  const ssl = resolveDatabaseSsl(raw, options?.sslCa);
  const connection = ssl === undefined ? {} : { ssl };
  const database = drizzle(postgres(raw, { ...connection, max }), { schema });
  return Object.assign(database, {
    openSession: (onclose: () => void) =>
      postgres(raw, { ...connection, max: 1, idle_timeout: 0, max_lifetime: null, onclose }),
  });
}

export type Database = ReturnType<typeof createDatabase>;
