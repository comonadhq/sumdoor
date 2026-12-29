import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  type Mock,
  spyOn,
  test,
} from "bun:test";

import { TRPCError } from "@trpc/server";
import { sql } from "drizzle-orm";
import { z } from "zod";

import { afterPrivilegedMutation } from "../api/after-mutation";
import { doorError, type ErrorBody, errorBody } from "../api/errors";
import type { ApiKeyPrincipal, OAuthPrincipal, SpacePrincipal } from "../api/resolve-principal";
import { rlsContextStatement } from "../api/roles";
import { createApp } from "../app";
import type { DomainEvent, SpaceEvents } from "../services/emission";
import { auditedWrite } from "../services/platform/audit";
import type { Transaction } from "../trpc/context";
import {
  createCallerFactory,
  internalProcedure,
  privateProcedure,
  privilegedProcedure,
  router,
  rowScoped,
  spaceProcedure,
  superAdminCapabilities,
  superAdminProcedure,
} from "../trpc/init";
import { appRouter } from "../trpc/routers/_app";
import {
  ADMIN_ID,
  asServiceRole,
  contextFor,
  fullNameOf,
  keepUserRow,
  loginAs,
  openDatabase,
  OWNER_ID,
  SPACE_ROW_INPUT,
  spaceIdOf,
  spaceOfSpaceRow,
  userPrincipal,
  userRowOf,
} from "./harness";

const database = openDatabase();
let owner: SpacePrincipal;
let adminSpace: string;
let admin: SpacePrincipal;
let errorLog: Mock<typeof console.error>;
let ownerSnapshot: string;

