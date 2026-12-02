import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import type { Db } from "../queries/db";
import * as schema from "../schema";
import { DATABASE_URL } from "./database";

export const PERSONA_EMAILS = {
  owner: "owner@sumdoor.localhost",
  other: "other@sumdoor.localhost",
  admin: "admin@sumdoor.localhost",
} as const;

export type PersonaName = keyof typeof PERSONA_EMAILS;

export type SeededPersona = {
  readonly name: PersonaName;
  readonly email: string;
  readonly userId: string;
  readonly spaceId: string;
};

export type SeededPersonas = Readonly<Record<PersonaName, SeededPersona>>;

export type TestRole =
  | {
      readonly role: "authenticated";
      readonly userId: string;
      readonly aal?: "aal1" | "aal2";
    }
  | {
      readonly role: "sumdoor_service";
      readonly actorUserId?: string;
    };

type RoleSnapshot = {
  readonly currentRole: string;
  readonly jwtClaims: string;
  readonly jwtSub: string;
  readonly auditActor: string;
};

class RollbackWithResult<T> {
  constructor(readonly value: T) {}
}

function resolveDatabaseUrl(override?: string): string {
  const raw = override ?? process.env.DATABASE_URL ?? DATABASE_URL;
  const trimmed = raw.trim();
  if (trimmed === "") {
    throw new Error("DATABASE_URL is empty");
  }
  return trimmed;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "invalid-url";
  }
}

function extractSingleRow(rows: ReadonlyArray<Record<string, unknown>>): Record<string, unknown> {
  const [first] = rows;
  if (first === undefined) {
    throw new Error("Expected a single row from Postgres");
  }
  return first;
}

function readStringField(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  return typeof value === "string" ? value : "";
}

function readBooleanField(row: Record<string, unknown>, key: string): boolean {
  return row[key] === true;
}

async function captureRoleSnapshot(db: Db): Promise<RoleSnapshot> {
  const rows = await db.execute(sql`select
    coalesce(nullif(current_setting('role', true), ''), 'none') as current_role,
    coalesce(current_setting('request.jwt.claims', true), '') as jwt_claims,
    coalesce(current_setting('request.jwt.claim.sub', true), '') as jwt_sub,
    coalesce(current_setting('app.audit_actor_id', true), '') as audit_actor`);
  const row = extractSingleRow(rows);
  return {
    currentRole: readStringField(row, "current_role"),
    jwtClaims: readStringField(row, "jwt_claims"),
    jwtSub: readStringField(row, "jwt_sub"),
    auditActor: readStringField(row, "audit_actor"),
  };
}

async function restoreRoleSnapshot(db: Db, snapshot: RoleSnapshot): Promise<void> {
  await db.execute(sql`select
    set_config('role', ${snapshot.currentRole}, true),
    set_config('request.jwt.claims', ${snapshot.jwtClaims}, true),
    set_config('request.jwt.claim.sub', ${snapshot.jwtSub}, true),
    set_config('app.audit_actor_id', ${snapshot.auditActor}, true)`);
}

/** Switches the active Postgres transaction to a runtime role with local claims (ADR 0009 D1, D4). */
export async function setLocalRole(db: Db, target: TestRole): Promise<void> {
  switch (target.role) {
    case "authenticated": {
      const claims: Record<string, string> = { sub: target.userId, role: "authenticated" };
      if (target.aal !== undefined) {
        claims.aal = target.aal;
      }
      await db.execute(sql`select
        set_config('request.jwt.claims', ${JSON.stringify(claims)}, true),
        set_config('request.jwt.claim.sub', ${target.userId}, true),
        set_config('app.audit_actor_id', '', true),
        set_config('role', 'authenticated', true)`);
      return;
    }
    case "sumdoor_service": {
      await db.execute(sql`select
        set_config('request.jwt.claims', '', true),
        set_config('request.jwt.claim.sub', '', true),
        set_config('app.audit_actor_id', ${target.actorUserId ?? ""}, true),
        set_config('role', 'sumdoor_service', true)`);
      return;
    }
    default: {
      const exhaustive: never = target;
      return exhaustive;
    }
  }
}

