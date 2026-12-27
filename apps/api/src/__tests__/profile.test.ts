import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";

import { TRPCError } from "@trpc/server";
import { sql } from "drizzle-orm";
import { z } from "zod";

import { afterPrivilegedMutation } from "../api/after-mutation";
import { type ErrorBody, errorBody } from "../api/errors";
import type { SpacePrincipal } from "../api/resolve-principal";
import { createApp } from "../app";
import { createManualAccount } from "../services/ledger/accounts";
import type { Transaction } from "../trpc/context";
import {
  createCallerFactory,
  privilegedProcedure,
  router,
  rowScoped,
  spaceProcedure,
} from "../trpc/init";
import { appRouter } from "../trpc/routers/_app";
import {
  asServiceRole,
  contextFor,
  keepPatReadLastUsed,
  loginAs,
  type MintedUser,
  mintUser,
  openDatabase,
  OWNER_ID,
  SEED_PAT_READ,
  serveJwks,
  SPACE_ROW_INPUT,
  spaceIdOf,
  spaceOfSpaceRow,
  type TestJwks,
  userPrincipal,
} from "./harness";

const database = openDatabase();
const app = createApp({ database, env: {}, router: appRouter });
const PAT_READ = { authorization: `Bearer ${SEED_PAT_READ}`, "x-request-id": "req-profile" };

let owner: SpacePrincipal;
let fresh: MintedUser;
let freshPrincipal: SpacePrincipal;
let restorePatRead: () => Promise<unknown>;
let errorLog: ReturnType<typeof spyOn<Console, "error">>;
let jwks: TestJwks;