beforeAll(async () => {
  ownerSnapshot = await userRowOf(database, OWNER_ID);
  owner = userPrincipal(OWNER_ID, await spaceIdOf(database, OWNER_ID));
  adminSpace = await spaceIdOf(database, ADMIN_ID);
  admin = userPrincipal(ADMIN_ID, adminSpace, "aal2");
});
afterAll(async () => {
  await asServiceRole(database, sql`delete from private.api_keys where name like 'ladder-%'`);
  await asServiceRole(
    database,
    sql`delete from private.platform_settings where key like 'ladder.%'`,
  );
  try {
    expect(await userRowOf(database, OWNER_ID)).toBe(ownerSnapshot);
  } finally {
    await database.$client.end();
  }
});
beforeEach(() => {
  errorLog = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => errorLog.mockRestore());

const sessionSettings = sql`select current_user as role,
  current_setting('statement_timeout') as timeout,
  nullif(current_setting('request.jwt.claims', true), '')::jsonb as claims,
  nullif(current_setting('app.audit_actor_id', true), '') as actor`;

async function settingsOf(db: Transaction) {
  const [row] = await db.execute(sessionSettings);
  return row;
}

const renameOwnUser = (db: Transaction, fullName: string | null) =>
  db.execute(sql`update public.users set full_name = ${fullName} where id = (select auth.uid())`);

const mintKey = (db: Transaction, principal: SpacePrincipal, name: string) =>
  db.execute(sql`insert into private.api_keys (space_id, user_id, name, hash, hint, scopes)
    values (${principal.spaceId}, ${principal.userId}, ${name}, ${`hash:${name}`}, 'test', '{}')`);

const ownerAal2 = (): SpacePrincipal => ({ ...owner, kind: "user", aal: "aal2" });
const READ = "profile.read";
const WRITE = "profile.write";

const ownerKey = (...scopes: string[]): ApiKeyPrincipal => ({
  kind: "api_key",
  userId: owner.userId,
  spaceId: owner.spaceId,
  keyId: crypto.randomUUID(),
  scopes,
  disabledTools: [],
});
const ownerToken = (...scopes: string[]): OAuthPrincipal => ({
  kind: "oauth",
  userId: owner.userId,
  spaceId: owner.spaceId,
  clientId: "ladder-client",
  scopes,
  resource: null,
});

const leakyProcedure = privateProcedure.use(({ ctx, next }) =>
  ctx.database.transaction(async (db) => {
    await db.execute(rlsContextStatement(ctx.principal));
    return next({ ctx: { db } });
  }),
);

const FULL_NAME = z.object({ fullName: z.string().nullable() });
const KEY_NAME = z.object({ name: z.string() });
const FACT = z.object({ key: z.string(), value: z.number() });

const setFact = (db: Transaction, fact: z.infer<typeof FACT>) =>
  db.execute(sql`insert into private.platform_settings (key, value)
    values (${fact.key}, ${JSON.stringify(fact.value)}::jsonb)
    on conflict (key) do update set value = excluded.value`);

const lockAdminRow = (db: Transaction) =>
  db.execute(
    sql`select user_id from private.platform_admin where user_id = ${ADMIN_ID} for update`,
  );

const factEntry = (fact: z.infer<typeof FACT>) => ({
  targetKind: "platform_settings",
  targetId: fact.key,
  spaceId: null,
  before: null,
  after: { value: fact.value },
});

const reachesNoSpace = (): readonly SpaceEvents[] => [];

const factSetIn = (spaceId: string, key: string): SpaceEvents => ({
  spaceId,
  events: [{ event: "api_key.revoked", keyParts: [key], payload: {} }],
});

const keyEntry = (name: string) => ({
  targetKind: "api_key",
  targetId: name,
  before: null,
  after: { name },
});

const keyMinted = (name: string): DomainEvent => ({
  event: "api_key.created",
  keyParts: [name, "api_key.created"],
  payload: { keyId: name },
});

const fixture = router({
  principal: privateProcedure.query(({ ctx }) => ctx.principal.userId),
  settings: spaceProcedure.query(({ ctx }) => settingsOf(ctx.db)),
  rename: spaceProcedure.input(FULL_NAME).mutation(async ({ ctx, input }) => {
    await renameOwnUser(ctx.db, input.fullName);
  }),
  readScoped: spaceProcedure.meta({ scope: READ }).query(({ ctx }) => ctx.principal.kind),
  settingsScoped: spaceProcedure.meta({ scope: READ }).query(({ ctx }) => settingsOf(ctx.db)),
  readUndeclared: spaceProcedure.query(({ ctx }) => ctx.principal.kind),
  renameScoped: spaceProcedure
    .meta({ scope: WRITE })
    .input(FULL_NAME)
    .mutation(async ({ ctx, input }) => {
      await renameOwnUser(ctx.db, input.fullName);
    }),
  renameThenFail: spaceProcedure.input(FULL_NAME).mutation(async ({ ctx, input }) => {
    await renameOwnUser(ctx.db, input.fullName);
    throw new Error("after the write");
  }),
  leakyRenameThenFail: leakyProcedure.input(FULL_NAME).mutation(async ({ ctx, input }) => {
    await renameOwnUser(ctx.db, input.fullName);
    throw new Error("after the write");
  }),
  renameInSpace: rowScoped(SPACE_ROW_INPUT, spaceOfSpaceRow)
    .input(FULL_NAME)
    .mutation(async ({ ctx, input }) => {
      await renameOwnUser(ctx.db, input.fullName);
    }),
  renameInSpaceThenFail: rowScoped(SPACE_ROW_INPUT, spaceOfSpaceRow)
    .input(FULL_NAME)
    .mutation(async ({ ctx, input }) => {
      await renameOwnUser(ctx.db, input.fullName);
      throw new Error("after the write");
    }),
  writingLoader: rowScoped(SPACE_ROW_INPUT, async (service, row) => {
    await setFact(service, { key: "ladder.loader", value: 1 });
    return spaceOfSpaceRow(service, row);
  }).query(() => "ran"),
  privilegedSettings: privilegedProcedure.query(({ ctx }) => settingsOf(ctx.db)),
  mint: privilegedProcedure
    .meta({ scope: WRITE })
    .input(KEY_NAME)
    .mutation(async ({ ctx, input }) => {
      await mintKey(ctx.db, ctx.principal, input.name);
      await afterPrivilegedMutation(ctx, keyEntry(input.name), [keyMinted(input.name)]);
    }),
  unauditedMint: privilegedProcedure
    .meta({ scope: WRITE })
    .input(KEY_NAME)
    .mutation(async ({ ctx, input }) => {
      await mintKey(ctx.db, ctx.principal, input.name);
    }),
  auditedThenUnauditedMint: privilegedProcedure
    .meta({ scope: WRITE })
    .input(KEY_NAME)
    .mutation(async ({ ctx, input }) => {
      await mintKey(ctx.db, ctx.principal, input.name);
      await afterPrivilegedMutation(ctx, keyEntry(input.name), [keyMinted(input.name)]);
      ctx.onAfterCommit(() => ctx.evictCredential(`evict:${input.name}`));
      await mintKey(ctx.db, ctx.principal, `${input.name}-second`);
    }),
  mintInQuery: privilegedProcedure.input(KEY_NAME).query(async ({ ctx, input }) => {
    await mintKey(ctx.db, ctx.principal, input.name);
  }),
  mintThenFail: privilegedProcedure.input(KEY_NAME).mutation(async ({ ctx, input }) => {
    await mintKey(ctx.db, ctx.principal, input.name);
    await afterPrivilegedMutation(ctx, keyEntry(input.name), [keyMinted(input.name)]);
    throw new Error("after the write");
  }),
  internalSettings: internalProcedure.query(({ ctx }) => settingsOf(ctx.db)),
  internalPrincipal: internalProcedure.query(({ ctx }) => ctx.principal),
  internalSetFact: internalProcedure.input(FACT).mutation(async ({ ctx, input }) => {
    await setFact(ctx.db, input);
  }),
  internalSetFactThenFail: internalProcedure.input(FACT).mutation(async ({ ctx, input }) => {
    await setFact(ctx.db, input);
    throw new Error("after the write");
  }),
  governed: superAdminProcedure("governance")
    .meta({ scope: "merchants.admin" })
    .query(({ ctx }) => settingsOf(ctx.db)),
  supported: superAdminProcedure("support").query(({ ctx }) => settingsOf(ctx.db)),
  setFactInQuery: superAdminProcedure("governance")
    .input(FACT)
    .query(async ({ ctx, input }) => {
      await setFact(ctx.db, input);
    }),
  auditedSetFact: superAdminProcedure("governance")
    .input(FACT)
    .mutation(({ ctx, input }) =>
      auditedWrite(ctx, factEntry(input), (db) => setFact(db, input), reachesNoSpace),
    ),
  auditedSetFactInSpace: superAdminProcedure("governance")
    .input(FACT)
    .mutation(({ ctx, input }) =>
      auditedWrite(
        ctx,
        { ...factEntry(input), spaceId: adminSpace, before: { value: 0 } },
        (db) => setFact(db, input),
        () => [factSetIn(adminSpace, input.key)],
      ),
    ),
  auditedSetFactInUnnamedSpace: superAdminProcedure("governance")
    .input(FACT.extend({ named: z.enum(["nothing", "another Space", "no event"]) }))
    .mutation(({ ctx, input }) =>
      auditedWrite(
        ctx,
        { ...factEntry(input), spaceId: adminSpace },
        (db) => setFact(db, input),
        () => {
          switch (input.named) {
            case "nothing":
              return [];
            case "another Space":
              return [factSetIn(owner.spaceId, input.key)];
            case "no event":
              return [{ spaceId: adminSpace, events: [] }];
            default: {
              const unknownCase: never = input.named;
              return unknownCase;
            }
          }
        },
      ),
    ),
  twoAuditedSetFacts: superAdminProcedure("governance")
    .input(FACT)
    .mutation(async ({ ctx, input }) => {
      const second = { key: `${input.key}.second`, value: input.value + 1 };
      await auditedWrite(ctx, factEntry(input), (db) => setFact(db, input), reachesNoSpace);
      await auditedWrite(ctx, factEntry(second), (db) => setFact(db, second), reachesNoSpace);
    }),
  auditedSetFactThenFail: superAdminProcedure("governance")
    .input(FACT)
    .mutation(async ({ ctx, input }) => {
      await auditedWrite(ctx, factEntry(input), (db) => setFact(db, input), reachesNoSpace);
      throw new Error("after the audited write");
    }),
  unauditedSetFact: superAdminProcedure("governance")
    .input(FACT)
    .mutation(async ({ ctx, input }) => {
      await setFact(ctx.db, input);
    }),
  auditedThenUnauditedSetFact: superAdminProcedure("governance")
    .input(FACT)
    .mutation(async ({ ctx, input }) => {
      await auditedWrite(ctx, factEntry(input), (db) => setFact(db, input), reachesNoSpace);
      await setFact(ctx.db, { key: `${input.key}.unaudited`, value: input.value });
    }),
  auditedThenUpdatedSetFact: superAdminProcedure("governance")
    .input(FACT)
    .mutation(async ({ ctx, input }) => {
      await auditedWrite(ctx, factEntry(input), (db) => setFact(db, input), reachesNoSpace);
      await setFact(ctx.db, { key: input.key, value: input.value + 1 });
    }),
  auditedThenDeletedSetFact: superAdminProcedure("governance")
    .input(FACT)
    .mutation(async ({ ctx, input }) => {
      await auditedWrite(ctx, factEntry(input), (db) => setFact(db, input), reachesNoSpace);
      await ctx.db.execute(sql`delete from private.platform_settings where key = ${input.key}`);
    }),
  unauditedThenAuditedSetFact: superAdminProcedure("governance")
    .input(FACT)
    .mutation(async ({ ctx, input }) => {
      await setFact(ctx.db, { key: `${input.key}.unaudited`, value: input.value });
      await auditedWrite(ctx, factEntry(input), (db) => setFact(db, input), reachesNoSpace);
    }),
  lockThenAuditedSetFact: superAdminProcedure("governance")
    .input(FACT)
    .mutation(async ({ ctx, input }) => {
      await lockAdminRow(ctx.db);
      await auditedWrite(ctx, factEntry(input), (db) => setFact(db, input), reachesNoSpace);
    }),
  lockInMutation: superAdminProcedure("governance").mutation(async ({ ctx }) => {
    await lockAdminRow(ctx.db);
    return "locked";
  }),
  spaceHandle: spaceProcedure.query(({ ctx }) => ctx.database !== undefined),
  rowHandle: rowScoped(SPACE_ROW_INPUT, spaceOfSpaceRow).query(
    ({ ctx }) => ctx.database !== undefined,
  ),
  privilegedHandle: privilegedProcedure.query(({ ctx }) => ctx.database !== undefined),
  internalHandle: internalProcedure.query(({ ctx }) => ctx.database !== undefined),
  superAdminHandle: superAdminProcedure("governance").query(
    ({ ctx }) => ctx.database !== undefined,
  ),
  readInMutation: superAdminProcedure("governance").mutation(
    async ({ ctx }) => (await settingsOf(ctx.db))?.role,
  ),
});

const callerFor = createCallerFactory(fixture);
type Caller = ReturnType<typeof callerFor>;

async function refusal(call: Promise<unknown>): Promise<ErrorBody> {
  const error = await call.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  if (!(error instanceof TRPCError)) throw new Error(`expected a TRPCError, got ${String(error)}`);
  return errorBody(error, "test-request");
}

async function sqlstate(run: Promise<unknown>): Promise<unknown> {
  const error = await run.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  return error instanceof Error && error.cause instanceof Error && "code" in error.cause
    ? error.cause.code
    : error;
}

async function factValue(key: string): Promise<unknown> {
  const [row] = await asServiceRole(
    database,
    sql`select value from private.platform_settings where key = ${key}`,
  );
  return row?.value;
}

async function auditRowsOf(requestId: string): Promise<unknown> {
  return asServiceRole(
    database,
    sql`select admin_id, capability, door, target_kind, target_id, space_id,
        before::text as before, after::text as after
      from private.platform_audit where request_id = ${requestId} order by target_id`,
  );
}

async function activitiesOf(requestId: string): Promise<unknown> {
  const [row] = await asServiceRole(
    database,
    sql`select count(*)::int as n from public.activities where correlation_id = ${requestId}`,
  );
  return row?.n;
}

async function keysNamed(name: string): Promise<unknown> {
  const [row] = await asServiceRole(
    database,
    sql`select count(*)::int as n from private.api_keys where name = ${name}`,
  );
  return row?.n;
}

const UNAUTHORIZED: ErrorBody = {
  error: "Authentication required",
  code: "UNAUTHORIZED",
  requestId: "test-request",
};
const INTERNAL: ErrorBody = {
  error: "Internal error",
  code: "INTERNAL",
  requestId: "test-request",
};
const CAPABILITY_REQUIRED: ErrorBody = {
  error: "Capability required",
  code: "CAPABILITY_REQUIRED",
  requestId: "test-request",
};
const SCOPE_UNDECLARED: ErrorBody = {
  error: "Scope required",
  code: "SCOPE_REQUIRED",
  requestId: "test-request",
};
const scopeRequired = (requiredScope: string): ErrorBody => ({
  ...SCOPE_UNDECLARED,
  requiredScope,
});

describe("spaceProcedure", () => {
  test("runs as authenticated, with the principal's claims and a 25 s statement timeout", async () => {
    expect(await callerFor(contextFor(database, owner)).settings()).toEqual({
      role: "authenticated",
      timeout: "25s",
      claims: { sub: OWNER_ID, role: "authenticated", aal: "aal1" },
      actor: null,
    });
  });

  test.each([
    ["an API key", () => ownerKey(READ)],
    ["an OAuth token", () => ownerToken(READ)],
  ] as const)("gives %s the claims of its User, with no aal", async (_case, principalOf) => {
    expect(await callerFor(contextFor(database, principalOf())).settingsScoped()).toEqual({
      role: "authenticated",
      timeout: "25s",
      claims: { sub: OWNER_ID, role: "authenticated" },
      actor: null,
    });
  });

  test("a transaction on sumdoor_api that skips the role switch is refused 42501", async () => {
    const skipped = database.transaction((tx) => tx.execute(sql`select id from public.spaces`));
    expect(await sqlstate(skipped)).toBe("42501");
  });
});

describe("a rung that wraps next() in a transaction", () => {
  test("a failed rollback callback preserves the refusal and runs the remaining callbacks", async () => {
    const order: number[] = [];
    const caller = router({
      conflict: spaceProcedure.mutation(({ ctx }) => {
        ctx.onRollback(() => order.push(1));
        ctx.onRollbackInTransaction(async () => {
          order.push(2);
          throw new Error("private cleanup detail");
        });
        throw doorError({ code: "CONFLICT", reason: "write_conflict" });
      }),
    }).createCaller(contextFor(database, owner));
    const { code, reason } = await refusal(caller.conflict());
    expect({ code, reason, order }).toEqual({
      code: "CONFLICT",
      reason: "write_conflict",
      order: [2, 1],
    });
    expect(errorLog.mock.calls).toEqual([
      [JSON.stringify({ level: "error", event: "rollback_callback_failed" })],
    ]);
  });

  test("a spaceProcedure that throws after its write leaves the row as it was", async () => {
    const before = await fullNameOf(database, OWNER_ID);
    const caller = callerFor(contextFor(database, owner));

    expect(await refusal(caller.renameThenFail({ fullName: "rolled back" }))).toEqual(INTERNAL);
    expect(await fullNameOf(database, OWNER_ID)).toBe(before);
  });

  test("the same write without the throw commits", async () => {
    const restoreOwner = await keepUserRow(database, OWNER_ID);
    const before = await fullNameOf(database, OWNER_ID);
    const caller = callerFor(contextFor(database, owner));
    try {
      await caller.rename({ fullName: "committed" });
      expect(await fullNameOf(database, OWNER_ID)).toBe("committed");
    } finally {
      await restoreOwner();
    }
    expect(await fullNameOf(database, OWNER_ID)).toBe(before);
  });

  test("a planted rung that returns { ok: false } without throwing commits the write", async () => {
    const restoreOwner = await keepUserRow(database, OWNER_ID);
    const caller = callerFor(contextFor(database, owner));
    try {
      expect(await refusal(caller.leakyRenameThenFail({ fullName: "leaked" }))).toEqual(INTERNAL);
      expect(await fullNameOf(database, OWNER_ID)).toBe("leaked");
    } finally {
      await restoreOwner();
    }
  });

  test("a rowScoped door that throws after its write leaves the row as it was", async () => {
    const restoreOwner = await keepUserRow(database, OWNER_ID);
    const before = await fullNameOf(database, OWNER_ID);
    const caller = callerFor(contextFor(database, owner));
    const id = owner.spaceId;
    try {
      const call = caller.renameInSpaceThenFail({ id, fullName: "rolled back" });
      expect(await refusal(call)).toEqual(INTERNAL);
      expect(await fullNameOf(database, OWNER_ID)).toBe(before);

      await caller.renameInSpace({ id, fullName: "committed" });
      expect(await fullNameOf(database, OWNER_ID)).toBe("committed");
    } finally {
      await restoreOwner();
    }
  });

  test("an internalProcedure that throws after its write leaves no row", async () => {
    const internal = { internalKeyPresented: "the-key", internalApiKey: "the-key" };
    const caller = callerFor(contextFor(database, null, internal));

    const call = caller.internalSetFactThenFail({ key: "ladder.internal_failed", value: 4 });
    expect(await refusal(call)).toEqual(INTERNAL);
    expect(await factValue("ladder.internal_failed")).toBeUndefined();

    await caller.internalSetFact({ key: "ladder.internal_committed", value: 5 });
    expect(await factValue("ladder.internal_committed")).toBe(5);
  });

  test("a privilegedProcedure that throws after its insert leaves no key", async () => {
    const caller = callerFor(contextFor(database, ownerAal2()));

    expect(await refusal(caller.mintThenFail({ name: "ladder-rolled-back" }))).toEqual(INTERNAL);
    expect(await keysNamed("ladder-rolled-back")).toBe(0);

    await caller.mint({ name: "ladder-committed" });
    expect(await keysNamed("ladder-committed")).toBe(1);
  });
});

describe("a rung that opens a transaction", () => {
  test("hands its door the transaction and no pool, so no write can leave it", async () => {
    const internal = { internalKeyPresented: "the-key", internalApiKey: "the-key" };
    const asOwner = callerFor(contextFor(database, owner));
    const handles = [
      await asOwner.spaceHandle(),
      await asOwner.rowHandle({ id: owner.spaceId }),
      await asOwner.privilegedHandle(),
      await callerFor(contextFor(database, null, internal)).internalHandle(),
      await callerFor(contextFor(database, admin)).superAdminHandle(),
    ];
    expect(handles).toEqual([false, false, false, false, false]);
  });
});

describe("rowScoped", () => {
  test("an input its schema refuses is a 400 naming the first issue, not the 403 of a foreign row", async () => {
    const call = callerFor(contextFor(database, owner)).renameInSpace({
      id: "not-a-uuid",
      fullName: "never",
    });

    expect(await refusal(call)).toEqual({
      error: "Invalid input",
      code: "BAD_REQUEST",
      reason: "id: Invalid GUID",
      requestId: "test-request",
    });
  });

  test("its loader reads on a read-only transaction, so a write there is refused and leaves no row", async () => {
    const call = callerFor(contextFor(database, owner)).writingLoader({ id: owner.spaceId });

    expect(await refusal(call)).toEqual(INTERNAL);
    expect(await factValue("ladder.loader")).toBeUndefined();
  });
});

describe("privateProcedure", () => {
  test("refuses a call with no principal with the 401 body", async () => {
    expect(await refusal(callerFor(contextFor(database, null)).principal())).toEqual(UNAUTHORIZED);
  });

  test("admits a resolved principal", async () => {
    expect(await callerFor(contextFor(database, owner)).principal()).toBe(OWNER_ID);
  });

  test("answers 401 with the error body on /trpc when no principal resolved", async () => {
    const app = createApp({ database, env: {}, router: fixture });
    const res = await app.request("/trpc/principal", { headers: { "x-request-id": "req-401" } });

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      error: {
        json: {
          message: "Authentication required",
          code: -32001,
          data: {
            error: "Authentication required",
            code: "UNAUTHORIZED",
            requestId: "req-401",
            httpStatus: 401,
          },
        },
      },
    });
  });
});

