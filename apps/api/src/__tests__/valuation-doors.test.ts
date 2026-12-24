import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { ACCOUNT_KINDS } from "@sumdoor/db/vocabularies";
import { sql } from "drizzle-orm";
import { z } from "zod";

import { ACCOUNT, ACCOUNT_KINDS_READ } from "../services/ledger/accounts";
import { VALUATIONS_READ } from "../services/ledger/valuations";
import { dataOf, DOORS, type FourDoors, openFourDoors, type Person, refusalOf } from "./four-doors";
import { asServiceRole, openDatabase, withPinnedDay } from "./harness";

const HOME = { homeCountry: "GB", baseCurrency: "GBP" };
const TODAY = "2026-06-15";
const TOMORROW = "2026-06-16";
const database = openDatabase();

type Input = Readonly<Record<string, unknown>>;

let doors: FourDoors;
let owner: Person;
let ownerKey: string;
let readKey: string;
const people: Person[] = [];

const pinned = <T>(run: () => Promise<T>) => withPinnedDay(TODAY, run);

async function person(label: string): Promise<Person> {
  const minted = await doors.mintPerson(label, HOME);
  people.push(minted);
  return minted;
}

const onTrpc = (who: Person, procedure: string, input: Input) =>
  doors.call("trpc", { bearer: who.jwt, procedure, input });

const accountOf = async (who: Person, input: Input = {}) =>
  ACCOUNT.parse(
    dataOf(
      await onTrpc(who, "accounts.createManual", {
        name: "Savings",
        kind: "savings",
        currency: "GBP",
        manual: true,
        ...input,
      }),
    ),
  );

const gbp = (amountMinor: number) => ({ amountMinor, currency: "GBP" });

async function storedOf(accountId: string) {
  const [account] = await asServiceRole(
    database,
    sql`select current_minor, history_complete_from::text from public.accounts where id = ${accountId}`,
  );
  const valuations = await asServiceRole(
    database,
    sql`select date::text, value_minor, kind, note from public.valuations
      where account_id = ${accountId} order by date`,
  );
  const activities = await asServiceRole(
    database,
    sql`select payload ->> 'date' as date from public.activities
      where type = 'valuation_anchored' and payload ->> 'accountId' = ${accountId}`,
  );
  return { account, valuations: [...valuations], activities: activities.length };
}

beforeAll(async () => {
  doors = await openFourDoors(database);
  owner = await person("valuations");
  ownerKey = await doors.mintKey(owner, ["all"]);
  readKey = await doors.mintKey(owner, ["read"]);
});
afterAll(async () => {
  for (const { user } of people) await user.drop();
  await doors.close();
  await database.$client.end();
});

describe("a Valuation on the four Doors", () => {
  test("[control:B08-S2-READ-BACK] each Door writes one, and each Door reads the four back, latest first", async () => {
    await pinned(async () => {
      const { id } = await accountOf(owner);
      const empty = { state: "ready", data: { asOf: TODAY, valuations: [] } };
      for (const door of DOORS) {
        const call = { bearer: readKey, procedure: "accounts.valuations", input: { id } };
        expect(dataOf(await doors.call(door, call))).toEqual(empty);
      }
      const written = [];
      for (const [at, door] of DOORS.entries()) {
        const valuation = {
          date: `2026-06-1${at}`,
          value: gbp(-100 - at),
          kind: "current_anchor",
          note: at === 0 ? null : `from ${door}`,
        };
        const input = { id, ...valuation };
        const call = { bearer: ownerKey, procedure: "accounts.setValuation", input };
        expect(dataOf(await doors.call(door, call))).toEqual(valuation);
        written.unshift(valuation);
      }
      for (const door of DOORS) {
        const call = { bearer: readKey, procedure: "accounts.valuations", input: { id } };
        expect([door, dataOf(await doors.call(door, call))]).toEqual([
          door,
          { state: "ready", data: { asOf: TODAY, valuations: written } },
        ]);
      }
    });
  });

  test("the CLI flags write one, and an MCP call takes the name of the Account", async () => {
    await pinned(async () => {
      const { id } = await accountOf(owner, { name: "By flags" });
      const ran = await doors.cli(ownerKey, [
        ..."--json accounts set-valuation --date 2026-06-01 --amount-minor -250".split(" "),
        ..."--currency GBP --kind opening_anchor --id".split(" "),
        id,
      ]);
      const valuation = {
        date: "2026-06-01",
        value: gbp(-250),
        kind: "opening_anchor",
        note: null,
      };
      expect(JSON.parse(ran.stdout)).toEqual(valuation);
      for (const amount of ["1.5", "9007199254740993"]) {
        const refused = await doors.cli(ownerKey, [
          "accounts",
          "set-valuation",
          "--amount-minor",
          amount,
        ]);
        expect([refused.exitCode, refused.stderr]).toEqual([
          2,
          "--amount-minor takes a whole number\n",
        ]);
      }
      const byName = {
        bearer: readKey,
        procedure: "accounts.valuations",
        input: { id: "by FLAGS" },
      };
      expect(dataOf(await doors.call("mcp", byName))).toMatchObject({
        data: { valuations: [valuation] },
      });
    });
  });

  test("[control:B08-S2-SCOPE] a read-only key gets 403 SCOPE_REQUIRED on every Door and writes nothing", async () => {
    await pinned(async () => {
      const { id } = await accountOf(owner);
      const input = { id, date: TODAY, value: gbp(1), kind: "current_anchor" };
      const before = await storedOf(id);
      for (const door of DOORS) {
        const call = { bearer: readKey, procedure: "accounts.setValuation", input };
        expect(refusalOf(await doors.call(door, call))).toEqual({
          code: "SCOPE_REQUIRED",
          requiredScope: "accounts.write",
        });
      }
      expect(await storedOf(id)).toEqual(before);
    });
  });

  test("[control:B08-S2-ONE-403] another User's Account and a missing one answer one 403 body on every Door", async () => {
    await pinned(async () => {
      const other = await person("valuations-other");
      const theirs = await accountOf(other);
      const before = await storedOf(theirs.id);
      for (const door of DOORS) {
        const textOf = async (procedure: string, input: Input) => {
          const answer = await doors.call(door, { bearer: ownerKey, procedure, input });
          expect(refusalOf(answer)).toEqual({ code: "FORBIDDEN" });
          return answer.ok ? "" : answer.text.replace(/"requestId":"[^"]+"/, '"requestId":""');
        };
        const set = { date: TODAY, value: gbp(1), kind: "current_anchor" };
        const missing = crypto.randomUUID();
        expect(await textOf("accounts.setValuation", { id: theirs.id, ...set })).toBe(
          await textOf("accounts.setValuation", { id: missing, ...set }),
        );
        expect(await textOf("accounts.valuations", { id: theirs.id })).toBe(
          await textOf("accounts.valuations", { id: missing }),
        );
      }
      expect(await storedOf(theirs.id)).toEqual(before);
    });
  });
});

