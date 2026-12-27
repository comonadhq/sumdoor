import { afterAll, beforeAll, describe, expect, type Mock, spyOn, test } from "bun:test";

import * as Sentry from "@sentry/bun";
import { sql } from "drizzle-orm";
import { z } from "zod";

import { afterMutation, afterPrivilegedMutation } from "../api/after-mutation";
import type { SpacePrincipal } from "../api/resolve-principal";
import { rlsContextStatement } from "../api/roles";
import { createApp } from "../app";
import type { DomainEvent } from "../services/emission";
import { registerActivityConsumer } from "../services/notifications/events";
import { auditedWrite } from "../services/platform/audit";
import type { Context, Transaction } from "../trpc/context";
import {
  createCallerFactory,
  privilegedProcedure,
  router,
  spaceProcedure,
  superAdminProcedure,
} from "../trpc/init";
import { appRouter } from "../trpc/routers/_app";
import { computeS256Challenge } from "../utils/pkce";
import {
  ADMIN_ID,
  asServiceRole,
  contextFor,
  fullNameOf,
  loginAs,
  type MintedUser,
  mintUser,
  openDatabase,
  serveJwks,
  spaceIdOf,
  type TestJwks,
  userPrincipal,
} from "./harness";

const database = openDatabase();
const REDIRECT_URI = "https://claude.ai/api/mcp/auth_callback";
const VERIFIER = "activity_wiring_verifier_abcdefghijklmnopqrstuvwxyz_01234";

const ACTIVITY = z.object({
  type: z.string(),
  band: z.string(),
  priority: z.number(),
  actorKind: z.string(),
  actorId: z.string().nullable(),
  door: z.string().nullable(),
  payload: z.record(z.string(), z.unknown()),
  undo: z.unknown(),
  dedupKey: z.string(),
  userId: z.string().nullable(),
});

const MUTATION_LINE = z.object({ event: z.literal("API Mutation") });

type Person = {
  readonly user: MintedUser;
  readonly spaceId: string;
  readonly jwt: string;
  readonly principal: SpacePrincipal;
};

let jwks: TestJwks;
let app: ReturnType<typeof createApp>;
let owner: Person;
let other: Person;
let admin: SpacePrincipal;
let errorLog: Mock<typeof console.error>;

const runtimeRequestId = crypto.randomUUID();
const unregisterRuntime = registerActivityConsumer({
  event: "profile.updated",
  id: "test.visible_spaces",
  kind: "inline",
  run: async ({ envelope }, runtime) => {
    if (envelope.correlationId !== runtimeRequestId) return;
    const rows = await runtime.transact((db) =>
      db.execute(sql`select current_user as role, auth.uid() as actor, id from public.spaces`),
    );
    for (const row of rows) {
      runtime.log.info({
        event: "test.visible_space",
        ids: { role: String(row.role), actor: String(row.actor), spaceId: String(row.id) },
      });
    }
  },
});

async function person(label: string): Promise<Person> {
  const user = await mintUser(`${label}-${crypto.randomUUID()}@sumdoor.localhost`);
  const spaceId = await spaceIdOf(database, user.id);
  return {
    user,
    spaceId,
    jwt: await jwks.sign(user.id, "aal2"),
    principal: userPrincipal(user.id, spaceId, "aal2"),
  };
}

beforeAll(async () => {
  jwks = await serveJwks();
  app = createApp({
    database,
    env: { SUPABASE_URL: jwks.supabaseUrl, SUMDOOR_API_URL: "https://api.sumdoor.com" },
    router: appRouter,
  });
  errorLog = spyOn(console, "error").mockImplementation(() => {});
  owner = await person("wiring-owner");
  other = await person("wiring-other");
  admin = userPrincipal(ADMIN_ID, await spaceIdOf(database, ADMIN_ID), "aal2");
  await onboard(owner, "wiring-onboard-owner");
  await onboard(other, "wiring-onboard-other");
});
afterAll(async () => {
  unregisterRuntime();
  errorLog.mockRestore();
  await owner.user.drop();
  await other.user.drop();
  await asServiceRole(
    database,
    sql`delete from private.platform_settings where key like 'wiring.%'`,
  );
  await jwks.stop();
  await database.$client.end();
});

const activitySelect = (where: ReturnType<typeof sql>) => sql`select type, band, priority,
    actor_kind as "actorKind", actor_id as "actorId", door, payload, undo,
    dedup_key as "dedupKey", user_id as "userId"
  from public.activities where ${where} order by type, band`;

async function activitiesOf(spaceId: string, correlationId: string) {
  const rows = await asServiceRole(
    database,
    activitySelect(sql`space_id = ${spaceId} and correlation_id = ${correlationId}`),
  );
  return rows.map((row) => ACTIVITY.parse(row));
}

async function auditCount(requestId: string): Promise<unknown> {
  const [row] = await asServiceRole(
    database,
    sql`select count(*)::int as n from private.platform_audit
      where request_id = ${requestId} and space_id in (${owner.spaceId}, ${other.spaceId})`,
  );
  return row?.n;
}

const loggedEvents = () => errorLog.mock.calls.map(([line]): unknown => JSON.parse(String(line)));

function trpc(bearer: string, procedure: string, input: unknown, requestId: string) {
  return app.request(`/trpc/${procedure}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${bearer}`,
      "content-type": "application/json",
      "x-request-id": requestId,
    },
    body: JSON.stringify({ json: input }),
  });
}