describe("the Scope a door declares in its meta", () => {
  test.each([
    ["a User, on a door that declares a Scope", () => owner, "readScoped"],
    ["a User, on a door that declares none", () => owner, "readUndeclared"],
    ["an API key that holds the declared Scope", () => ownerKey(READ), "readScoped"],
    ["an OAuth token that holds the declared Scope", () => ownerToken(READ), "readScoped"],
  ] as const)("admits %s", async (_case, principalOf, door) => {
    const principal = principalOf();
    expect(await callerFor(contextFor(database, principal))[door]()).toBe(principal.kind);
  });

  test("admits a write by an API key that holds the declared Scope", async () => {
    const restoreOwner = await keepUserRow(database, OWNER_ID);
    try {
      await callerFor(contextFor(database, ownerKey(WRITE))).renameScoped({ fullName: "scoped" });
      expect(await fullNameOf(database, OWNER_ID)).toBe("scoped");
    } finally {
      await restoreOwner();
    }
  });

  test.each([
    ["an API key", () => ownerKey(READ)],
    ["an OAuth token", () => ownerToken(READ)],
  ] as const)(
    "refuses a write by %s without the declared Scope with SCOPE_REQUIRED naming it, and writes nothing",
    async (_case, principalOf) => {
      const restoreOwner = await keepUserRow(database, OWNER_ID);
      const before = await fullNameOf(database, OWNER_ID);
      try {
        const caller = callerFor(contextFor(database, principalOf()));
        expect(await refusal(caller.renameScoped({ fullName: "refused" }))).toEqual(
          scopeRequired(WRITE),
        );
        expect(await fullNameOf(database, OWNER_ID)).toBe(before);
      } finally {
        await restoreOwner();
      }
    },
  );

  test("refuses a write by an API key on a door that declares no Scope, and writes nothing", async () => {
    const restoreOwner = await keepUserRow(database, OWNER_ID);
    const before = await fullNameOf(database, OWNER_ID);
    try {
      const caller = callerFor(contextFor(database, ownerKey(READ, WRITE)));
      expect(await refusal(caller.rename({ fullName: "undeclared" }))).toEqual(SCOPE_UNDECLARED);
      expect(await fullNameOf(database, OWNER_ID)).toBe(before);
    } finally {
      await restoreOwner();
    }
  });

  test.each([
    ["privateProcedure", (caller: Caller) => caller.principal()],
    ["spaceProcedure", (caller: Caller) => caller.readUndeclared()],
    ["rowScoped", (caller: Caller) => caller.rowHandle({ id: owner.spaceId })],
    ["privilegedProcedure", (caller: Caller) => caller.privilegedHandle()],
  ] as const)(
    "%s refuses an API key and an OAuth token on a door that declares no Scope",
    async (_rung, callOf) => {
      const bodies: ErrorBody[] = [];
      for (const principal of [ownerKey(READ, WRITE), ownerToken(READ, WRITE)]) {
        bodies.push(await refusal(callOf(callerFor(contextFor(database, principal)))));
      }
      expect(bodies).toEqual([SCOPE_UNDECLARED, SCOPE_UNDECLARED]);
    },
  );

  test("refuses before the rung opens a transaction", async () => {
    const broken = openDatabase(loginAs("sumdoor_api", "not-the-password"));
    try {
      const answerOf = (principal: SpacePrincipal) =>
        refusal(callerFor(contextFor(broken, principal)).readScoped());
      expect([await answerOf(ownerKey()), await answerOf(ownerKey(READ))]).toEqual([
        scopeRequired(READ),
        INTERNAL,
      ]);
    } finally {
      await broken.$client.end();
    }
  });
});