/** Runs work inside a nested savepoint under a runtime role and restores the outer role on exit. */
export async function inRole<T>(
  db: Db,
  target: TestRole,
  work: (tx: Db) => Promise<T>,
): Promise<T> {
  const snapshot = await captureRoleSnapshot(db);
  return db.transaction(async (nested) => {
    await setLocalRole(nested, target);
    const result = await work(nested);
    await restoreRoleSnapshot(nested, snapshot);
    return result;
  });
}

/** Verifies that either authenticated or sumdoor_service holds INSERT on a table, refusing by table name otherwise. */
export async function assertRoleCanInsert(db: Db, qualifiedTable: string): Promise<void> {
  const parts = qualifiedTable.split(".");
  const [schemaName, tableName] = parts;
  if (parts.length !== 2 || !schemaName || !tableName) {
    throw new Error(
      `role test helper: expected schema-qualified table name, got ${qualifiedTable}`,
    );
  }
  const rows = await db.execute(sql`select
    has_table_privilege('authenticated', c.oid, 'INSERT') as auth_insert,
    has_table_privilege('sumdoor_service', c.oid, 'INSERT') as service_insert
  from pg_catalog.pg_class c
  join pg_catalog.pg_namespace n on (n.oid = c.relnamespace)
  where n.nspname = ${schemaName}
    and c.relname = ${tableName}
    and c.relkind in ('r', 'p')`);
  const [row] = rows;
  if (row === undefined) {
    throw new Error(`role test helper: table ${qualifiedTable} does not exist`);
  }
  if (!readBooleanField(row, "auth_insert") && !readBooleanField(row, "service_insert")) {
    throw new Error(
      `role test helper: neither authenticated nor sumdoor_service holds INSERT on ${qualifiedTable}`,
    );
  }
}

export type RoleTestDb = {
  readonly db: Db;
  readonly seededPersonas: () => Promise<SeededPersonas>;
  readonly withRolledBackTransaction: <T>(work: (tx: Db) => Promise<T>) => Promise<T>;
  readonly withRolledBackRole: <T>(role: TestRole, work: (tx: Db) => Promise<T>) => Promise<T>;
  readonly close: () => Promise<void>;
};

/** Opens a single-connection Drizzle client on DATABASE_URL for rolled-back role-scoped tests (ADR 0009 D1). */
export async function openRoleTestDb(databaseUrl?: string): Promise<RoleTestDb> {
  const url = resolveDatabaseUrl(databaseUrl);
  const client = postgres(url, { max: 1, onnotice: () => {}, connect_timeout: 5 });
  try {
    await client`select 1`;
  } catch (error) {
    await client.end({ timeout: 1 });
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `role test helper: \`select 1\` failed at ${hostOf(url)} (${message}): if no local stack runs, start a lane with \`bun run stack:new <lane>\`, or the default stack in the main checkout with \`bun run dev-bootstrap\``,
    );
  }
  const db: Db = drizzle(client, { schema });

  async function withRolledBackTransaction<T>(work: (tx: Db) => Promise<T>): Promise<T> {
    try {
      await db.transaction(async (tx) => {
        const result = await work(tx);
        throw new RollbackWithResult(result);
      });
    } catch (caught) {
      if (caught instanceof RollbackWithResult) {
        return caught.value;
      }
      throw caught;
    }
    throw new Error("role test helper: rolled-back transaction exited unexpectedly");
  }

  function withRolledBackRole<T>(role: TestRole, work: (tx: Db) => Promise<T>): Promise<T> {
    return withRolledBackTransaction(async (tx) => {
      await setLocalRole(tx, role);
      return work(tx);
    });
  }

  async function seededPersonas(): Promise<SeededPersonas> {
    return withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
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
          throw new Error(`role test helper: seeded persona ${email} not found on stack`);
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
    withRolledBackRole,
    close: () => client.end({ timeout: 5 }),
  };
}