describe("accounts.setValuation refuses", () => {
  const set = { date: TODAY, value: gbp(1), kind: "current_anchor" };

  test.each([
    ["a date after today", { date: TOMORROW }, `date: no date after ${TODAY}`],
    [
      "a currency that is not the Account's",
      { value: { amountMinor: 1, currency: "EUR" } },
      "value.currency: this Account is kept in GBP",
    ],
    [
      "a note with no visible character",
      { note: " " },
      "note: a note is valid text with at least one visible character",
    ],
    [
      "a note of 501 characters",
      { note: "n".repeat(501) },
      "note: a note has at most 500 characters",
    ],
  ])("%s with 400, writes nothing and leaves no Activity", async (_case, change, reason) => {
    await pinned(async () => {
      const { id } = await accountOf(owner);
      const before = await storedOf(id);
      const answer = await onTrpc(owner, "accounts.setValuation", { id, ...set, ...change });
      expect(refusalOf(answer)).toEqual({ code: "BAD_REQUEST", reason });
      expect(await storedOf(id)).toEqual(before);
    });
  });

  test.each([
    [
      "an Account with no known currency",
      sql`currency = 'XXX'`,
      { code: "BAD_REQUEST", reason: "id: the currency of this Account is not known" },
    ],
    [
      "an Account that a Connection feeds",
      sql`connection_id = gen_random_uuid(), manual = false`,
      { code: "CONFLICT", reason: "account_has_connection" },
    ],
  ])("%s, writes nothing and leaves no Activity", async (label, change, refusal) => {
    await pinned(async () => {
      const id = crypto.randomUUID();
      await asServiceRole(
        database,
        sql`insert into public.accounts (id, space_id, name, kind, classification, currency)
          values (${id}, ${owner.spaceId}, 'Fixture', 'savings', 'asset',
            ${label.includes("currency") ? "XXX" : "GBP"})`,
      );
      await asServiceRole(database, sql`update public.accounts set ${change} where id = ${id}`);
      const before = await storedOf(id);
      expect(refusalOf(await onTrpc(owner, "accounts.setValuation", { id, ...set }))).toEqual(
        refusal,
      );
      expect(await storedOf(id)).toEqual(before);
    });
  });

  test("[control:B08-S2-HISTORY-START] a date before the complete history of an Account that is not kept by hand", async () => {
    await pinned(async () => {
      const { id } = await accountOf(owner, { manual: false });
      await asServiceRole(
        database,
        sql`update public.accounts set history_complete_from = '2026-05-01' where id = ${id}`,
      );
      const before = await storedOf(id);
      const early = { id, ...set, date: "2026-04-30" };
      expect(refusalOf(await onTrpc(owner, "accounts.setValuation", early))).toEqual({
        code: "BAD_REQUEST",
        reason: "date: no date before 2026-05-01",
      });
      expect(await storedOf(id)).toEqual(before);
      dataOf(await onTrpc(owner, "accounts.setValuation", { ...early, date: "2026-05-01" }));
      expect(await storedOf(id)).toMatchObject({
        account: { history_complete_from: "2026-05-01" },
        activities: 1,
      });
    });
  });
});

