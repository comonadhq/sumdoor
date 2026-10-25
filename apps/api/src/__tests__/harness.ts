import { createDatabase, type Database } from "@nech/db";
import { sql } from "drizzle-orm";
import type { SpacePrincipal } from "../api/resolve-principal";
import type { Context } from "../trpc/context";

export const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://nech_api:nech_api@127.0.0.1:54822/postgres";

// Source: packages/supabase/supabase/seed.sql (the personas).
export const OWNER_ID = "00000000-0000-4000-8000-000000000001";
export const OTHER_ID = "00000000-0000-4000-8000-000000000002";
export const ADMIN_ID = "00000000-0000-4000-8000-000000000003";
export const SEED_PAT_READ = "nech_pat_seedPatReadLocalStacksOnlySyntheticKey00000";

export function openDatabase(url = DATABASE_URL): Database {
  return createDatabase(url);
}

export function loginAs(user: string, password: string): string {
  const url = new URL(DATABASE_URL);
  url.username = user;
  url.password = password;
  return url.toString();
}

export async function asServiceRole(database: Database, statement: ReturnType<typeof sql>) {
  return database.transaction(async (tx) => {
    await tx.execute(sql`set local role nech_service`);
    return tx.execute(statement);
  });
}

export async function spaceIdOf(database: Database, userId: string): Promise<string> {
  const [row] = await asServiceRole(
    database,
    sql`select id from public.spaces where owner_id = ${userId}`,
  );
  if (typeof row?.id !== "string")
    throw new Error(`no seeded Space for ${userId}: run bun run seed`);
  return row.id;
}

export function userPrincipal(
  userId: string,
  spaceId: string,
  aal: "aal1" | "aal2" = "aal1",
): SpacePrincipal {
  return { kind: "user", userId, spaceId, aal };
}

export function contextFor(
  database: Database,
  principal: SpacePrincipal | null,
  internal: Pick<Context, "internalKeyPresented" | "internalApiKey"> = {
    internalKeyPresented: undefined,
    internalApiKey: undefined,
  },
): Context {
  return { database, principal, requestId: "test-request", ...internal };
}
