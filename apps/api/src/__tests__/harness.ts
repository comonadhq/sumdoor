import { createDatabase, type Database, users } from "@sumdoor/db";
import { getTableColumns, sql } from "drizzle-orm";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { z } from "zod";

import type { Aal, SpacePrincipal } from "../api/resolve-principal";
import type { WriteHooks } from "../services/ledger/snapshot-trigger";
import type { Context, Transaction } from "../trpc/context";

// Source: docs/DEPLOYMENT.md §5.5.
const CI_STACK_URL = "postgresql://sumdoor_api:sumdoor_api@127.0.0.1:54822/postgres";

export function databaseUrlFrom(env: Readonly<Record<string, string | undefined>>): string {
  const value = env.DATABASE_URL;
  if (value !== undefined && value.trim() !== "") return value;
  if (env.CI === "true") return CI_STACK_URL;
  throw new Error(
    "DATABASE_URL is unset: these tests write rows, so outside CI they run only on the stack it names (`bun run stack:new <lane>` renders it)",
  );
}

export const DATABASE_URL = databaseUrlFrom(process.env);

// Source: packages/supabase/supabase/seed.sql.
export const OWNER_ID = "00000000-0000-4000-8000-000000000001";
export const OTHER_ID = "00000000-0000-4000-8000-000000000002";
export const ADMIN_ID = "00000000-0000-4000-8000-000000000003";
export const SEED_PAT_READ = "sumdoor_pat_seedPatReadLocalStacksOnlySyntheticKey00000";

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
    await tx.execute(sql`set local role sumdoor_service`);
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

export async function withPinnedDay<T>(day: string, run: () => Promise<T>): Promise<T> {
  const before = process.env.SUMDOOR_TODAY;
  process.env.SUMDOOR_TODAY = day;
  try {
    return await run();
  } finally {
    if (before === undefined) delete process.env.SUMDOOR_TODAY;
    else process.env.SUMDOOR_TODAY = before;
  }
}

type Triggered = {
  readonly id: string;
  readonly payload: unknown;
  readonly idempotencyKey: string | undefined;
};

export function recordTriggers(): {
  readonly hooks: WriteHooks;
  readonly triggered: readonly Triggered[];
} {
  const triggered: Triggered[] = [];
  return {
    triggered,
    hooks: {
      requestId: "test-request",
      triggerAfterCommit: (id, payload, options) => {
        triggered.push({ id, payload, idempotencyKey: options?.idempotencyKey });
      },
    },
  };
}

export async function fullNameOf(database: Database, userId: string): Promise<unknown> {
  const [row] = await asServiceRole(
    database,
    sql`select full_name from public.users where id = ${userId}`,
  );
  return row?.full_name;
}

export async function userRowOf(database: Database, userId: string): Promise<string> {
  const [row] = await asServiceRole(
    database,
    sql`select to_jsonb(u)::text as snapshot from public.users u where id = ${userId}`,
  );
  return z.object({ snapshot: z.string() }).parse(row).snapshot;
}

function requireLocalStack(fixture: string): void {
  const host = new URL(DATABASE_URL).hostname;
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "[::1]") {
    throw new Error(`${fixture} requires a local test stack`);
  }
}

export async function keepUserRow(
  database: Database,
  userId: string,
): Promise<() => Promise<void>> {
  requireLocalStack("User fixture restoration");
  const snapshot = await userRowOf(database, userId);
  return async () => {
    if ((await userRowOf(database, userId)) !== snapshot) {
      const maintenance = openDatabase(loginAs("postgres", "postgres"));
      const columns = sql.join(
        Object.values(getTableColumns(users)).map((column) => sql.identifier(column.name)),
        sql`, `,
      );
      try {
        await maintenance.transaction(async (tx) => {
          await tx.execute(sql`set local session_replication_role = replica`);
          await tx.execute(sql`update public.users set (${columns}) =
            (select ${columns} from jsonb_populate_record(null::public.users, ${snapshot}::jsonb))
            where id = ${userId}`);
        });
      } finally {
        await maintenance.$client.end();
      }
    }
    if ((await userRowOf(database, userId)) !== snapshot) {
      throw new Error("The complete borrowed User row was not restored");
    }
  };
}