test("[control:B08-S2-TODAY] today is the day in the time zone of the User", async () => {
  const traveller = await person("valuations-auckland");
  const { id } = await accountOf(traveller);
  const before = process.env.SUMDOOR_TODAY;
  delete process.env.SUMDOOR_TODAY;
  try {
    const dayIn = (timeZone: string) =>
      new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());
    for (const timezone of ["Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
      dataOf(await onTrpc(traveller, "profile.update", { timezone }));
      const read = VALUATIONS_READ.parse(
        dataOf(await onTrpc(traveller, "accounts.valuations", { id })),
      );
      expect(read.data.asOf).toBe(dayIn(timezone));
    }
  } finally {
    if (before !== undefined) process.env.SUMDOOR_TODAY = before;
  }
});

const ACTIVITY = z.object({
  band: z.string(),
  priority: z.number(),
  door: z.string(),
  payload: z.unknown(),
  undo: z.unknown(),
});

test("[control:B08-S2-AUDIT-ROW] each write leaves one audit-band Activity whose undo names its inverse and the earlier state", async () => {
  await pinned(async () => {
    const { id: accountId } = await accountOf(owner);
    const date = "2026-06-01";
    const write = async (requestId: string, input: Input) => {
      const call = { bearer: owner.jwt, procedure: "accounts.setValuation", requestId };
      dataOf(await doors.call("trpc", { ...call, input: { id: accountId, ...input } }));
      const rows = await asServiceRole(
        database,
        sql`select band, priority, door, payload, undo from public.activities
          where space_id = ${owner.spaceId} and correlation_id = ${requestId}`,
      );
      return rows.map((row) => ACTIVITY.parse(row));
    };
    const activity = { band: "audit", priority: 4, door: "trpc" };
    const first = { valueMinor: 500, kind: "opening_anchor", note: "statement" };
    const second = { valueMinor: 700, kind: "reconciliation", note: null };
    const other = { valueMinor: 900, kind: "current_anchor", note: null };
    const undo = { accountId, date, otherDays: false };
    const run = crypto.randomUUID();

    const opening = { date, value: gbp(500), kind: "opening_anchor", note: "statement" };
    expect(await write(`${run}-1`, opening)).toEqual([
      {
        ...activity,
        payload: { accountId, date, value: gbp(500), kind: "opening_anchor" },
        undo: { op: "valuation.remove", ...undo, before: null, after: first, currentMinor: null },
      },
    ]);
    expect(await write(`${run}-2`, { date, value: gbp(700), kind: "reconciliation" })).toEqual([
      {
        ...activity,
        payload: { accountId, date, value: gbp(700), kind: "reconciliation" },
        undo: { op: "valuation.restore", ...undo, before: first, after: second, currentMinor: 500 },
      },
    ]);
    const later = { date: "2026-06-02", value: gbp(900), kind: "current_anchor" };
    expect(await write(`${run}-3`, later)).toMatchObject([
      {
        undo: {
          op: "valuation.remove",
          date: "2026-06-02",
          before: null,
          after: other,
          currentMinor: 700,
          otherDays: true,
        },
      },
    ]);
    expect((await storedOf(accountId)).valuations).toHaveLength(2);
  });
});

describe("accounts.kinds", () => {
  const namesOn = async (door: (typeof DOORS)[number], bearer: string) =>
    ACCOUNT_KINDS_READ.parse(
      dataOf(await doors.call(door, { bearer, procedure: "accounts.kinds" })),
    ).data;
  const homeIn = (who: Person, code: string | null) =>
    asServiceRole(
      database,
      sql`update public.spaces set home_country = ${code} where id = ${who.spaceId}`,
    );

  test("[control:B08-S2-KINDS] names the thirteen kinds the same on every Door, by the home country and else by the catalogue", async () => {
    const who = await person("kinds");
    const key = await doors.mintKey(who, ["read"]);
    const named = async (code: string | null) => {
      await homeIn(who, code);
      const answers = [];
      for (const door of DOORS) {
        const raw = dataOf(await doors.call(door, { bearer: key, procedure: "accounts.kinds" }));
        expect(raw).toEqual({ state: "ready", data: await namesOn(door, key) });
        answers.push(raw);
      }
      expect(new Set(answers.map((answer) => JSON.stringify(answer))).size).toBe(1);
      return new Map((await namesOn("trpc", key)).map(({ kind, name }) => [kind, name]));
    };

    const british = await named("GB");
    const american = await named("US");
    const unlisted = await named("JP");
    const unset = await named(null);
    expect([...british.keys()]).toEqual([...ACCOUNT_KINDS]);
    const [stored] = await asServiceRole(
      database,
      sql`select labels ->> 'en-GB' as name from public.account_kind_labels
        where country_code = 'US' and kind = 'checking'`,
    );
    expect(american.get("checking")).toBe(String(stored?.name));
    expect(american.get("checking")).not.toBe(british.get("checking"));
    expect(unlisted.get("checking")).toBe("Current account");
    expect(unlisted.get("credit_card")).toBe("Credit card");
    expect(unset).toEqual(unlisted);
  });
});