async function onboard(who: Person, requestId: string) {
  const res = await trpc(
    who.jwt,
    "profile.update",
    { homeCountry: "GB", baseCurrency: "GBP" },
    requestId,
  );
  if (res.status !== 200) throw new Error(`onboarding answered ${res.status}`);
}

const moveCountry = (bearer: string, to: string, requestId: string, door?: string) =>
  app.request("/v1/profile", {
    method: "PATCH",
    headers: {
      authorization: `Bearer ${bearer}`,
      "content-type": "application/json",
      "x-request-id": requestId,
      ...(door === undefined ? {} : { "sumdoor-door": door }),
    },
    body: JSON.stringify({ homeCountry: to }),
  });

const countryChanged = (
  who: Person,
  from: string,
  to: string,
  door: string,
  requestId: string,
): z.output<typeof ACTIVITY> => ({
  type: "home_country_changed",
  band: "audit",
  priority: 4,
  actorKind: "user",
  actorId: who.user.id,
  door,
  payload: { from, to },
  undo: null,
  dedupKey: `${who.spaceId}:${to}:${requestId}`,
  userId: null,
});

const profileUpdated = (
  who: Person,
  fields: readonly string[],
  requestId: string,
): z.output<typeof ACTIVITY> => ({
  type: "profile_updated",
  band: "audit",
  priority: 4,
  actorKind: "user",
  actorId: who.user.id,
  door: "trpc",
  payload: { fields },
  undo: null,
  dedupKey: `${who.spaceId}:${requestId}`,
  userId: null,
});

async function mintKey(who: Person, scopes: readonly string[], requestId: string) {
  const res = await trpc(
    who.jwt,
    "developer.apiKeys.create",
    { name: "wiring", scopes },
    requestId,
  );
  return z
    .object({
      result: z.object({
        data: z.object({
          json: z.object({
            secret: z.string(),
            key: z.object({ id: z.guid(), prefix: z.string(), scopes: z.array(z.string()) }),
          }),
        }),
      }),
    })
    .parse(await res.json()).result.data.json;
}

async function revokedKey(): Promise<string> {
  const { key } = await mintKey(owner, ["read"], "wiring-key-revoked");
  await trpc(owner.jwt, "developer.apiKeys.revoke", { id: key.id }, "wiring-key-revoked-first");
  return key.id;
}

const noted = (name: string, payload: DomainEvent["payload"] = {}): DomainEvent => ({
  event: "profile.home_country_changed",
  keyParts: [name],
  payload,
});

const RENAME = z.object({ name: z.string() });
const FACT = z.object({ key: z.string(), spaceIds: z.array(z.string()) });

const rename = (db: Transaction, name: string) =>
  db.execute(sql`update public.users set full_name = ${name} where id = (select auth.uid())`);

const letEarlyWritesLand = (db: Transaction) => db.execute(sql`select pg_sleep(0.1)`);

const setFact = (db: Transaction, key: string) =>
  db.execute(sql`insert into private.platform_settings (key, value) values (${key}, '1'::jsonb)`);

const factEntry = (key: string) => ({
  targetKind: "platform_settings",
  targetId: key,
  spaceId: null,
  before: null,
  after: { value: 1 },
});

const fixture = createCallerFactory(
  router({
    rename: spaceProcedure.input(RENAME).mutation(async ({ ctx, input }) => {
      await rename(ctx.db, input.name);
      afterMutation(ctx, [noted(input.name)]);
      await letEarlyWritesLand(ctx.db);
      const rows = await ctx.db.execute(
        sql`select 1 from public.activities where correlation_id = ${ctx.requestId}`,
      );
      return rows.length;
    }),
    renameThenFail: spaceProcedure.input(RENAME).mutation(async ({ ctx, input }) => {
      await rename(ctx.db, input.name);
      afterMutation(ctx, [noted(input.name)]);
      await letEarlyWritesLand(ctx.db);
      throw new Error("after the event");
    }),
    renameUnregistered: spaceProcedure.input(RENAME).mutation(async ({ ctx, input }) => {
      await rename(ctx.db, input.name);
      afterMutation(ctx, [{ event: "wiring.unknown", keyParts: [input.name], payload: {} }]);
    }),
    renameUnwritable: spaceProcedure.input(RENAME).mutation(async ({ ctx, input }) => {
      await rename(ctx.db, input.name);
      afterMutation(ctx, [noted(input.name, { from: "\u0000" })]);
      return "renamed";
    }),
    privilegedThenFail: privilegedProcedure.input(RENAME).mutation(async ({ ctx, input }) => {
      await rename(ctx.db, input.name);
      await afterPrivilegedMutation(
        ctx,
        { targetKind: "user", targetId: ctx.principal.userId, before: null, after: null },
        [noted(input.name)],
      );
      throw new Error("after the audit row");
    }),
    govern: superAdminProcedure("governance")
      .input(FACT)
      .mutation(({ ctx, input }) =>
        auditedWrite(
          ctx,
          factEntry(input.key),
          (db) => setFact(db, input.key),
          () => input.spaceIds.map((spaceId) => ({ spaceId, events: [noted(input.key)] })),
        ),
      ),
    governThenFail: superAdminProcedure("governance")
      .input(FACT)
      .mutation(async ({ ctx, input }) => {
        await auditedWrite(
          ctx,
          factEntry(input.key),
          (db) => setFact(db, input.key),
          () => input.spaceIds.map((spaceId) => ({ spaceId, events: [noted(input.key)] })),
        );
        await letEarlyWritesLand(ctx.db);
        throw new Error("after the audited write");
      }),
  }),
);

