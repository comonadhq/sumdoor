import { afterAll, beforeAll, expect, test } from "bun:test";

import { sql } from "drizzle-orm";
import { z } from "zod";

import { createPrincipalResolver } from "../api/resolve-principal";
import {
  ONBOARDING,
  type Progress,
  progressOf,
  type StepFacts,
} from "../services/access/onboarding";
import { PROFILE_OPTIONS } from "../services/access/profile";
import { originalPath } from "../services/inbox/upload";
import { receiptPdf } from "../services/ledger/__tests__/pdf-fixture";
import { checkAttachment } from "../services/ledger/attachment-file";
import { createCallerFactory } from "../trpc/init";
import { appRouter } from "../trpc/routers/_app";
import { dataOf, DOORS, type FourDoors, openFourDoors, type Person } from "./four-doors";
import {
  asServiceRole,
  contextFor,
  keepPatReadLastUsed,
  keepUserRow,
  openDatabase,
  OTHER_ID,
  OWNER_ID,
  SEED_PAT_READ,
  spaceIdOf,
  userPrincipal,
} from "./harness";
import { deliverInboxEmail } from "./inbox-email";

const database = openDatabase();
const home = { homeCountry: "GB", baseCurrency: "GBP" };
const people: Person[] = [];
let doors: FourDoors;
let restoreKey: () => Promise<unknown>;

beforeAll(async () => {
  doors = await openFourDoors(database);
  restoreKey = await keepPatReadLastUsed(database);
});
afterAll(async () => {
  for (const { user } of people) await user.drop();
  await restoreKey();
  await doors.close();
  await database.$client.end();
});

async function person(onboarded = true) {
  const who = await doors.mintPerson("onboarding", onboarded ? home : null);
  people.push(who);
  return who;
}

async function acrossDoors(bearer: string, procedure: string) {
  const answers = [];
  for (const door of DOORS) answers.push(dataOf(await doors.call(door, { bearer, procedure })));
  for (const answer of answers.slice(1)) expect(answer).toEqual(answers[0]);
  return answers[0];
}

async function read(bearer: string) {
  return ONBOARDING.parse(await acrossDoors(bearer, "onboarding.get")).data;
}

test("[control:ONBOARDING-READ] all four Doors derive progress before and after setup and the first Account", async () => {
  const { jwt: bearer } = await person(false);
  const disabled = { state: "not_enabled", reason: "provider_unsupported" } as const;
  const initial = await read(bearer);
  expect(initial).toEqual({
    requiredComplete: false,
    steps: [
      { id: "home_country", required: true, state: "todo" },
      { id: "base_currency", required: true, state: "todo" },
      { id: "first_data", required: false, state: "todo" },
      { id: "ai_client", required: false, state: "todo" },
      { id: "inbox_address", required: false, state: "todo" },
    ],
    bankConnect: disabled,
    checklistDismissedAt: null,
  });
  const save = (input: Partial<typeof home>) =>
    doors.call("trpc", { bearer, procedure: "profile.update", input });
  dataOf(await save({ homeCountry: "GB" }));
  const country = await read(bearer);
  expect(country.requiredComplete).toBeFalse();
  expect(country.steps.map((step) => step.state)).toEqual(["done", "todo", "todo", "todo", "todo"]);
  expect(country.bankConnect).toEqual({
    ...disabled,
    detail: "Bank connections for United Kingdom are not enabled yet — import a CSV instead",
  });
  dataOf(await save({ baseCurrency: "GBP" }));
  const ready = await read(bearer);
  expect(ready.requiredComplete).toBeTrue();
  expect(ready.steps.map((step) => step.state)).toEqual(["done", "done", "todo", "todo", "todo"]);
  dataOf(
    await doors.call("trpc", {
      bearer,
      procedure: "accounts.createManual",
      input: { name: "Cash", kind: "cash", currency: "GBP", manual: true },
    }),
  );
  expect((await read(bearer)).steps.map((step) => step.state)).toEqual([
    "done",
    "done",
    "done",
    "todo",
    "todo",
  ]);
});

