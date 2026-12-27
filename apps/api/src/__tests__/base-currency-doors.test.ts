import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  type Mock,
  spyOn,
  test,
} from "bun:test";

import { sql } from "drizzle-orm";
import { z } from "zod";

import { createJobDispatcher } from "../services/jobs/dispatch";
import { jobDispatcherOf } from "../services/jobs/dispatcher-of";
import {
  dataOf,
  type DoorName,
  DOORS,
  type FourDoors,
  openFourDoors,
  type Person,
  refusalOf,
} from "./four-doors";
import { asServiceRole, fullNameOf, openDatabase } from "./harness";

const database = openDatabase();
const procedure = "profile.update";
const requestId = "profile-switch";
const input = { baseCurrency: "USD", fullName: "Ada", homeCountry: "DE" };
const runAnswer = z.object({ baseCurrencyRunId: z.uuid() });
const mutation = z.object({ event: z.literal("API Mutation"), door: z.literal(procedure) });
const profileEvents = ["profile.home_country_changed", "profile.updated"];
let doors: FourDoors;
let person: Person;
let bearer: string;
let infoLog: Mock<typeof console.info>;

beforeAll(async () => {
  doors = await openFourDoors(database);
});
afterAll(async () => {
  await doors.close();
  await database.$client.end();
});
beforeEach(async () => {
  person = await doors.mintPerson("switch", { homeCountry: "FR", baseCurrency: "EUR" });
  bearer = await doors.mintKey(person, ["profile.read", "profile.write"]);
  infoLog = spyOn(console, "info").mockImplementation(() => {});
});
afterEach(async () => {
  infoLog.mockRestore();
  await person.user.drop();
});

const profileMutations = () =>
  infoLog.mock.calls
    .map(([line]): unknown => JSON.parse(String(line)))
    .filter((line) => mutation.safeParse(line).success);

async function account(currency = "USD") {
  const result = await doors.call("trpc", {
    bearer: person.jwt,
    procedure: "accounts.createManual",
    input: { name: "Checking", kind: "checking", currency },
  });
  return z.object({ id: z.guid() }).parse(dataOf(result)).id;
}

const read = async (door: DoorName) =>
  dataOf(await doors.call(door, { bearer, procedure: "profile.get" }));

const runs = async () => [
  ...(await asServiceRole(
    database,
    sql`select id, from_currency, to_currency, status
        from public.base_currency_runs where space_id = ${person.spaceId} order by started_at`,
  )),
];

const activities = async () => [
  ...(await asServiceRole(
    database,
    sql`select type, band, priority, undo, payload, door, user_id, actor_kind, correlation_id
        from public.activities where space_id = ${person.spaceId}
          and (correlation_id = ${requestId} or type in ('profile_updated', 'home_country_changed', 'base_currency_changed'))
        order by type, band`,
  )),
];

const dryRun = () =>
  doors.cli(bearer, [
    "--json",
    "--dry-run",
    "--yes",
    "profile",
    "update",
    "--base-currency",
    "USD",
    "--full-name",
    "Ada",
    "--home-country",
    "DE",
  ]);