const callAs = (principal: SpacePrincipal, requestId: string) =>
  fixture({ ...contextFor(database, principal), requestId } satisfies Context);

describe("a mutation Door's events reach emit() after commit with the envelope (T27)", () => {
  test("an inline consumer uses the Door's logger, role and Space claims", async () => {
    const info = spyOn(console, "info").mockImplementation(() => {});
    try {
      const response = await trpc(
        owner.jwt,
        "profile.update",
        { fullName: "Logged" },
        runtimeRequestId,
      );
      expect(response.status).toBe(200);
      const lines = info.mock.calls
        .map(([line]) => String(line))
        .filter((line) => line.includes("test.visible_space"));
      expect(lines.map((line): unknown => JSON.parse(line))).toEqual([
        {
          level: "info",
          event: "test.visible_space",
          ids: { role: "authenticated", actor: owner.user.id, spaceId: owner.spaceId },
        },
      ]);
    } finally {
      info.mockRestore();
    }
  });

  test("a failed consumer reaches Sentry with only IDs and the committed Door returns 200", async () => {
    const requestId = crypto.randomUUID();
    const capture = spyOn(Sentry, "captureException").mockImplementation(() => "event-id");
    const unregister = registerActivityConsumer({
      event: "profile.updated",
      id: "test.profile",
      kind: "inline",
      run: async () => {
        throw new Error(
          "Failed query: update transactions set amount_minor = -6382173 for user@example.com",
        );
      },
    });
    try {
      errorLog.mockClear();
      const response = await trpc(other.jwt, "profile.update", { fullName: "Kept" }, requestId);
      expect(response.status).toBe(200);
      expect(await fullNameOf(database, other.user.id)).toBe("Kept");
      expect(await activitiesOf(other.spaceId, requestId)).toEqual([
        profileUpdated(other, ["fullName"], requestId),
      ]);
      expect(loggedEvents()).toMatchObject([
        {
          event: "activity_consumer_failed",
          ids: { consumerId: "test.profile", correlationId: requestId },
        },
      ]);
      expect(capture.mock.calls).toEqual([
        [
          expect.objectContaining({ name: "ActivityConsumerFailureError" }),
          { tags: { requestId } },
        ],
      ]);
      expect(capture.mock.calls[0]?.[0]).not.toHaveProperty("cause");
      expect(Bun.inspect([capture.mock.calls, loggedEvents()])).not.toMatch(
        /6382173|Failed query|update transactions|amount_minor|user@example.com|Kept/i,
      );
    } finally {
      unregister();
      capture.mockRestore();
    }
  });

  test("only a committed Door calls its consumer, with the recorded correlation id", async () => {
    const requestId = crypto.randomUUID();
    const caller = callAs(owner.principal, requestId);
    const observations: unknown[] = [];
    const keys: string[] = [];
    const unregister = registerActivityConsumer({
      event: "profile.home_country_changed",
      id: "test.observer",
      kind: "inline",
      run: async ({ envelope, idempotencyKey }) => {
        keys.push(idempotencyKey);
        observations.push({
          name: await fullNameOf(database, owner.user.id),
          audit: (await activitiesOf(envelope.spaceId, envelope.correlationId)).length,
          correlationId: envelope.correlationId,
        });
        throw new Error("private error");
      },
    });
    try {
      await expect(caller.renameThenFail({ name: "never" })).rejects.toThrow();
      expect(keys).toEqual([]);
      errorLog.mockClear();
      expect(await caller.rename({ name: "after" })).toBe(0);
      expect(observations).toEqual([{ name: "after", audit: 1, correlationId: requestId }]);
      expect(loggedEvents()).toEqual([
        {
          level: "error",
          event: "activity_consumer_failed",
          ids: {
            eventName: "profile.home_country_changed",
            consumerId: "test.observer",
            spaceId: owner.spaceId,
            correlationId: requestId,
            idempotencyKey: keys[0],
          },
        },
      ]);
      await caller.rename({ name: "after" });
      expect(observations[1]).toEqual({
        name: "after",
        audit: 1,
        correlationId: expect.stringMatching(new RegExp(`^${requestId}:`)),
      });
      expect(keys[1]).not.toBe(keys[0]);
    } finally {
      unregister();
    }
  });

  test("onboarding on tRPC writes one space_onboarded row as the User, and a later save writes no second", async () => {
    expect(await activitiesOf(owner.spaceId, "wiring-onboard-owner")).toEqual([
      {
        type: "space_onboarded",
        band: "audit",
        priority: 4,
        actorKind: "user",
        actorId: owner.user.id,
        door: "trpc",
        payload: { homeCountry: "GB", baseCurrency: "GBP" },
        undo: null,
        dedupKey: owner.spaceId,
        userId: null,
      },
    ]);
    await trpc(owner.jwt, "profile.update", { homeCountry: "GB" }, "wiring-same-country");
    expect(await activitiesOf(owner.spaceId, "wiring-same-country")).toEqual([]);
  });

  test("a country set before onboarding writes profile_updated and no home_country_changed row", async () => {
    const fresh = await person("wiring-fresh");
    try {
      await trpc(fresh.jwt, "profile.update", { homeCountry: "DE" }, "wiring-pre-1");
      await trpc(fresh.jwt, "profile.update", { homeCountry: "FR" }, "wiring-pre-2");
      expect([
        await activitiesOf(fresh.spaceId, "wiring-pre-1"),
        await activitiesOf(fresh.spaceId, "wiring-pre-2"),
      ]).toEqual([
        [profileUpdated(fresh, ["homeCountry"], "wiring-pre-1")],
        [profileUpdated(fresh, ["homeCountry"], "wiring-pre-2")],
      ]);
    } finally {
      await fresh.user.drop();
    }
  });

  test("each Door records itself: rest, cli, and mcp with the API key as credentialId", async () => {
    await moveCountry(owner.jwt, "FR", "wiring-rest");
    await moveCountry(owner.jwt, "DE", "wiring-cli", "cli");
    await moveCountry(owner.jwt, "ES", "wiring-forged", "job");
    const { secret, key } = await mintKey(owner, ["profile.read", "profile.write"], "wiring-key");
    const meta = {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientInfo": { name: "wiring", version: "1.0.0" },
      "io.modelcontextprotocol/clientCapabilities": {},
    };
    const called = await app.request("/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${secret}`,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "tools/call",
        "mcp-name": "profile_update",
        "x-request-id": "wiring-mcp",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "profile_update", arguments: { homeCountry: "IT" }, _meta: meta },
      }),
    });
    expect(called.status).toBe(200);
    await called.text();

    expect(await activitiesOf(owner.spaceId, "wiring-rest")).toEqual([
      countryChanged(owner, "GB", "FR", "rest", "wiring-rest"),
    ]);
    expect(await activitiesOf(owner.spaceId, "wiring-cli")).toEqual([
      countryChanged(owner, "FR", "DE", "cli", "wiring-cli"),
    ]);
    expect(await activitiesOf(owner.spaceId, "wiring-forged")).toEqual([
      countryChanged(owner, "DE", "ES", "rest", "wiring-forged"),
    ]);
    expect(await activitiesOf(owner.spaceId, "wiring-mcp")).toEqual([
      {
        ...countryChanged(owner, "ES", "IT", "mcp", "wiring-mcp"),
        actorKind: "agent",
        payload: { from: "ES", to: "IT", credentialId: key.id },
      },
    ]);
  });

  test("[control:T27-DOOR-COMMIT] the row is written only after the Door's own transaction commits", async () => {
    expect(await callAs(owner.principal, "wiring-commit").rename({ name: "committed" })).toBe(0);
    expect(await activitiesOf(owner.spaceId, "wiring-commit")).toHaveLength(1);
    expect(await fullNameOf(database, owner.user.id)).toBe("committed");
  });

  test.each([
    ["throws after it hands over its events", "renameThenFail"],
    ["hands over an event no context registered", "renameUnregistered"],
  ] as const)("a Door that %s rolls back and writes no row", async (_case, door) => {
    const before = await fullNameOf(database, owner.user.id);
    const requestId = `wiring-${door}`;
    await expect(callAs(owner.principal, requestId)[door]({ name: "never" })).rejects.toThrow(
      "Internal error",
    );
    expect(await activitiesOf(owner.spaceId, requestId)).toEqual([]);
    expect(await fullNameOf(database, owner.user.id)).toBe(before);
  });

  test("a row Postgres refuses leaves the committed change and its answer, and is reported with ids only", async () => {
    errorLog.mockClear();
    const caller = callAs(owner.principal, "wiring-refused");
    const consumed: string[] = [];
    const unregister = registerActivityConsumer({
      event: "profile.home_country_changed",
      id: "test.observer",
      kind: "inline",
      run: async ({ envelope }) => {
        consumed.push(envelope.correlationId);
      },
    });
    try {
      expect(await caller.renameUnwritable({ name: "kept" })).toBe("renamed");
      expect(consumed).toEqual(["wiring-refused"]);
    } finally {
      unregister();
    }
    expect(await fullNameOf(database, owner.user.id)).toBe("kept");
    expect(await activitiesOf(owner.spaceId, "wiring-refused")).toEqual([]);
    expect(loggedEvents()).toEqual([
      {
        level: "error",
        event: "activity_emit_failed",
        requestId: "wiring-refused",
        spaceId: owner.spaceId,
        events: ["profile.home_country_changed"],
        sqlstate: "22P05",
      },
    ]);
  });

  test("a caller that reuses its request id cannot keep a second change off the audit band", async () => {
    errorLog.mockClear();
    const caller = callAs(owner.principal, "wiring-reused");
    await caller.rename({ name: "twice" });
    await caller.rename({ name: "twice" });
    const rows = await asServiceRole(
      database,
      sql`select correlation_id from public.activities
        where space_id = ${owner.spaceId} and correlation_id like 'wiring-reused%'
        order by length(correlation_id)`,
    );
    expect([...rows]).toEqual([
      { correlation_id: "wiring-reused" },
      { correlation_id: expect.stringMatching(/^wiring-reused:[0-9a-f-]{36}$/) },
    ]);
    expect(loggedEvents()).toEqual([]);
  });

  test("the owner reads their rows and another User reads none of them", async () => {
    const readAs = (principal: SpacePrincipal) =>
      database.transaction(async (db) => {
        await db.execute(rlsContextStatement(principal));
        return db.execute(activitySelect(sql`space_id = ${owner.spaceId}`));
      });
    expect((await readAs(owner.principal)).length).toBeGreaterThan(0);
    expect(await readAs(other.principal)).toHaveLength(0);
  });
});