export type MintedUser = { readonly id: string; readonly drop: () => Promise<void> };

export async function mintUser(email: string): Promise<MintedUser> {
  requireLocalStack("A minted User");
  const maintenance = openDatabase(loginAs("postgres", "postgres"));
  const id = crypto.randomUUID();
  await maintenance.execute(sql`insert into auth.users (instance_id, id, aud, role, email,
      email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
      confirmation_token, recovery_token, email_change_token_new, email_change)
    values ('00000000-0000-0000-0000-000000000000', ${id}, 'authenticated', 'authenticated',
      ${email}, now(), '{"provider":"email","providers":["email"]}', '{}', now(), now(),
      '', '', '', '')`);
  return {
    id,
    drop: async () => {
      try {
        await maintenance.execute(sql`delete from auth.users where id = ${id}`);
      } finally {
        await maintenance.$client.end();
      }
    },
  };
}

export async function keepPatReadLastUsed(database: Database): Promise<() => Promise<unknown>> {
  const [row] = await asServiceRole(
    database,
    sql`select last_used_at::text as seeded from private.api_keys where name = 'pat-read'`,
  );
  const seeded = typeof row?.seeded === "string" ? row.seeded : null;
  return () =>
    asServiceRole(
      database,
      sql`update private.api_keys set last_used_at = ${seeded}::timestamptz where name = 'pat-read'`,
    );
}

export const SPACE_ROW_INPUT = z.object({ id: z.guid() });

export async function spaceOfSpaceRow(
  service: Transaction,
  input: z.output<typeof SPACE_ROW_INPUT>,
) {
  const [row] = await service.execute(sql`select id from public.spaces where id = ${input.id}`);
  return typeof row?.id === "string" ? row.id : undefined;
}

export type TestJwks = {
  readonly supabaseUrl: string;
  readonly jwksUrl: string;
  readonly sign: (userId: string, aal?: Aal) => Promise<string>;
  readonly stop: () => Promise<void>;
};

const SUPABASE_JWKS_PATH = "/auth/v1/.well-known/jwks.json";
const EXPLICIT_JWKS_PATH = "/keys.json";

export async function serveJwks(): Promise<TestJwks> {
  const pair = await generateKeyPair("ES256", { extractable: true });
  const kid = crypto.randomUUID();
  const keys = [{ ...(await exportJWK(pair.publicKey)), kid, alg: "ES256" }];
  const paths = new Set([SUPABASE_JWKS_PATH, EXPLICIT_JWKS_PATH]);
  const server = Bun.serve({
    port: 0,
    fetch: (req) =>
      paths.has(new URL(req.url).pathname)
        ? Response.json({ keys })
        : new Response("not here", { status: 404 }),
  });
  const base = `http://127.0.0.1:${server.port}`;
  return {
    supabaseUrl: base,
    jwksUrl: `${base}${EXPLICIT_JWKS_PATH}`,
    sign: (userId, aal = "aal1") =>
      new SignJWT({ aal, role: "authenticated" })
        .setProtectedHeader({ alg: "ES256", kid })
        .setSubject(userId)
        .setAudience("authenticated")
        .setExpirationTime("1h")
        .sign(pair.privateKey),
    stop: () => server.stop(true),
  };
}

export function userPrincipal(userId: string, spaceId: string, aal: Aal = "aal1"): SpacePrincipal {
  return { kind: "user", userId, spaceId, aal };
}

export function contextFor(
  database: Database,
  principal: SpacePrincipal | null,
  internal: Pick<Context, "internalKeyPresented" | "internalApiKey"> = {
    internalKeyPresented: undefined,
    internalApiKey: undefined,
  },
  evictCredential: (credentialHash: string) => void = () => {},
): Context {
  return {
    database,
    principal,
    requestId: "test-request",
    entryDoor: "trpc",
    encryptionKey: undefined,
    evictCredential,
    ...internal,
  };
}
