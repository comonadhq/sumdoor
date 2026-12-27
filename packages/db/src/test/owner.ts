import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import type { Db } from "../queries/db";
import * as schema from "../schema";
import { DATABASE_URL } from "./database";
import { PERSONA_EMAILS, type PersonaName, type SeededPersona, type SeededPersonas } from "./roles";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

const AUTO_EXPLAIN_NOTICE_PATTERN = /^duration: [\d.]+ ms {2}plan:\n(\{[\s\S]*\})$/;

class OwnerRollbackSentinel {}

type RollbackOutcome<T> = { readonly done: false } | { readonly done: true; readonly value: T };

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "invalid-url";
  }
}

type OwnerConnection = {
  readonly url: string;
  readonly host: string;
  readonly port: number;
  readonly database: string;
};

function parseOwnerConnection(databaseUrl?: string): OwnerConnection {
  const raw = (databaseUrl ?? process.env.DATABASE_URL ?? DATABASE_URL).trim();
  if (raw === "") {
    throw new Error("owner test helper: DATABASE_URL is empty");
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("owner test helper: DATABASE_URL is not a valid URL");
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error(`owner test helper: unsupported protocol ${parsed.protocol}`);
  }
  if (parsed.hash !== "" || parsed.search !== "") {
    throw new Error("owner test helper: refuses URL query parameters or fragments");
  }
  const hostname = parsed.hostname.toLowerCase();
  if (!LOOPBACK_HOSTS.has(hostname)) {
    throw new Error("owner test helper: refuses non-loopback host; owner login is local-only");
  }
  const portText = parsed.port === "" ? "5432" : parsed.port;
  const port = Number(portText);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error("owner test helper: invalid port");
  }
  const unbracketedHost =
    hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, "")) || "postgres";

  const clean = new URL(
    `${parsed.protocol}//postgres:postgres@${hostname}:${port}/${encodeURIComponent(database)}`,
  );
  return {
    url: clean.toString(),
    host: unbracketedHost,
    port,
    database,
  };
}

/** Derives the loopback `postgres` owner URL from `DATABASE_URL` without reading any new env var. */
export function deriveOwnerDatabaseUrl(databaseUrl?: string): string {
  return parseOwnerConnection(databaseUrl).url;
}

export type OwnerTestDb = {
  readonly db: Db;
  readonly seededPersonas: () => Promise<SeededPersonas>;
  readonly withRolledBackTransaction: <T>(work: (tx: Db) => Promise<T>) => Promise<T>;
  readonly countStatements: <T>(
    work: () => Promise<T>,
  ) => Promise<{ readonly result: T; readonly statements: number }>;
  readonly capturePlans: <T>(
    tx: Db,
    work: () => Promise<T>,
  ) => Promise<{ readonly result: T; readonly plans: readonly string[] }>;
  readonly close: () => Promise<void>;
};

/** Opens a single-connection Drizzle client as the local stack owner (`postgres`) for rolled-back tests that need ANALYZE. */
export async function openOwnerTestDb(databaseUrl?: string): Promise<OwnerTestDb> {
  const connection = parseOwnerConnection(databaseUrl);
  if (connection.host.includes(":")) {
    throw new Error(
      "owner test helper: postgres.js 3.4.9 cannot dial literal IPv6 hosts; use 127.0.0.1 or localhost",
    );
  }
  let statementCount = 0;
  let countingStatements = false;
  let capturedPlans: string[] | undefined;
  const client = postgres({
    host: connection.host,
    port: connection.port,
    database: connection.database,
    user: "postgres",
    password: "postgres",
    max: 1,
    onnotice: (notice) => {
      const plan = AUTO_EXPLAIN_NOTICE_PATTERN.exec(notice.message ?? "")?.[1];
      if (plan !== undefined) capturedPlans?.push(plan);
    },
    connect_timeout: 5,
    debug: (_connection, query) => {
      if (!query.includes("pg_catalog.pg_type")) {
        statementCount += 1;
      }
    },
  });
  try {
    await client`select 1`;
  } catch (error) {
    await client.end({ timeout: 1 }).catch(() => {});
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `owner test helper: \`select 1\` failed at ${hostOf(connection.url)} (${message}): if no local stack runs, start a lane with \`bun run stack:new <lane>\`, or the default stack in the main checkout with \`bun run dev-bootstrap\``,
      { cause: error },
    );
  }
  const db: Db = drizzle(client, { schema });

  async function withRolledBackTransaction<T>(work: (tx: Db) => Promise<T>): Promise<T> {
    const sentinel = new OwnerRollbackSentinel();
    const box: { outcome: RollbackOutcome<T> } = { outcome: { done: false } };
    try {
      await db.transaction(async (tx) => {
        const result = await work(tx);
        await tx.execute(sql`select 1`);
        box.outcome = { done: true, value: result };
        throw sentinel;
      });
    } catch (caught) {
      if (caught === sentinel && box.outcome.done) {
        return box.outcome.value;
      }
      throw caught;
    }
    throw new Error("owner test helper: rolled-back transaction exited unexpectedly");
  }

  async function countStatements<T>(
    work: () => Promise<T>,
  ): Promise<{ readonly result: T; readonly statements: number }> {
    if (countingStatements) {
      throw new Error(
        "owner test helper: countStatements does not support concurrent or nested calls",
      );
    }
    countingStatements = true;
    try {
      const before = statementCount;
      const result = await work();
      return { result, statements: statementCount - before };
    } finally {
      countingStatements = false;
    }
  }

  async function capturePlans<T>(
    tx: Db,
    work: () => Promise<T>,
  ): Promise<{ readonly result: T; readonly plans: readonly string[] }> {
    if (capturedPlans !== undefined) {
      throw new Error("owner test helper: capturePlans does not support nested calls");
    }
    await tx.execute(sql`set local auto_explain.log_format = 'json'`);
    await tx.execute(sql`set local auto_explain.log_level = 'notice'`);
    await tx.execute(sql`set local auto_explain.log_nested_statements = on`);
    await tx.execute(sql`set local auto_explain.log_min_duration = 0`);
    const plans: string[] = [];
    capturedPlans = plans;
    try {
      const result = await work();
      await tx.execute(sql`set local auto_explain.log_min_duration = -1`);
      return { result, plans };
    } finally {
      capturedPlans = undefined;
    }
  }

  async function seededPersonas(): Promise<SeededPersonas> {
    return withRolledBackTransaction(async (tx) => {
      const rows = await tx
        .select({
          email: schema.users.email,
          userId: schema.users.id,
          spaceId: schema.spaces.id,
        })
        .from(schema.users)
        .innerJoin(schema.spaces, eq(schema.spaces.ownerId, schema.users.id));

      const byEmail = new Map(rows.map((row) => [row.email, row]));
      const lookup = (name: PersonaName): SeededPersona => {
        const email = PERSONA_EMAILS[name];
        const found = byEmail.get(email);
        if (found === undefined) {
          throw new Error(`owner test helper: seeded persona ${email} not found on stack`);
        }
        return { name, email, userId: found.userId, spaceId: found.spaceId };
      };

      return {
        owner: lookup("owner"),
        other: lookup("other"),
        admin: lookup("admin"),
      };
    });
  }

  return {
    db,
    seededPersonas,
    withRolledBackTransaction,
    countStatements,
    capturePlans,
    close: () => client.end({ timeout: 5 }),
  };
}