describe("profile.update leaves an audit row for each committed change (I13)", () => {
  let who: Person;

  beforeAll(async () => {
    who = await person("wiring-profile");
    await onboard(who, "wiring-profile-onboard");
  });
  afterAll(() => who.user.drop());

  const lastWrites = async () => {
    const [row] = await asServiceRole(
      database,
      sql`select u.updated_at::text as "user", s.updated_at::text as "space"
        from public.users u join public.spaces s on s.owner_id = u.id where u.id = ${who.user.id}`,
    );
    return row;
  };

  test.each([
    ["fullName", "Ada Lovelace"],
    ["locale", "fr-FR"],
    ["timezone", "Europe/Paris"],
    ["dateFormat", "dd/MM/yyyy"],
    ["numberFormat", "1 234,5"],
    ["baseCurrency", "EUR"],
  ])(
    "a new %s writes one row with its name only, and a repeat writes nothing",
    async (field, value) => {
      const changed = `wiring-field-${field}`;
      await trpc(who.jwt, "profile.update", { [field]: value }, changed);
      expect(await activitiesOf(who.spaceId, changed)).toEqual([
        profileUpdated(who, [field], changed),
      ]);

      const before = await lastWrites();
      const repeat = await trpc(who.jwt, "profile.update", { [field]: value }, `${changed}-repeat`);
      expect(repeat.status).toBe(200);
      expect(await activitiesOf(who.spaceId, `${changed}-repeat`)).toEqual([]);
      expect(await lastWrites()).toEqual(before);
    },
  );

  test("a write that also moves the home country names only the fields that home_country_changed leaves out", async () => {
    const input = { homeCountry: "FR", fullName: "Grace Hopper", locale: "fr-FR" };
    await trpc(who.jwt, "profile.update", input, "wiring-mixed");
    expect(await activitiesOf(who.spaceId, "wiring-mixed")).toEqual([
      countryChanged(who, "GB", "FR", "trpc", "wiring-mixed"),
      profileUpdated(who, ["fullName"], "wiring-mixed"),
    ]);
  });

  test("the write that completes onboarding names only the fields that space_onboarded leaves out", async () => {
    const fresh = await person("wiring-onboard-named");
    try {
      const input = { fullName: "Ada", homeCountry: "GB", baseCurrency: "GBP" };
      await trpc(fresh.jwt, "profile.update", input, "wiring-onboard-named");
      const rows = await activitiesOf(fresh.spaceId, "wiring-onboard-named");
      expect(rows.map(({ type, payload }) => [type, payload])).toEqual([
        ["profile_updated", { fields: ["fullName"] }],
        ["space_onboarded", { homeCountry: "GB", baseCurrency: "GBP" }],
      ]);
    } finally {
      await fresh.user.drop();
    }
  });

  test("a save that waits for another writer compares with the value that writer committed", async () => {
    await trpc(who.jwt, "profile.update", { fullName: "first" }, "wiring-race-first");
    const maintenance = openDatabase(loginAs("postgres", "postgres"));
    const waiters = async () => {
      const [row] = await maintenance.execute(sql`select count(*)::int as n from pg_stat_activity
        where wait_event_type = 'Lock' and usename = 'sumdoor_api'`);
      return row?.n;
    };
    try {
      let saving: Promise<unknown> = Promise.resolve();
      await maintenance.transaction(async (db) => {
        await db.execute(
          sql`update public.users set full_name = 'second' where id = ${who.user.id}`,
        );
        saving = Promise.resolve(
          trpc(who.jwt, "profile.update", { fullName: "first" }, "wiring-race"),
        );
        for (let tries = 0; (await waiters()) === 0 && tries < 100; tries += 1) {
          await Bun.sleep(20);
        }
        expect(await waiters()).toBe(1);
      });
      await saving;
      expect(await fullNameOf(database, who.user.id)).toBe("first");
      expect(await activitiesOf(who.spaceId, "wiring-race")).toEqual([
        profileUpdated(who, ["fullName"], "wiring-race"),
      ]);
    } finally {
      await maintenance.$client.end();
    }
  });
});