test.each(DOORS)(
  "%s asks before saving any field, then switches once and reads back the result",
  async (door) => {
    const id = await account();
    await asServiceRole(
      database,
      sql`insert into public.transactions
        (space_id, account_id, booked_date, amount_minor, currency, status, locked_fields) values
        (${person.spaceId}, ${id}, '2026-05-01', -100, 'USD', 'posted', '{}'),
        (${person.spaceId}, ${id}, '2026-05-02', -200, 'USD', 'posted', '{fx_rate}')`,
    );
    const before = await read(door);
    const call = { bearer, procedure, input };
    let token: string | undefined;
    let effect: string;
    if (door === "cli") {
      const preview = await dryRun();
      expect(preview.exitCode).toBe(0);
      effect = z.object({ effect: z.string() }).parse(JSON.parse(preview.stdout)).effect;
      expect(preview.stdout).not.toContain("sumdoor_cfm_");
      const declined = await doors.cli(bearer, [
        "--agent",
        "profile",
        "update",
        "--base-currency",
        "USD",
      ]);
      expect(declined.exitCode).toBe(4);
      expect(declined.stderr).toContain(effect);
    } else {
      const first = await doors.call(door, call);
      if (first.ok) throw new Error("Expected confirmation");
      expect(first.refusal.code).toBe("CONFIRM_REQUIRED");
      expect(first.confirmToken).toStartWith("sumdoor_cfm_");
      if (door === "trpc") {
        expect(JSON.parse(first.text)).toMatchObject({
          error: {
            json: {
              data: {
                code: "CONFIRM_REQUIRED",
                reason: first.refusal.reason,
                confirmToken: first.confirmToken,
                expiresAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.+Z$/),
              },
            },
          },
        });
      }
      if (door === "mcp") {
        expect(JSON.parse(first.text)).toMatchObject({ confirmationRequired: true });
      } else {
        expect(first.status).toBe(412);
      }
      token = first.confirmToken;
      effect = z.string().parse(first.refusal.reason);
      const changed = await doors.call(door, {
        ...call,
        input: { ...input, fullName: "Another" },
        confirmToken: token,
      });
      expect(refusalOf(changed).code).toBe("CONFIRM_REQUIRED");
    }
    expect(effect).toContain("Euro");
    expect(effect).toContain("US Dollar");
    expect(effect).toContain("1 Transaction");
    expect(effect).toContain("1 locked Transaction");
    expect(effect).toContain("Updating…");
    expect(await read(door)).toEqual(before);
    expect(await runs()).toEqual([]);
    expect(await activities()).toEqual([]);

    const result = dataOf(
      door === "cli"
        ? await doors.confirmed(door, call)
        : await doors.call(door, { ...call, confirmToken: token }),
    );
    const { baseCurrencyRunId } = runAnswer.parse(result);
    expect(profileMutations()).toMatchObject([
      { activityEvents: [...profileEvents, "profile.base_currency_changed"] },
    ]);
    expect(result).toMatchObject({
      fullName: "Ada",
      space: { homeCountry: "DE", baseCurrency: "EUR", baseCurrencyRun: null },
    });
    expect(await runs()).toEqual([
      { id: baseCurrencyRunId, from_currency: "EUR", to_currency: "USD", status: "completed" },
    ]);
    expect(await read(door)).toMatchObject({
      fullName: "Ada",
      space: { homeCountry: "DE", baseCurrency: "USD", baseCurrencyRun: null },
    });
    const event = {
      type: "base_currency_changed",
      door,
      undo: null,
      payload: { from: "EUR", to: "USD" },
    };
    expect(await activities()).toMatchObject([
      { ...event, band: "audit", priority: 4, user_id: null },
      { ...event, band: "notify", priority: 2, user_id: person.user.id },
      { type: "home_country_changed", payload: { from: "FR", to: "DE" } },
      { type: "profile_updated", payload: { fields: ["fullName"] } },
    ]);
  },
);

async function putRun(status: "running" | "failed", id: string = crypto.randomUUID()) {
  await asServiceRole(
    database,
    sql`insert into public.base_currency_runs
      (id, space_id, from_currency, to_currency, status, finished_at)
      values (${id}, ${person.spaceId}, 'EUR', 'USD', ${status}, ${status === "failed" ? sql`now()` : null})`,
  );
  return id;
}