beforeAll(async () => {
  jwks = await serveJwks();
  restorePatRead = await keepPatReadLastUsed(database);
  owner = userPrincipal(OWNER_ID, await spaceIdOf(database, OWNER_ID));
  fresh = await mintUser(`profile-${crypto.randomUUID()}@sumdoor.localhost`);
  freshPrincipal = userPrincipal(fresh.id, await spaceIdOf(database, fresh.id), "aal2");
});
afterAll(async () => {
  await asServiceRole(database, sql`delete from private.api_keys where name like 'profile-%'`);
  await fresh.drop();
  await restorePatRead();
  await jwks.stop();
  await database.$client.end();
});
beforeEach(() => {
  errorLog = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => errorLog.mockRestore());

async function refusal(call: Promise<unknown>): Promise<ErrorBody> {
  const error = await call.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  if (!(error instanceof TRPCError)) throw new Error(`expected a TRPCError, got ${String(error)}`);
  return errorBody(error, "test-request");
}

async function rest(path: string, init: RequestInit = {}) {
  const res = await app.request(path, { ...init, headers: { ...PAT_READ, ...init.headers } });
  return [res.status, await res.json()];
}

const ROW = z.object({ value: z.string().nullable() });

async function readAsService(statement: ReturnType<typeof sql>): Promise<string | null> {
  const [row] = await asServiceRole(database, statement);
  return ROW.parse(row).value;
}

const onboardedAtOf = (userId: string) =>
  readAsService(sql`select to_json(onboarded_at) #>> '{}' as value
    from public.users where id = ${userId}`);

const callApp = createCallerFactory(appRouter);

describe("profile.get", () => {
  test("GET /v1/profile with the seeded pat-read key answers its owner's Goal object [control:P-read]", async () => {
    expect(await rest("/v1/profile")).toEqual([
      200,
      {
        id: OWNER_ID,
        email: "owner@sumdoor.localhost",
        fullName: null,
        locale: "en-GB",
        timezone: "Europe/London",
        dateFormat: null,
        numberFormat: null,
        onboardedAt: await onboardedAtOf(OWNER_ID),
        space: { id: owner.spaceId, baseCurrency: "GBP", baseCurrencyRun: null, homeCountry: "GB" },
      },
    ]);
  });
});

describe("profile.update", () => {
  test("a profile.read key on PATCH /v1/profile answers 403 naming profile.write [control:P-scope]", async () => {
    const init = { method: "PATCH", body: JSON.stringify({ fullName: "Renamed" }) };
    expect(await rest("/v1/profile", init)).toEqual([
      403,
      {
        error: "Scope required",
        code: "SCOPE_REQUIRED",
        requiredScope: "profile.write",
        requestId: "req-profile",
      },
    ]);
    expect(
      await readAsService(sql`select full_name as value from public.users
      where id = ${OWNER_ID}`),
    ).toBeNull();
  });

  test.each([
    ["an unknown home country", { homeCountry: "ZZ" }, "homeCountry: unknown country"],
    ["an unknown Base currency", { baseCurrency: "ZZZ" }, "baseCurrency: unknown currency"],
    ["a locale that is not a BCP 47 tag", { locale: "en_GB" }, "locale: a locale is a BCP 47 tag"],
    [
      "a time zone that is not an IANA name",
      { timezone: "Mars/Olympus" },
      "timezone: a time zone is an IANA name",
    ],
    [
      "a UTC offset as the time zone",
      { timezone: "+01:00" },
      "timezone: a time zone is an IANA name",
    ],
    [
      "XXX as the Base currency",
      { baseCurrency: "XXX" },
      "baseCurrency: XXX is never a Base currency",
    ],
  ])("refuses %s with 400", async (_case, input, reason) => {
    const caller = callApp(contextFor(database, owner));
    expect(await refusal(caller.profile.update(input))).toEqual({
      error: "Invalid input",
      code: "BAD_REQUEST",
      reason,
      requestId: "test-request",
    });
  });

  test("stamps onboarded_at in the write that sets the second fact, and keeps it after [control:O-stamp]", async () => {
    const caller = callApp(contextFor(database, freshPrincipal));

    const homeOnly = await caller.profile.update({ homeCountry: "DE" });
    expect([homeOnly.onboardedAt, homeOnly.space.homeCountry]).toEqual([null, "DE"]);

    const both = await caller.profile.update({ baseCurrency: "EUR" });
    expect(both.onboardedAt).toBe(await onboardedAtOf(fresh.id));
    expect(both.onboardedAt).not.toBeNull();

    const later = await caller.profile.update({ homeCountry: "FR" });
    expect([later.onboardedAt, later.space]).toEqual([
      both.onboardedAt,
      { id: freshPrincipal.spaceId, baseCurrency: "EUR", baseCurrencyRun: null, homeCountry: "FR" },
    ]);
  });
});

describe("profile.update from the dashboard's superjson client", () => {
  let user: MintedUser;
  let principal: SpacePrincipal;

  beforeAll(async () => {
    user = await mintUser(`undefined-${crypto.randomUUID()}@sumdoor.localhost`);
    principal = userPrincipal(user.id, await spaceIdOf(database, user.id));
  });
  afterAll(() => user.drop());

  test("leaves out a User field whose value is undefined and writes the Space field", async () => {
    const updated = await callApp(contextFor(database, principal)).profile.update({
      homeCountry: "GB",
      fullName: undefined,
    });
    expect([updated.fullName, updated.space.homeCountry]).toEqual([null, "GB"]);
  });
});

const USER_FIELDS = z.object({
  fullName: z.string().nullable(),
  locale: z.string().nullable(),
  timezone: z.string().nullable(),
  dateFormat: z.string().nullable(),
  numberFormat: z.string().nullable(),
});

describe("profile.update on /v1 with the User's JWT", () => {
  let user: MintedUser;

  beforeAll(async () => {
    user = await mintUser(`fields-${crypto.randomUUID()}@sumdoor.localhost`);
  });
  afterAll(() => user.drop());

  test("PATCH /v1/profile writes each User field, and GET /v1/profile reads the same values back", async () => {
    const jwtApp = createApp({
      database,
      env: { SUPABASE_URL: jwks.supabaseUrl },
      router: appRouter,
    });
    const headers = {
      authorization: `Bearer ${await jwks.sign(user.id)}`,
      "content-type": "application/json",
    };
    const fields = {
      fullName: "Ada Lovelace",
      locale: "fr-FR",
      timezone: "Europe/Paris",
      dateFormat: "dd/MM/yyyy",
      numberFormat: "1 234,5",
    };
    const patched = await jwtApp.request("/v1/profile", {
      method: "PATCH",
      headers,
      body: JSON.stringify(fields),
    });
    const patchedFields = USER_FIELDS.parse(await patched.json());
    const read = await jwtApp.request("/v1/profile", { headers });

    expect([
      patched.status,
      patchedFields,
      read.status,
      USER_FIELDS.parse(await read.json()),
    ]).toEqual([200, fields, 200, fields]);
  });
});

describe("profile.update reads the Accounts of the Space through Ledger", () => {
  let jwtApp: ReturnType<typeof createApp>;
  let user: MintedUser;
  let principal: SpacePrincipal;
  let neighbour: MintedUser;

  const callerOf = (who: SpacePrincipal) => callApp(contextFor(database, who));
  const CHECKING = { name: "Checking", kind: "checking", currency: "GBP" } as const;

  async function onboardedUser(label: string) {
    const minted = await mintUser(`${label}-${crypto.randomUUID()}@sumdoor.localhost`);
    const who = userPrincipal(minted.id, await spaceIdOf(database, minted.id));
    await callerOf(who).profile.update({ homeCountry: "GB", baseCurrency: "EUR" });
    return { minted, who };
  }

  async function patch(requestId: string, input: Record<string, string>) {
    const res = await jwtApp.request("/v1/profile", {
      method: "PATCH",
      headers: {
        authorization: `Bearer ${await jwks.sign(user.id)}`,
        "content-type": "application/json",
        "x-request-id": requestId,
      },
      body: JSON.stringify(input),
    });
    return [res.status, await res.json()];
  }

  const confirmAnswer = (requestId: string) => [
    412,
    {
      error: "Confirmation required",
      code: "CONFIRM_REQUIRED",
      reason: expect.any(String),
      requestId,
    },
  ];

  const storedProfile = async () => {
    const { fullName, space } = await callerOf(principal).profile.get();
    return { fullName, baseCurrency: space.baseCurrency };
  };

  const activitiesOf = (requestId: string) =>
    countOf(sql`select count(*)::int as n from public.activities
      where space_id = ${principal.spaceId} and correlation_id = ${requestId}`);

  beforeAll(async () => {
    jwtApp = createApp({
      database,
      env: { SUPABASE_URL: jwks.supabaseUrl, SUMDOOR_ENCRYPTION_KEY: "profile-test-key" },
      router: appRouter,
    });
    const withAccount = await onboardedUser("neighbour");
    neighbour = withAccount.minted;
    await callerOf(withAccount.who).accounts.createManual(CHECKING);
  });
  afterAll(() => neighbour.drop());
  beforeEach(async () => {
    const { minted, who } = await onboardedUser("locked");
    user = minted;
    principal = who;
  });
  afterEach(() => user.drop());

  test.each([
    ["an active Account", true],
    ["only a disabled Account", false],
  ])(
    "PATCH /v1/profile of a Space with %s asks for confirmation of a new Base currency and writes nothing [control:P-locked]",
    async (_case, enabled) => {
      const caller = callerOf(principal);
      const account = await caller.accounts.createManual(CHECKING);
      if (!enabled) await caller.accounts.update({ id: account.id, enabled });

      expect(await patch("req-locked", { baseCurrency: "USD", fullName: "Ada" })).toEqual(
        confirmAnswer("req-locked"),
      );
      expect(await storedProfile()).toEqual({ fullName: null, baseCurrency: "EUR" });
      expect(await activitiesOf("req-locked")).toBe(0);
    },
  );

  test("a Space with no Account takes a new Base currency while another Space has one", async () => {
    expect(await patch("req-open", { baseCurrency: "USD" })).toMatchObject([
      200,
      { baseCurrencyRunId: null },
    ]);
    expect(await storedProfile()).toEqual({ fullName: null, baseCurrency: "USD" });
    expect(await activitiesOf("req-open")).toBe(1);
  });

  test("a Space with an Account takes the other fields beside the Base currency it already has", async () => {
    const caller = callerOf(principal);
    await caller.accounts.createManual(CHECKING);
    const fields = {
      fullName: "Ada Lovelace",
      locale: "fr-FR",
      timezone: "Europe/Paris",
      dateFormat: "dd/MM/yyyy",
      numberFormat: "1 234,5",
    };

    await caller.profile.update({ ...fields, homeCountry: "FR", baseCurrency: "EUR" });

    expect(await caller.profile.get()).toMatchObject({
      ...fields,
      space: { homeCountry: "FR", baseCurrency: "EUR" },
    });
  });

  async function patchDuringAccountInsert(input: Record<string, string>, expectedWaiters: 0 | 1) {
    const maintenance = openDatabase(loginAs("postgres", "postgres"));
    const waitersOn = async (holder: unknown) => {
      const [row] = await maintenance.execute(sql`select count(*)::int as n from pg_stat_activity
        where ${holder}::int = any(pg_blocking_pids(pid))`);
      return row?.n;
    };
    try {
      const result = await maintenance.transaction(async (db) => {
        const [holder] = await db.execute(sql`select pg_backend_pid() as pid`);
        expect((await createManualAccount(db, principal.spaceId, CHECKING)).ok).toBe(true);
        const saving = patch("req-race", input);
        for (let tries = 0; tries < 100; tries += 1) {
          const response = await Promise.race([saving, Bun.sleep(20)]);
          const waiters = await waitersOn(holder?.pid);
          if (response !== undefined || waiters !== 0) return { saving, waiters };
        }
        throw new Error("PATCH /v1/profile neither finished nor waited for the Account insert");
      });
      const response = await result.saving;
      expect(result.waiters).toBe(expectedWaiters);
      return response;
    } finally {
      await maintenance.$client.end();
    }
  }

  test("PATCH /v1/profile saves a name and locale during an open Account insert", async () => {
    const fields = { fullName: "Ada", locale: "fr-FR" };
    expect(await patchDuringAccountInsert(fields, 0)).toMatchObject([200, fields]);
  });

  test("PATCH /v1/profile saves a name with the current Base currency during an open Account insert", async () => {
    expect(
      await patchDuringAccountInsert({ fullName: "Ada", baseCurrency: "EUR" }, 0),
    ).toMatchObject([200, { fullName: "Ada", space: { baseCurrency: "EUR" } }]);
  });

  test("PATCH /v1/profile refuses an unknown Base currency during an open Account insert", async () => {
    expect(await patchDuringAccountInsert({ baseCurrency: "ZZZ" }, 0)).toMatchObject([
      400,
      { code: "BAD_REQUEST", reason: "baseCurrency: unknown currency" },
    ]);
  });

  test("repair in the current Base currency waits for the Account insert too", async () => {
    await asServiceRole(
      database,
      sql`insert into public.base_currency_runs
      (space_id, from_currency, to_currency, status, finished_at)
      values (${principal.spaceId}, 'EUR', 'USD', 'failed', now())`,
    );
    expect(await patchDuringAccountInsert({ baseCurrency: "EUR" }, 1)).toEqual(
      confirmAnswer("req-race"),
    );
    expect(await activitiesOf("req-race")).toBe(0);
  });

  test("a new Base currency waits for an Account that another transaction creates, then asks for confirmation", async () => {
    expect(await patchDuringAccountInsert({ baseCurrency: "USD" }, 1)).toEqual(
      confirmAnswer("req-race"),
    );
    expect(await storedProfile()).toEqual({ fullName: null, baseCurrency: "EUR" });
    expect(await activitiesOf("req-race")).toBe(0);
  });
});

describe("profile.options", () => {
  test("REST and tRPC answer the same object, without XXX and with country defaults [control:P-options]", async () => {
    const [status, body] = await rest("/v1/profile/options");
    const viaTrpc = await callApp(contextFor(database, owner)).profile.options();

    expect([status, body]).toEqual([200, viaTrpc]);
    expect(viaTrpc.currencies.map(({ code }) => code)).not.toContain("XXX");
    expect(viaTrpc.currencies).toContainEqual({ code: "GBP", exponent: 2 });
    expect(viaTrpc.countries).toContainEqual({
      code: "GB",
      currencyDefault: "GBP",
      localeDefault: "en-GB",
      timezoneDefault: "Europe/London",
    });
    expect(viaTrpc.countries).toContainEqual({
      code: "JP",
      currencyDefault: null,
      localeDefault: null,
      timezoneDefault: null,
    });
  });
});

const KEY_NAME = z.object({ name: z.string() });

const mintKey = (db: Transaction, principal: SpacePrincipal, name: string) =>
  db.execute(sql`insert into private.api_keys (space_id, user_id, name, hash, hint, scopes)
    values (${principal.spaceId}, ${principal.userId}, ${name}, ${`hash:${name}`}, 'test', '{}')`);

const gated = createCallerFactory(
  router({
    renameSelf: spaceProcedure.input(KEY_NAME).mutation(async ({ ctx, input }) => {
      await ctx.db.execute(sql`update public.users set full_name = ${input.name}
        where id = (select auth.uid())`);
    }),
    renameInSpace: rowScoped(SPACE_ROW_INPUT, spaceOfSpaceRow)
      .input(KEY_NAME)
      .mutation(async ({ ctx, input }) => {
        await ctx.db.execute(sql`update public.users set full_name = ${input.name}
          where id = (select auth.uid())`);
      }),
    developer: router({
      apiKeysCreate: privilegedProcedure.input(KEY_NAME).mutation(async ({ ctx, input }) => {
        await mintKey(ctx.db, ctx.principal, input.name);
        await afterPrivilegedMutation(
          ctx,
          {
            targetKind: "api_key",
            targetId: input.name,
            before: null,
            after: { name: input.name },
          },
          [{ event: "api_key.created", keyParts: [input.name], payload: {} }],
        );
      }),
    }),
    oauth: router({
      allow: privilegedProcedure.input(KEY_NAME).mutation(async ({ ctx, input }) => {
        await ctx.db.execute(sql`insert into private.oauth_codes (code_hash, client_id, user_id,
            space_id, scopes, code_challenge, code_challenge_method, redirect_uri, expires_at)
          values (${`hash:${input.name}`}, 'profile-client', ${ctx.principal.userId},
            ${ctx.principal.spaceId}, '{profile.read}', 'challenge', 'S256',
            'http://127.0.0.1:1/callback', now() + interval '5 minutes')`);
        await afterPrivilegedMutation(
          ctx,
          {
            targetKind: "oauth_code",
            targetId: input.name,
            before: null,
            after: { name: input.name },
          },
          [{ event: "oauth.client_authorised", keyParts: [input.name], payload: {} }],
        );
      }),
    }),
  }),
);

const ONBOARDING_INCOMPLETE: ErrorBody = {
  error: "Conflict",
  code: "CONFLICT",
  reason: "onboarding_incomplete",
  requestId: "test-request",
};

async function countOf(statement: ReturnType<typeof sql>): Promise<number> {
  const [row] = await asServiceRole(database, statement);
  return z.object({ n: z.number() }).parse(row).n;
}

const keysNamed = (name: string) =>
  countOf(sql`select count(*)::int as n from private.api_keys where name = ${name}`);

const usersNamed = (userId: string, name: string) =>
  countOf(sql`select count(*)::int as n from public.users
    where id = ${userId} and full_name = ${name}`);

const codesNamed = (name: string) =>
  countOf(sql`select count(*)::int as n from private.oauth_codes
    where code_hash = ${`hash:${name}`}`);

type Gated = ReturnType<typeof gated>;
type GatedCall = (caller: Gated, spaceId: string, name: string) => Promise<unknown>;
type Written = (userId: string, name: string) => Promise<number>;

const GATED_DOORS: readonly (readonly [string, string, GatedCall, Written])[] = [
  [
    "a Space mutation [control:O-space]",
    "space",
    (caller, _spaceId, name) => caller.renameSelf({ name }),
    usersNamed,
  ],
  [
    "an id-addressed Space mutation [control:O-row]",
    "row",
    (caller, spaceId, name) => caller.renameInSpace({ id: spaceId, name }),
    usersNamed,
  ],
  [
    "API-key creation [control:O-key]",
    "key",
    (caller, _spaceId, name) => caller.developer.apiKeysCreate({ name }),
    (_userId, name) => keysNamed(name),
  ],
  [
    "the OAuth Allow [control:O-allow]",
    "allow",
    (caller, _spaceId, name) => caller.oauth.allow({ name }),
    (_userId, name) => codesNamed(name),
  ],
];

describe("the onboarding gate on the ladder", () => {
  let notOnboarded: MintedUser;
  let onboarded: MintedUser;
  let refused: SpacePrincipal;
  let admitted: SpacePrincipal;

  beforeAll(async () => {
    await asServiceRole(
      database,
      sql`insert into private.oauth_clients (client_id, name, redirect_uris, scopes,
          registration_kind)
        values ('profile-client', 'Profile fixture', '{http://127.0.0.1:1/callback}',
          '{profile.read}', 'dcr')`,
    );
    notOnboarded = await mintUser(`gate-${crypto.randomUUID()}@sumdoor.localhost`);
    refused = userPrincipal(notOnboarded.id, await spaceIdOf(database, notOnboarded.id), "aal2");
    onboarded = await mintUser(`admit-${crypto.randomUUID()}@sumdoor.localhost`);
    admitted = userPrincipal(onboarded.id, await spaceIdOf(database, onboarded.id), "aal2");
    await callApp(contextFor(database, admitted)).profile.update({
      homeCountry: "GB",
      baseCurrency: "GBP",
    });
  });
  afterAll(async () => {
    await asServiceRole(
      database,
      sql`delete from private.oauth_clients
      where client_id = 'profile-client'`,
    );
    await notOnboarded.drop();
    await onboarded.drop();
  });

  test.each(GATED_DOORS)(
    "answers 409 onboarding_incomplete to %s of a User not yet onboarded, and writes nothing",
    async (_case, slug, call, written) => {
      const name = `profile-refused-${slug}`;
      expect(
        await refusal(call(gated(contextFor(database, refused)), refused.spaceId, name)),
      ).toEqual(ONBOARDING_INCOMPLETE);
      expect(await written(notOnboarded.id, name)).toBe(0);
    },
  );

  test.each(GATED_DOORS)(
    "admits %s once the User is onboarded",
    async (_case, slug, call, written) => {
      const name = `profile-admitted-${slug}`;
      await call(gated(contextFor(database, admitted)), admitted.spaceId, name);
      expect(await written(onboarded.id, name)).toBe(1);
    },
  );
});