describe("the events of a privileged Door (T27)", () => {
  test("creating and revoking an API key writes its rows beside platform_audit, without the secret", async () => {
    const { secret, key } = await mintKey(owner, ["read"], "wiring-key-create");
    const actor = { actorKind: "user", actorId: owner.user.id, door: "trpc", undo: null };
    const payload = {
      keyId: key.id,
      prefix: "sumdoor_pat_",
      scopes: key.scopes,
      disabledTools: [],
    };
    const created = await activitiesOf(owner.spaceId, "wiring-key-create");
    const createdRow = { type: "api_key_created", ...actor, payload };
    const createdKey = `${key.id}:api_key.created`;
    expect(created).toEqual([
      { ...createdRow, band: "audit", priority: 4, userId: null, dedupKey: createdKey },
      { ...createdRow, band: "notify", priority: 2, userId: owner.user.id, dedupKey: createdKey },
    ]);
    const [storedKey] = await asServiceRole(
      database,
      sql`select hash from private.api_keys where id = ${key.id}::uuid`,
    );
    const storedHash = z.object({ hash: z.string().min(1) }).parse(storedKey).hash;
    expect(JSON.stringify(created)).not.toContain(secret);
    expect(JSON.stringify(created)).not.toContain(storedHash);
    expect(await auditCount("wiring-key-create")).toBe(1);

    await trpc(owner.jwt, "developer.apiKeys.revoke", { id: key.id }, "wiring-key-revoke");
    expect(await activitiesOf(owner.spaceId, "wiring-key-revoke")).toEqual([
      {
        type: "api_key_revoked",
        ...actor,
        payload,
        band: "audit",
        priority: 4,
        userId: null,
        dedupKey: `${key.id}:api_key.revoked`,
      },
    ]);
    expect(await auditCount("wiring-key-revoke")).toBe(1);
  });

  test("a revoked key leaves the cache before its row is written, so a slow write never keeps it alive", async () => {
    const { key } = await mintKey(owner, ["read"], "wiring-key-evict");
    const maintenance = openDatabase(loginAs("postgres", "postgres"));
    const evicted: string[] = [];
    const caller = createCallerFactory(appRouter)({
      ...contextFor(database, owner.principal, undefined, (hash) => evicted.push(hash)),
      requestId: "wiring-evict",
    });
    try {
      let revoking: Promise<unknown> = Promise.resolve();
      await maintenance.transaction(async (db) => {
        await db.execute(sql`lock table public.activities in exclusive mode`);
        revoking = caller.developer.apiKeys.revoke({ id: key.id });
        for (let tries = 0; evicted.length === 0 && tries < 100; tries += 1) await Bun.sleep(20);
        expect(evicted).toHaveLength(1);
      });
      await revoking;
      expect(await activitiesOf(owner.spaceId, "wiring-evict")).toHaveLength(1);
    } finally {
      await maintenance.$client.end();
    }
  });

  test("revoking a foreign key and a missing key answer the same bytes and write no row", async () => {
    const { key } = await mintKey(owner, ["read"], "wiring-key-foreign");
    const answer = async (id: string) => {
      const res = await trpc(other.jwt, "developer.apiKeys.revoke", { id }, "wiring-denied");
      return [res.status, await res.text()];
    };
    const foreign = await answer(key.id);
    expect(foreign[0]).toBe(403);
    expect(await answer(crypto.randomUUID())).toEqual(foreign);
    expect([
      await activitiesOf(owner.spaceId, "wiring-denied"),
      await activitiesOf(other.spaceId, "wiring-denied"),
      await auditCount("wiring-denied"),
    ]).toEqual([[], [], 0]);
  });

  test.each([
    ["developer.apiKeys.revoke", async () => ({ id: await revokedKey() })],
    ["developer.oauthClients.revoke", () => Promise.resolve({ clientId: "wiring-no-grant" })],
  ])(
    "%s that finds nothing to revoke reports a mutation with no event and writes no row",
    async (door, inputOf) => {
      const input = await inputOf();
      const requestId = `wiring-noop-${crypto.randomUUID()}`;
      const infoLog = spyOn(console, "info").mockImplementation(() => {});
      try {
        expect((await trpc(owner.jwt, door, input, requestId)).status).toBe(200);
        const lines = infoLog.mock.calls.map(([line]): unknown => JSON.parse(String(line)));
        expect(lines.filter((line) => MUTATION_LINE.safeParse(line).success)).toEqual([
          {
            level: "info",
            event: "API Mutation",
            door,
            activityEvents: [],
            authKind: "user",
            requestId,
          },
        ]);
      } finally {
        infoLog.mockRestore();
      }
      expect(await activitiesOf(owner.spaceId, requestId)).toEqual([]);
      expect(await auditCount(requestId)).toBe(0);
    },
  );

  test("a privileged Door that throws after its audit row leaves neither trail", async () => {
    const caller = callAs(owner.principal, "wiring-privileged-failed");
    await expect(caller.privilegedThenFail({ name: "never" })).rejects.toThrow("Internal error");
    expect(await activitiesOf(owner.spaceId, "wiring-privileged-failed")).toEqual([]);
    expect(await auditCount("wiring-privileged-failed")).toBe(0);
  });
});

