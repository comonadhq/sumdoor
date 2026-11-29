import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import type { Db } from "../queries/db";
import * as schema from "../schema";
import { DATABASE_URL } from "./database";
import {
  PERSONA_EMAILS,
  type PersonaName,
  type SeededPersona,
  type SeededPersonas,
} from "./roles";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

class OwnerRollbackWithResult<T> {
  constructor(readonly value: T) {}
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "invalid-url";
  }
}

/** Derives the loopback `postgres` owner URL from `DATABASE_URL` without reading any new env var. */
export function deriveOwnerDatabaseUrl(databaseUrl?: string): string {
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
  const hostname = parsed.hostname.toLowerCase();
  if (!LOOPBACK_HOSTS.has(hostname)) {
    throw new Error(
      `owner test helper: refuses non-loopback host "${parsed.hostname}"; owner login is local-only`,
    );
  }
  parsed.username = "postgres";
  parsed.password = "postgres";
  return parsed.toString();
}

export type OwnerTestDb = {
  readonly db: Db;
  readonly seededPersonas: () => Promise<SeededPersonas>;
  readonly withRolledBackTransaction: <T>(work: (tx: Db) => Promise<T>) => Promise<T>;
  readonly countStatements: <T>(
    work: () => Promise<T>,
  ) => Promise<{ readonly result: T; readonly statements: number }>;
  readonly close: () => Promise<void>;
};

/** Opens a single-connection Drizzle client as the local stack owner (`postgres`) for rolled-back tests that need ANALYZE. */
export async function openOwnerTestDb(databaseUrl?: string): Promise<OwnerTestDb> {
  const url = deriveOwnerDatabaseUrl(databaseUrl);
  let statementCount = 0;
  const client = postgres(url, {
    max: 1,
    onnotice: () => {},
    connect_timeout: 5,
    debug: () => {
      statementCount += 1;
    },
  });
  try {
    await client`select 1`;
  } catch (error) {
    await client.end({ timeout: 1 });
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `owner test helper: \`select 1\` failed at ${hostOf(url)} (${message}): if no local stack runs, start a lane with \`bun run stack:new <lane>\`, or the default stack in the main checkout with \`bun run dev-bootstrap\``,
    );
  }
  const db: Db = drizzle(client, { schema });

  async function withRolledBackTransaction<T>(work: (tx: Db) => Promise<T>): Promise<T> {
    try {
      await db.transaction(async (tx) => {
        const result = await work(tx);
        throw new OwnerRollbackWithResult(result);
      });
    } catch (caught) {
      if (caught instanceof OwnerRollbackWithResult) {
        return caught.value;
      }
      throw caught;
    }
    throw new Error("owner test helper: rolled-back transaction exited unexpectedly");
  }

  async function countStatements<T>(
    work: () => Promise<T>,
  ): Promise<{ readonly result: T; readonly statements: number }> {
    const before = statementCount;
    const result = await work();
    return { result, statements: statementCount - before };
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
    close: () => client.end({ timeout: 5 }),
  };
}