test("[control:ONBOARDING-DEFAULTS] profile.options returns market defaults only for profiled countries", async () => {
  const request = { bearer: SEED_PAT_READ, procedure: "profile.options" };
  const options = PROFILE_OPTIONS.parse(dataOf(await doors.call("trpc", request)));
  const { countries } = options;
  for (const door of ["rest", "cli"] as const) {
    expect(dataOf(await doors.call(door, request))).toEqual(options);
  }
  // ADR 0011 D5 bounds the MCP list. Compare every returned row and require both test markets.
  const mcp = PROFILE_OPTIONS.parse(dataOf(await doors.call("mcp", request)));
  expect(mcp.currencies).toEqual(options.currencies);
  expect(mcp.countries).toEqual(countries.slice(0, mcp.countries.length));
  for (const code of ["GB", "JP"]) {
    expect(mcp.countries.find((row) => row.code === code)).toEqual(
      countries.find((row) => row.code === code),
    );
  }
  expect(countries).toContainEqual({
    code: "GB",
    currencyDefault: "GBP",
    localeDefault: "en-GB",
    timezoneDefault: "Europe/London",
  });
  expect(countries).toContainEqual({
    code: "JP",
    currencyDefault: null,
    localeDefault: null,
    timezoneDefault: null,
  });
});

test("[control:ONBOARDING-CLIENT] revocation removes the step and a renewable grant restores it only for its owner", async () => {
  const who = await person();
  const other = await person();
  const state = async ({ jwt }: Person) =>
    (await read(jwt)).steps.find((step) => step.id === "ai_client")?.state;
  const key = z.object({ key: z.object({ id: z.guid() }) }).parse(
    dataOf(
      await doors.call("trpc", {
        bearer: who.jwt,
        procedure: "developer.apiKeys.create",
        input: { name: "setup", scopes: ["profile.read"] },
      }),
    ),
  );
  expect(await state(who)).toBe("done");
  expect(await state(other)).toBe("todo");
  dataOf(
    await doors.call("trpc", {
      bearer: who.jwt,
      procedure: "developer.apiKeys.revoke",
      input: { id: key.key.id },
    }),
  );
  expect(await state(who)).toBe("todo");
  const client = crypto.randomUUID();
  await asServiceRole(
    database,
    sql`insert into private.oauth_clients (client_id, name, redirect_uris, scopes, registration_kind)
    values (${client}, 'Test client', array['http://127.0.0.1:4321/callback'], array['profile.read'], 'dcr')`,
  );
  try {
    await asServiceRole(
      database,
      sql`insert into private.oauth_tokens
      (token_hash, refresh_token_hash, client_id, user_id, space_id, scopes, expires_at, refresh_expires_at)
      values (gen_random_uuid()::text, gen_random_uuid()::text, ${client}, ${who.user.id}, ${who.spaceId},
        array['profile.read'], now() - interval '1 day', now() + interval '1 day')`,
    );
    expect(await state(who)).toBe("done");
    expect(await state(other)).toBe("todo");
  } finally {
    await asServiceRole(
      database,
      sql`delete from private.oauth_clients where client_id = ${client}`,
    );
  }
});

test("[control:ONBOARDING-DISMISS] dismissal changes only the caller and emits no Activity beside an audited write", async () => {
  const who = await person();
  const other = await person();
  const before = await read(other.jwt);
  const activities = async () =>
    asServiceRole(
      database,
      sql`select type from public.activities where space_id = ${who.spaceId} and correlation_id = 'checklist-test'`,
    );
  const call = (procedure: string, input?: Record<string, unknown>) =>
    doors.call("trpc", { bearer: who.jwt, procedure, input, requestId: "checklist-test" });
  expect((await read(who.jwt)).checklistDismissedAt).toBeNull();
  dataOf(await call("onboarding.dismissChecklist"));
  const firstDismissal = (await read(who.jwt)).checklistDismissedAt;
  expect(firstDismissal).toBeString();
  dataOf(await call("onboarding.dismissChecklist"));
  expect((await read(who.jwt)).checklistDismissedAt).toBe(firstDismissal);
  expect(await read(other.jwt)).toEqual(before);
  expect(await activities()).toHaveLength(0);
  dataOf(await call("accounts.createManual", { name: "Travel", kind: "savings", currency: "GBP" }));
  expect((await activities()).map((row) => row.type)).toEqual(["account_created"]);
});