describe("privilegedProcedure", () => {
  test("runs as sumdoor_service with the principal as the audit actor", async () => {
    expect(await callerFor(contextFor(database, owner)).privilegedSettings()).toEqual({
      role: "sumdoor_service",
      timeout: "25s",
      claims: { sub: OWNER_ID, role: "authenticated", aal: "aal1" },
      actor: OWNER_ID,
    });
  });

  test.each([
    ["a User at AAL1", () => owner],
    ["an API key", () => ownerKey(WRITE)],
    ["an OAuth token", () => ownerToken(WRITE)],
  ] as const)(
    "refuses a write by %s with the CAPABILITY_REQUIRED body",
    async (_case, principalOf) => {
      const name = `ladder-refused-${principalOf().kind}`;
      const caller = callerFor(contextFor(database, principalOf()));

      expect(await refusal(caller.mint({ name }))).toEqual(CAPABILITY_REQUIRED);
      expect(await keysNamed(name)).toBe(0);
    },
  );

  test("admits a write by a User at AAL2 with afterMutation and records an audit row", async () => {
    const requestId = crypto.randomUUID();
    await callerFor({ ...contextFor(database, ownerAal2()), requestId }).mint({
      name: "ladder-aal2",
    });
    expect(await keysNamed("ladder-aal2")).toBe(1);
    expect(await auditRowsOf(requestId)).toEqual([
      {
        admin_id: null,
        capability: null,
        door: "mint",
        target_kind: "api_key",
        target_id: "ladder-aal2",
        space_id: owner.spaceId,
        before: null,
        after: `{"name": "ladder-aal2", "actorUserId": "${OWNER_ID}"}`,
      },
    ]);
  });

  test("refuses and rolls back a write that leaves no afterMutation audit row [control:DS-8]", async () => {
    const requestId = crypto.randomUUID();
    const caller = callerFor({ ...contextFor(database, ownerAal2()), requestId });

    expect(await refusal(caller.unauditedMint({ name: "ladder-unaudited-key" }))).toEqual(INTERNAL);
    expect(await keysNamed("ladder-unaudited-key")).toBe(0);
    expect(await auditRowsOf(requestId)).toEqual([]);
  });

  test("refuses and rolls back an unaudited write after afterMutation without firing onAfterCommit or telemetry", async () => {
    const requestId = crypto.randomUUID();
    const evicted: string[] = [];
    const infoLog = spyOn(console, "info").mockImplementation(() => {});
    try {
      const caller = callerFor({
        ...contextFor(database, ownerAal2(), undefined, (hash) => evicted.push(hash)),
        requestId,
      });

      expect(
        await refusal(caller.auditedThenUnauditedMint({ name: "ladder-after-audit" })),
      ).toEqual(INTERNAL);
      expect(await keysNamed("ladder-after-audit")).toBe(0);
      expect(await keysNamed("ladder-after-audit-second")).toBe(0);
      expect(await auditRowsOf(requestId)).toEqual([]);
      expect(evicted).toEqual([]);
      expect(infoLog).not.toHaveBeenCalled();
    } finally {
      infoLog.mockRestore();
    }
  });

  test("a query runs read only: a write by a User at AAL1 is refused 25006 and leaves no row", async () => {
    const call = callerFor(contextFor(database, owner)).mintInQuery({ name: "ladder-in-query" });

    expect(await refusal(call)).toEqual(INTERNAL);
    expect(errorLog.mock.calls.map(([line]) => JSON.parse(String(line)).sqlstate)).toEqual([
      "25006",
    ]);
    expect(await keysNamed("ladder-in-query")).toBe(0);
  });

  test("a ladder on the sumdoor_jobs login cannot enter it: the role switch is refused", async () => {
    const jobs = openDatabase(loginAs("sumdoor_jobs", "sumdoor_jobs"));
    try {
      const body = await refusal(callerFor(contextFor(jobs, owner)).privilegedSettings());
      expect(body).toEqual(INTERNAL);
      expect(errorLog.mock.calls.map(([line]) => JSON.parse(String(line)).sqlstate)).toEqual([
        "42501",
      ]);
    } finally {
      await jobs.$client.end();
    }
  });
});