describe("the OAuth grant's events (T27)", () => {
  const clientId = `sumdoor_client_wiring_${crypto.randomUUID().slice(0, 8)}`;

  const addClient = (id: string, scopes: readonly string[]) =>
    asServiceRole(
      database,
      sql`insert into private.oauth_clients (client_id, name, redirect_uris, scopes, registration_kind)
        values (${id}, 'Wiring Client', array[${REDIRECT_URI}]::text[],
          string_to_array(${scopes.join(" ")}, ' '), 'dcr')`,
    );
  const dropClient = (id: string) =>
    asServiceRole(database, sql`delete from private.oauth_clients where client_id = ${id}`);

  beforeAll(() => addClient(clientId, ["profile.read"]));
  afterAll(() => dropClient(clientId));

  type Grant = { readonly scopes: readonly string[]; readonly resource?: string };
  const READ_PROFILE: Grant = { scopes: ["profile.read"] };

  async function allow(requestId: string, client = clientId, asked = READ_PROFILE) {
    const res = await app.request("/oauth/authorize", {
      method: "POST",
      headers: {
        authorization: `Bearer ${owner.jwt}`,
        "content-type": "application/json",
        "x-request-id": requestId,
      },
      body: JSON.stringify({
        client_id: client,
        redirect_uri: REDIRECT_URI,
        state: "wiring",
        code_challenge: computeS256Challenge(VERIFIER),
        code_challenge_method: "S256",
        scope: asked.scopes.join(" "),
        resource: asked.resource,
        decision: "allow",
        granted_scopes: asked.scopes,
      }),
    });
    const { redirectUrl } = z.object({ redirectUrl: z.string() }).parse(await res.json());
    return new URL(redirectUrl).searchParams.get("code") ?? "";
  }

  async function exchange(code: string, client = clientId): Promise<string> {
    const res = await app.request("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        code,
        redirect_uri: REDIRECT_URI,
        client_id: client,
        code_verifier: VERIFIER,
      }),
    });
    return z.object({ access_token: z.string() }).parse(await res.json()).access_token;
  }

  const grant = {
    clientId,
    clientName: "Wiring Client",
    scopes: ["profile.read"],
    resource: null,
  };

  test("the first Allow writes the notice and its audit row, a repeat writes neither, and each revoke writes one row", async () => {
    const token = await exchange(await allow("wiring-allow-1"));
    const byUser = { actorKind: "user", actorId: owner.user.id, undo: null };
    const authorised = {
      type: "oauth_client_authorised",
      ...byUser,
      door: null,
      payload: grant,
      dedupKey: `${clientId}:oauth.client_authorised`,
    };
    expect(await activitiesOf(owner.spaceId, "wiring-allow-1")).toEqual([
      { ...authorised, band: "audit", priority: 4, userId: null },
      { ...authorised, band: "notify", priority: 2, userId: owner.user.id },
    ]);

    const revoke = (requestId: string) =>
      app.request("/oauth/revoke", {
        method: "POST",
        headers: { "content-type": "application/json", "x-request-id": requestId },
        body: JSON.stringify({ token, client_id: clientId }),
      });
    const revoked = {
      type: "oauth_token_revoked",
      band: "audit",
      priority: 4,
      userId: null,
      dedupKey: `${clientId}:oauth.token_revoked`,
    };
    expect((await revoke("wiring-revoke-1")).status).toBe(200);
    expect((await revoke("wiring-revoke-2")).status).toBe(200);
    expect(await activitiesOf(owner.spaceId, "wiring-revoke-1")).toEqual([
      {
        ...revoked,
        ...byUser,
        actorKind: "agent",
        door: null,
        payload: { ...grant, credentialId: clientId },
      },
    ]);
    expect(await activitiesOf(owner.spaceId, "wiring-revoke-2")).toEqual([]);

    await exchange(await allow("wiring-allow-2"));
    expect(await activitiesOf(owner.spaceId, "wiring-allow-2")).toEqual([]);
    await trpc(owner.jwt, "developer.oauthClients.revoke", { clientId }, "wiring-revoke-3");
    expect(await activitiesOf(owner.spaceId, "wiring-revoke-3")).toEqual([
      { ...revoked, ...byUser, door: "trpc", payload: grant },
    ]);
  });

  test("a Door that an OAuth token calls writes its row as an agent with the client id as credentialId", async () => {
    const client = `sumdoor_client_agent_${crypto.randomUUID().slice(0, 8)}`;
    const requestId = `wiring-oauth-door-${crypto.randomUUID()}`;
    const scopes = ["profile.read", "profile.write"];
    await addClient(client, scopes);
    try {
      const code = await allow(`${requestId}-allow`, client, { scopes });
      const token = await exchange(code, client);
      expect((await moveCountry(token, "NL", requestId)).status).toBe(200);
      expect(await activitiesOf(owner.spaceId, requestId)).toMatchObject([
        {
          type: "home_country_changed",
          actorKind: "agent",
          actorId: owner.user.id,
          door: "rest",
          payload: { to: "NL", credentialId: client },
        },
      ]);
    } finally {
      await dropClient(client);
    }
  });

  const MCP_RESOURCE = "https://api.sumdoor.com/mcp";
  test.each([
    ["one resource keeps it", MCP_RESOURCE, MCP_RESOURCE],
    ["two resources names neither", "https://api.sumdoor.com/v1", null],
  ])(
    "revoking a client with two tokens joins their scopes, and %s",
    async (_case, second, resource) => {
      const client = `sumdoor_client_joined_${crypto.randomUUID().slice(0, 8)}`;
      const requestId = `wiring-joined-${crypto.randomUUID()}`;
      await addClient(client, ["profile.read", "profile.write", "accounts.read"]);
      try {
        const grants: readonly Grant[] = [
          { scopes: ["profile.write", "profile.read"], resource: MCP_RESOURCE },
          { scopes: ["profile.read", "accounts.read"], resource: second },
        ];
        for (const asked of grants) {
          await exchange(await allow(`${requestId}-allow`, client, asked), client);
        }
        await trpc(owner.jwt, "developer.oauthClients.revoke", { clientId: client }, requestId);
        const rows = await activitiesOf(owner.spaceId, requestId);
        expect(rows.map(({ type, payload }) => [type, payload])).toEqual([
          [
            "oauth_token_revoked",
            {
              clientId: client,
              clientName: "Wiring Client",
              scopes: ["accounts.read", "profile.read", "profile.write"],
              resource,
            },
          ],
        ]);
      } finally {
        await dropClient(client);
      }
    },
  );

  async function allowWhileRefusing(table: "activities" | "platform_audit") {
    const client = `sumdoor_client_refused_${crypto.randomUUID().slice(0, 8)}`;
    const requestId = `wiring-refused-${table}-${crypto.randomUUID()}`;
    const [target, column] =
      table === "activities"
        ? [sql`public.activities`, sql`correlation_id`]
        : [sql`private.platform_audit`, sql`request_id`];
    const maintenance = openDatabase(loginAs("postgres", "postgres"));
    const capture = spyOn(Sentry, "captureException").mockImplementation(() => "event-id");
    await addClient(client, ["profile.read"]);
    try {
      await maintenance.execute(sql`alter table ${target} add constraint wiring_refuses_one_request
        check (${column} <> ${sql.raw(`'${requestId}'`)}) not valid`);
      errorLog.mockClear();
      const code = await allow(requestId, client);
      return { client, requestId, code, logged: loggedEvents(), captured: [...capture.mock.calls] };
    } finally {
      await maintenance.execute(
        sql`alter table ${target} drop constraint if exists wiring_refuses_one_request`,
      );
      await maintenance.$client.end();
      capture.mockRestore();
      await dropClient(client);
    }
  }

  test("an Allow whose Activity Postgres refuses keeps its platform_audit row and reports the failure", async () => {
    const { client, requestId, code, logged, captured } = await allowWhileRefusing("activities");
    expect(code).toStartWith("sumdoor_code_");
    expect(await auditCount(requestId)).toBe(1);
    expect(await activitiesOf(owner.spaceId, requestId)).toEqual([]);
    expect(logged).toEqual([
      {
        level: "error",
        event: "activity_emit_failed",
        requestId,
        spaceId: owner.spaceId,
        events: ["oauth.client_authorised"],
        sqlstate: "23514",
      },
    ]);
    expect(captured).toEqual([[expect.any(Error), { tags: { requestId, sqlstate: "23514" } }]]);
    expect(Bun.inspect(captured)).not.toContain(client);
  });

  test("an Allow whose platform_audit row Postgres refuses writes no Activity and reports the failure", async () => {
    const { client, requestId, code, logged, captured } =
      await allowWhileRefusing("platform_audit");
    expect(code).toStartWith("sumdoor_code_");
    expect(await auditCount(requestId)).toBe(0);
    expect(await activitiesOf(owner.spaceId, requestId)).toEqual([]);
    expect(logged).toEqual([
      {
        level: "error",
        event: "oauth_audit_emit_failed",
        requestId,
        clientId: client,
        sqlstate: "23514",
      },
    ]);
    expect(captured).toEqual([[expect.any(Error), { tags: { requestId, sqlstate: "23514" } }]]);
    expect(Bun.inspect(captured)).not.toContain(client);
  });
});