test("an all-scoped API key cannot dismiss the Portal-only checklist", async () => {
  const who = await person();
  const bearer = await doors.mintKey(who, ["all"]);
  const denied = await doors.call("trpc", { bearer, procedure: "onboarding.dismissChecklist" });
  expect(denied).toMatchObject({
    ok: false,
    status: 403,
    refusal: { code: "SCOPE_REQUIRED" },
  });
  const principal = await createPrincipalResolver({ database, jwks: null }).resolve(bearer);
  if (principal?.kind !== "api_key") throw new Error("Expected an API key");
  const caller = createCallerFactory(appRouter)(contextFor(database, principal));
  await expect(caller.onboarding.dismissChecklist()).rejects.toMatchObject({
    cause: { doorError: { code: "SCOPE_REQUIRED", requiredScope: null } },
  });
  expect((await read(who.jwt)).checklistDismissedAt).toBeNull();
});

test("a User must finish required onboarding before dismissing the checklist", async () => {
  const { jwt: bearer } = await person(false);
  const denied = await doors.call("trpc", { bearer, procedure: "onboarding.dismissChecklist" });
  expect(denied).toMatchObject({
    ok: false,
    status: 409,
    refusal: { code: "CONFLICT", reason: "onboarding_incomplete" },
  });
  expect((await read(bearer)).checklistDismissedAt).toBeNull();
});

test("[control:ONBOARDING-PERSONAS] owner@ and other@ control their own list. pat-read sees only the owner's state and cannot dismiss", async () => {
  const caller = async (id: string) =>
    createCallerFactory(appRouter)(
      contextFor(database, userPrincipal(id, await spaceIdOf(database, id))),
    ).onboarding;
  const owner = await caller(OWNER_ID);
  const other = await caller(OTHER_ID);
  const restoreOwner = await keepUserRow(database, OWNER_ID);
  const restoreOther = await keepUserRow(database, OTHER_ID);
  try {
    const before = await other.get();
    expect(await read(SEED_PAT_READ)).toEqual((await owner.get()).data);
    const denied = await doors.call("trpc", {
      bearer: SEED_PAT_READ,
      procedure: "onboarding.dismissChecklist",
    });
    expect(denied).toMatchObject({ ok: false, status: 403, refusal: { code: "SCOPE_REQUIRED" } });
    await owner.dismissChecklist();
    const after = await owner.get();
    expect(after.data.checklistDismissedAt).toBeString();
    expect(await other.get()).toEqual(before);
    await other.dismissChecklist();
    expect((await other.get()).data.checklistDismissedAt).toBeString();
    expect(await owner.get()).toEqual(after);
  } finally {
    await restoreOwner();
    await restoreOther();
  }
});

test("[control:ONBOARDING-PROJECTION] optional facts never gate required completion", () => {
  const project: (facts: StepFacts) => Progress = progressOf;
  const flags = [false, true];
  for (const home_country of flags) {
    for (const base_currency of flags) {
      for (const first_data of flags) {
        for (const ai_client of flags)
          for (const inbox_address of flags) {
            const facts = { home_country, base_currency, first_data, ai_client, inbox_address };
            const progress = project(facts);
            expect(progress.requiredComplete).toBe(home_country && base_currency);
            expect(Object.keys(facts)).toEqual(progress.steps.map(({ id }) => id));
            for (const { id, state } of progress.steps)
              expect(state).toBe(facts[id] ? "done" : "todo");
          }
      }
    }
  }
});

test("only a first email in this Space completes the Inbox step, including reuse of an upload", async () => {
  const owner = await person(),
    other = await person();
  const state = async (user: Person) =>
    (await read(user.jwt)).steps.find((step) => step.id === "inbox_address")?.state;
  const bytes = await receiptPdf("Paper receipt");
  const file = await checkAttachment(bytes);
  if (!file) throw new Error("Invalid receipt");
  const path = originalPath(owner.spaceId, file);
  await asServiceRole(
    database,
    sql`insert into public.inbox_items(space_id,file_paths,source,status,type)
        values (${owner.spaceId},array[${path}],'upload','pending','receipt')`,
  );
  expect(await state(owner)).toBe("todo");
  await deliverInboxEmail(owner.user.id, bytes);
  const rows = await asServiceRole(
    database,
    sql`select source from public.inbox_items where space_id=${owner.spaceId}`,
  );
  expect(rows.map((row) => row.source)).toEqual(["email"]);
  expect(await state(owner)).toBe("done");
  expect(await state(other)).toBe("todo");
});