describe("internalProcedure", () => {
  test("rules.run refuses a User bearer alone", async () => {
    expect(
      await refusal(
        appRouter
          .createCaller(contextFor(database, owner))
          .rules.run({ spaceId: owner.spaceId, ruleRunId: crypto.randomUUID() }),
      ),
    ).toEqual(UNAUTHORIZED);
  });
  test("runs as sumdoor_service with no actor when x-internal-key matches", async () => {
    const internal = { internalKeyPresented: "the-key", internalApiKey: "the-key" };
    expect(await callerFor(contextFor(database, null, internal)).internalSettings()).toEqual({
      role: "sumdoor_service",
      timeout: "25s",
      claims: null,
      actor: null,
    });
  });

  test("gives its door the internal principal, also when a bearer resolved to a User", async () => {
    const internal = { internalKeyPresented: "the-key", internalApiKey: "the-key" };

    expect(await callerFor(contextFor(database, owner, internal)).internalPrincipal()).toEqual({
      kind: "internal",
    });
  });

  test.each([
    ["a wrong key", "not-the-key", "the-key"],
    ["no key", undefined, "the-key"],
    ["a key while INTERNAL_API_KEY is unset", "the-key", undefined],
    ["an empty key against an empty INTERNAL_API_KEY", "", ""],
  ])("refuses %s with the 401 body", async (_case, presented, configured) => {
    const internal = { internalKeyPresented: presented, internalApiKey: configured };
    const caller = callerFor(contextFor(database, null, internal));
    expect(await refusal(caller.internalSettings())).toEqual(UNAUTHORIZED);
  });

  test("on /trpc it reads the key from the x-internal-key header", async () => {
    const app = createApp({ database, env: { INTERNAL_API_KEY: "the-key" }, router: fixture });

    const admitted = await app.request("/trpc/internalSettings", {
      headers: { "x-internal-key": "the-key" },
    });
    const refused = await app.request("/trpc/internalSettings", {
      headers: { "x-internal-key": "not-the-key" },
    });

    expect([admitted.status, refused.status]).toEqual([200, 401]);
  });
});