describe("the superadmin tee (T27)", () => {
  const adminIdIn = (requestId: string) =>
    asServiceRole(
      database,
      sql`select admin_id, capability, target_id, space_id from private.platform_audit
        where request_id = ${requestId}`,
    );

  test("records platform_audit with the admin and one row per affected Space that names no admin", async () => {
    const key = `wiring.tee_${Date.now()}`;
    const requestId = crypto.randomUUID();
    await callAs(admin, requestId).govern({ key, spaceIds: [owner.spaceId, other.spaceId] });

    expect([...(await adminIdIn(requestId))]).toEqual([
      { admin_id: ADMIN_ID, capability: "governance", target_id: key, space_id: null },
    ]);
    for (const { spaceId } of [owner, other]) {
      const rows = await activitiesOf(spaceId, requestId);
      expect(rows).toEqual([
        {
          type: "home_country_changed",
          band: "audit",
          priority: 4,
          actorKind: "platform",
          actorId: null,
          door: "trpc",
          payload: {},
          undo: null,
          dedupKey: `${key}:${requestId}`,
          userId: null,
        },
      ]);
      expect(JSON.stringify(rows)).not.toContain(ADMIN_ID);
    }
  });

  test("a superadmin Door that throws after its audited write leaves neither trail", async () => {
    const requestId = crypto.randomUUID();
    const call = callAs(admin, requestId).governThenFail({
      key: `wiring.failed_${Date.now()}`,
      spaceIds: [owner.spaceId],
    });
    await expect(call).rejects.toThrow("Internal error");
    expect([...(await adminIdIn(requestId))]).toEqual([]);
    expect(await activitiesOf(owner.spaceId, requestId)).toEqual([]);
  });

  test("a row Postgres refuses after commit keeps the platform_audit row", async () => {
    const requestId = crypto.randomUUID();
    const missing = crypto.randomUUID();
    errorLog.mockClear();
    await callAs(admin, requestId).govern({
      key: `wiring.kept_${Date.now()}`,
      spaceIds: [missing, owner.spaceId],
    });
    expect([...(await adminIdIn(requestId))]).toHaveLength(1);
    expect(await activitiesOf(owner.spaceId, requestId)).toHaveLength(1);
    expect(loggedEvents()).toMatchObject([
      { event: "activity_emit_failed", spaceId: missing, sqlstate: "23503" },
    ]);
  });
});