test("a routed switch returns the id before Ledger starts and leaves the Base currency to Ledger", async () => {
  await account();
  const sent: unknown[] = [];
  const dispatcher = createJobDispatcher({
    database,
    env: { NODE_ENV: "production", TRIGGER_SECRET_KEY: "test" },
    triggerSender: async (taskId, payload, options) => {
      sent.push({ taskId, payload, options });
      return { mode: "trigger", taskId, runId: "trigger-receipt" };
    },
  });
  const trigger = spyOn(jobDispatcherOf(database), "triggerAfterCommit").mockImplementation(
    dispatcher.triggerAfterCommit,
  );
  try {
    const answer = dataOf(
      await doors.confirmed("rest", { bearer, procedure, input: { baseCurrency: "USD" } }),
    );
    const { baseCurrencyRunId: runId } = runAnswer.parse(answer);
    expect(profileMutations()).toMatchObject([
      { activityEvents: ["profile.base_currency_changed"] },
    ]);
    expect(sent).toEqual([
      {
        taskId: "ledger.recompute_base",
        payload: { runId, spaceId: person.spaceId, from: "EUR", to: "USD" },
        options: { idempotencyKey: `ledger.recompute_base:${runId}:USD` },
      },
    ]);
    expect(await runs()).toEqual([]);
    expect(await read("rest")).toMatchObject({
      space: { baseCurrency: "EUR", baseCurrencyRun: null },
    });
    expect(await activities()).toMatchObject([
      { type: "base_currency_changed", band: "audit" },
      { type: "base_currency_changed", band: "notify" },
    ]);
    await putRun("running", runId);
    expect(await read("rest")).toMatchObject({
      space: { baseCurrency: "EUR", baseCurrencyRun: { id: runId, status: "running", to: "USD" } },
    });
  } finally {
    trigger.mockRestore();
  }
});

test("every Door reports the open run and refuses a switch before it asks for a token", async () => {
  await account();
  const id = await putRun("running");
  for (const door of DOORS) {
    expect(await read(door)).toMatchObject({
      space: {
        baseCurrency: "EUR",
        baseCurrencyRun: { id, to: "USD", status: "running", startedAt: expect.any(String) },
      },
    });
    const answer = await doors.call(door, { bearer, procedure, input });
    expect(refusalOf(answer)).toEqual({ code: "CONFLICT", reason: "recompute_open" });
    if (door === "rest") expect(answer).toMatchObject({ status: 409 });
  }
  for (const [baseCurrency, status, reason] of [
    ["EUR", 409, "recompute_open"],
    ["ZZZ", 400, "baseCurrency: unknown currency"],
  ] as const) {
    expect(await doors.call("rest", { bearer, procedure, input: { baseCurrency } })).toMatchObject({
      status,
      refusal: { reason },
      confirmToken: undefined,
    });
  }
  expect(await activities()).toEqual([]);
  expect(await fullNameOf(database, person.user.id)).toBeNull();
  expect(await runs()).toHaveLength(1);
  expect(
    dataOf(await doors.call("rest", { bearer, procedure, input: { fullName: "Other" } })),
  ).toMatchObject({ fullName: "Other", baseCurrencyRunId: null });
});

test.each(["EUR", "USD", "CAD"])(
  "a failed switch needs a new confirmation to recompute in %s",
  async (baseCurrency) => {
    await account();
    const id = await putRun("failed");
    const call = { bearer, procedure, input: { baseCurrency } };
    expect(await read("rest")).toMatchObject({
      space: { baseCurrencyRun: { id, to: "USD", status: "failed" } },
    });
    const first = await doors.call("rest", call);
    if (first.ok) throw new Error("Expected confirmation");
    expect(first.status).toBe(412);
    if (baseCurrency === "EUR") {
      expect(first.refusal.reason).toContain("Euro");
      expect(first.refusal.reason).not.toContain("US Dollar");
      expect(first.refusal.reason).toContain("0 Transactions");
    }
    const { baseCurrencyRunId } = runAnswer.parse(
      dataOf(await doors.call("rest", { ...call, confirmToken: first.confirmToken })),
    );
    expect(baseCurrencyRunId).not.toBe(id);
    expect(await runs()).toMatchObject([
      { id, status: "failed" },
      { id: baseCurrencyRunId, to_currency: baseCurrency, status: "completed" },
    ]);
    expect(await read("rest")).toMatchObject({ space: { baseCurrency, baseCurrencyRun: null } });
  },
);