describe("superAdminProcedure", () => {
  const adminCaller = (requestId = "test-request") =>
    callerFor({ ...contextFor(database, admin), requestId });

  test("admits a Platform Admin at AAL2 holding the capability, as sumdoor_service with them as actor", async () => {
    expect(await adminCaller().governed()).toEqual({
      role: "sumdoor_service",
      timeout: "25s",
      claims: { sub: ADMIN_ID, role: "authenticated", aal: "aal2" },
      actor: ADMIN_ID,
    });
  });

  const adminKey = (): ApiKeyPrincipal => ({
    kind: "api_key",
    userId: ADMIN_ID,
    spaceId: adminSpace,
    keyId: crypto.randomUUID(),
    scopes: ["merchants.admin"],
    disabledTools: [],
  });
  const adminToken = (): OAuthPrincipal => ({
    kind: "oauth",
    userId: ADMIN_ID,
    spaceId: adminSpace,
    clientId: "ladder-client",
    scopes: ["merchants.admin"],
    resource: null,
  });

  test.each([
    ["a Platform Admin at AAL1", () => userPrincipal(ADMIN_ID, adminSpace, "aal1"), "governed"],
    [
      "a User with no Platform Admin row",
      () => userPrincipal(OWNER_ID, owner.spaceId, "aal2"),
      "governed",
    ],
    ["a Platform Admin without the door's capability", () => admin, "supported"],
    ["an API key of a Platform Admin", adminKey, "governed"],
    ["an OAuth token of a Platform Admin", adminToken, "governed"],
  ] as const)("refuses %s with the CAPABILITY_REQUIRED body", async (_case, principalOf, door) => {
    const caller = callerFor(contextFor(database, principalOf()));
    expect(await refusal(caller[door]())).toEqual(CAPABILITY_REQUIRED);
  });

  test("a mutation that writes through auditedWrite commits the write and one audit row", async () => {
    const requestId = crypto.randomUUID();
    await adminCaller(requestId).auditedSetFact({ key: "ladder.audited", value: 7 });

    expect(await factValue("ladder.audited")).toBe(7);
    expect(await auditRowsOf(requestId)).toEqual([
      {
        admin_id: ADMIN_ID,
        capability: "governance",
        door: "auditedSetFact",
        target_kind: "platform_settings",
        target_id: "ladder.audited",
        space_id: null,
        before: null,
        after: '{"value": 7}',
      },
    ]);
  });

  test("a mutation with two audited writes commits both writes and one audit row for each", async () => {
    const requestId = crypto.randomUUID();
    await adminCaller(requestId).twoAuditedSetFacts({ key: "ladder.twice", value: 3 });

    expect([await factValue("ladder.twice"), await factValue("ladder.twice.second")]).toEqual([
      3, 4,
    ]);
    const auditRow = (targetId: string, after: string) => ({
      admin_id: ADMIN_ID,
      capability: "governance",
      door: "twoAuditedSetFacts",
      target_kind: "platform_settings",
      target_id: targetId,
      space_id: null,
      before: null,
      after,
    });
    expect(await auditRowsOf(requestId)).toEqual([
      auditRow("ladder.twice", '{"value": 3}'),
      auditRow("ladder.twice.second", '{"value": 4}'),
    ]);
  });

  test("the audit row holds the Space and the before value that the door gives auditedWrite", async () => {
    const requestId = crypto.randomUUID();
    await adminCaller(requestId).auditedSetFactInSpace({ key: "ladder.in_space", value: 9 });

    expect(await auditRowsOf(requestId)).toEqual([
      {
        admin_id: ADMIN_ID,
        capability: "governance",
        door: "auditedSetFactInSpace",
        target_kind: "platform_settings",
        target_id: "ladder.in_space",
        space_id: adminSpace,
        before: '{"value": 0}',
        after: '{"value": 9}',
      },
    ]);
    expect(await activitiesOf(requestId)).toBe(1);
  });

  test.each(["nothing", "another Space", "no event"] as const)(
    "an audited write that reaches a Space and gives %s for it is refused and leaves no row",
    async (named) => {
      const requestId = crypto.randomUUID();
      const key = "ladder.unnamed_space";
      const call = adminCaller(requestId).auditedSetFactInUnnamedSpace({ key, value: 1, named });

      expect(await refusal(call)).toEqual(INTERNAL);
      expect(await factValue(key)).toBeUndefined();
      expect(await auditRowsOf(requestId)).toEqual([]);
      expect(await activitiesOf(requestId)).toBe(0);
    },
  );

  test("a mutation that writes without auditedWrite is refused and rolled back", async () => {
    const caller = adminCaller();
    expect(await refusal(caller.unauditedSetFact({ key: "ladder.unaudited", value: 1 }))).toEqual(
      INTERNAL,
    );
    expect(await factValue("ladder.unaudited")).toBeUndefined();
  });

  test.each([
    ["after", "auditedThenUnauditedSetFact"],
    ["before", "unauditedThenAuditedSetFact"],
  ] as const)("a write %s an audited write is refused and rolls both back", async (when, door) => {
    const requestId = crypto.randomUUID();
    const key = `ladder.unaudited_${when}`;

    expect(await refusal(adminCaller(requestId)[door]({ key, value: 8 }))).toEqual(INTERNAL);
    expect([await factValue(key), await factValue(`${key}.unaudited`)]).toEqual([
      undefined,
      undefined,
    ]);
    expect(await auditRowsOf(requestId)).toEqual([]);
  });

  test.each([
    ["an update", "auditedThenUpdatedSetFact", "ladder.updated_after"],
    ["a delete", "auditedThenDeletedSetFact", "ladder.deleted_after"],
  ] as const)(
    "%s after an audited write is refused and rolls both back",
    async (_case, door, key) => {
      const requestId = crypto.randomUUID();

      expect(await refusal(adminCaller(requestId)[door]({ key, value: 5 }))).toEqual(INTERNAL);
      expect(await factValue(key)).toBeUndefined();
      expect(await auditRowsOf(requestId)).toEqual([]);
    },
  );

  test("a mutation that writes nothing commits with no audit row", async () => {
    const requestId = crypto.randomUUID();
    expect(await adminCaller(requestId).readInMutation()).toBe("sumdoor_service");
    expect(await auditRowsOf(requestId)).toEqual([]);
  });

  test("a mutation that locks a row and then writes through auditedWrite commits with one audit row", async () => {
    const requestId = crypto.randomUUID();
    await adminCaller(requestId).lockThenAuditedSetFact({ key: "ladder.locked", value: 4 });

    expect(await factValue("ladder.locked")).toBe(4);
    expect(await auditRowsOf(requestId)).toEqual([
      {
        admin_id: ADMIN_ID,
        capability: "governance",
        door: "lockThenAuditedSetFact",
        target_kind: "platform_settings",
        target_id: "ladder.locked",
        space_id: null,
        before: null,
        after: '{"value": 4}',
      },
    ]);
  });

  test("a mutation that only locks a row commits with no audit row", async () => {
    const requestId = crypto.randomUUID();
    expect(await adminCaller(requestId).lockInMutation()).toBe("locked");
    expect(await auditRowsOf(requestId)).toEqual([]);
  });

  test("a door that throws after its audited write leaves neither the write nor the audit row", async () => {
    const requestId = crypto.randomUUID();
    const call = adminCaller(requestId).auditedSetFactThenFail({ key: "ladder.thrown", value: 2 });

    expect(await refusal(call)).toEqual(INTERNAL);
    expect(await factValue("ladder.thrown")).toBeUndefined();
    expect(await auditRowsOf(requestId)).toEqual([]);
  });

  test("a query runs read only: its write is refused 25006 and leaves no row", async () => {
    const call = adminCaller().setFactInQuery({ key: "ladder.in_query", value: 3 });

    expect(await refusal(call)).toEqual(INTERNAL);
    expect(errorLog.mock.calls.map(([line]) => JSON.parse(String(line)).sqlstate)).toEqual([
      "25006",
    ]);
    expect(await factValue("ladder.in_query")).toBeUndefined();
  });
});

describe("superAdminCapabilities", () => {
  test("reads each superadmin door's capability from its rung, under its full path", () => {
    const doors = router({
      open: spaceProcedure.query(() => "space"),
      admin: router({
        governed: superAdminProcedure("governance").query(() => "governance"),
        supported: superAdminProcedure("support")
          .input(FACT)
          .mutation(() => "support"),
      }),
    });
    expect(superAdminCapabilities(doors)).toEqual({
      "admin.governed": "governance",
      "admin.supported": "support",
    });
  });

  test("pins the app router's table of superadmin doors and the capability each requires", () => {
    expect(superAdminCapabilities(appRouter)).toEqual({
      "merchants.reviewQueue": "governance",
      "merchants.approve": "governance",
      "merchants.reject": "governance",
      "merchants.update": "governance",
      "merchants.retire": "governance",
      "merchants.takedown": "governance",
      "merchants.merge": "governance",
    });
  });
});