test("CLI dry-run cannot save a direct switch or an unchanged Base currency", async () => {
  const before = await read("rest");
  expect((await dryRun()).exitCode).toBe(0);
  expect(await read("rest")).toEqual(before);
  expect(
    dataOf(await doors.call("rest", { bearer, procedure, input: { baseCurrency: "USD" } })),
  ).toMatchObject({ baseCurrencyRunId: null, space: { baseCurrency: "USD" } });
  await account();
  const current = await read("rest");
  expect((await dryRun()).exitCode).toBe(0);
  expect(await read("rest")).toEqual(current);
  expect(await runs()).toEqual([]);
});

const jobsUnavailable = {
  ok: false,
  status: 503,
  refusal: { code: "SERVICE_UNAVAILABLE", reason: "jobs_unavailable" },
};

async function expectCommittedProfile() {
  expect(await fullNameOf(database, person.user.id)).toBe("Ada");
  expect(await read("rest")).toMatchObject({ space: { homeCountry: "DE", baseCurrency: "EUR" } });
  const audit = { band: "audit", actor_kind: "agent", door: "rest", correlation_id: requestId };
  expect(await activities()).toMatchObject([
    { ...audit, type: "home_country_changed", payload: { from: "FR", to: "DE" } },
    { ...audit, type: "profile_updated", payload: { fields: ["fullName"] } },
  ]);
  expect(profileMutations()).toEqual([
    {
      level: "info",
      event: "API Mutation",
      door: procedure,
      activityEvents: profileEvents,
      authKind: "api_key",
      requestId,
    },
  ]);
}

test.each(["unavailable", "pure", "mixed"] as const)(
  "routed dispatch failure (%s) returns 503 and audits only committed profile fields",
  async (mode) => {
    await account();
    const attempts: unknown[] = [];
    const dispatcher = createJobDispatcher({
      database,
      env: {
        NODE_ENV: "production",
        TRIGGER_SECRET_KEY: mode === "unavailable" ? undefined : "test",
      },
      triggerSender: async () => {
        attempts.push({
          name: await fullNameOf(database, person.user.id),
          activities: (await activities()).map(({ type }) => type),
        });
        throw new Error("dispatch failed");
      },
    });
    const trigger = spyOn(jobDispatcherOf(database), "triggerAfterCommit").mockImplementation(
      dispatcher.triggerAfterCommit,
    );
    try {
      const fields = mode === "pure" ? { baseCurrency: "USD" } : input;
      const answer = await doors.confirmed("rest", { bearer, procedure, input: fields, requestId });
      expect(answer).toMatchObject(jobsUnavailable);
      expect(await runs()).toEqual([]);
      if (mode === "mixed") {
        await expectCommittedProfile();
        expect(attempts).toEqual([
          { name: "Ada", activities: ["home_country_changed", "profile_updated"] },
        ]);
      } else {
        expect(attempts).toEqual(mode === "pure" ? [{ name: null, activities: [] }] : []);
        expect(await read("rest")).toMatchObject({
          fullName: null,
          space: { homeCountry: "FR", baseCurrency: "EUR", baseCurrencyRun: null },
        });
        expect(await activities()).toEqual([]);
        expect(profileMutations()).toEqual([]);
      }
    } finally {
      trigger.mockRestore();
    }
  },
);

test("inline recompute overflow returns 503 and audits only committed profile fields", async () => {
  const id = await account("EUR");
  await asServiceRole(
    database,
    sql`insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status)
        values (${person.spaceId}, ${id}, '2026-05-01', ${Number.MAX_SAFE_INTEGER}, 'EUR', 'posted')`,
  );
  expect(await doors.confirmed("rest", { bearer, procedure, input, requestId })).toMatchObject(
    jobsUnavailable,
  );
  expect(await runs()).toMatchObject([
    { from_currency: "EUR", to_currency: "USD", status: "failed" },
  ]);
  await expectCommittedProfile();
});
