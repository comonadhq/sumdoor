import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { accounts } from "@sumdoor/db/schema";
import { SEEDED_TODAY } from "@sumdoor/supabase";

import { asService } from "../api/roles";
import { NET_WORTH_READ } from "../services/insights/net-worth";
import { dataOf, DOORS, type FourDoors, openFourDoors, type Person, refusalOf } from "./four-doors";
import { openDatabase, SEED_PAT_READ, withPinnedDay } from "./harness";

const PROCEDURE = "reports.netWorth";
const AXIS = { asOf: SEEDED_TODAY, from: "2025-10-31" };
const LONG_AGO = "2020-01-01";
const database = openDatabase();

let doors: FourDoors;
const people: Person[] = [];

const pinned = <T>(run: () => Promise<T>) => withPinnedDay(SEEDED_TODAY, run);

async function person(label: string): Promise<Person> {
  const minted = await doors.mintPerson(label, { homeCountry: "GB", baseCurrency: "GBP" });
  people.push(minted);
  return minted;
}

beforeAll(async () => {
  doors = await openFourDoors(database);
});
afterAll(async () => {
  for (const { user } of people) await user.drop();
  await doors.close();
  await database.$client.end();
});

async function addAccount(
  { spaceId }: Person,
  change: Partial<typeof accounts.$inferInsert> = {},
): Promise<void> {
  await asService(database, "read write", (tx) =>
    tx.insert(accounts).values({
      spaceId,
      name: `Account ${crypto.randomUUID()}`,
      kind: "savings",
      classification: "asset",
      currency: "GBP",
      historyCompleteFrom: LONG_AGO,
      ...change,
    }),
  );
}

async function onEachDoor(bearer: string, input?: Readonly<Record<string, unknown>>) {
  const answers = [];
  for (const door of DOORS) {
    answers.push(dataOf(await doors.call(door, { bearer, procedure: PROCEDURE, input })));
  }
  const [first] = answers;
  expect(answers).toEqual(DOORS.map(() => first));
  return first;
}

describe("reports.netWorth answers one JSON on tRPC, REST, MCP and the CLI", () => {
  test("[control:B08-S4-DOORS] each state reads back, with the range given and left out", async () => {
    await pinned(async () => {
      const who = await person("net-worth");
      const key = await doors.mintKey(who, ["read"]);
      expect(await onEachDoor(key)).toEqual({ state: "empty" });

      await addAccount(who, { currentMinor: null });
      expect(await onEachDoor(key)).toEqual({
        state: "not_available",
        reason: "no_balance",
        detail: "no_balance: 1",
      });

      await addAccount(who, { currentMinor: 125_050, historyCompleteFrom: "2026-05-01" });
      await addAccount(who, { currentMinor: 42_500, classification: "liability" });
      const partial = {
        state: "partial",
        data: {
          ...AXIS,
          total: { amountMinor: 82_550, currency: "GBP" },
          earliestCompleteFrom: LONG_AGO,
        },
        completeFrom: "2026-05-01",
        reason: "no_balance",
        detail: "no_balance: 1, history_shallow: 1",
      };
      expect(await onEachDoor(key)).toEqual(partial);
      expect(await onEachDoor(key, { range: "1Y" })).toEqual(partial);
      expect(await onEachDoor(who.jwt)).toEqual(partial);

      const settled = await person("net-worth-ready");
      await addAccount(settled, { currentMinor: 7 });
      expect(await onEachDoor(await doors.mintKey(settled, ["read"]))).toEqual({
        state: "ready",
        data: {
          ...AXIS,
          total: { amountMinor: 7, currency: "GBP" },
          earliestCompleteFrom: LONG_AGO,
        },
      });
    });
  });

  test("refuses a range that v0 does not have", async () => {
    const key = await doors.mintKey(await person("net-worth-range"), ["read"]);
    for (const door of DOORS) {
      const answer = await doors.call(door, {
        bearer: key,
        procedure: PROCEDURE,
        input: { range: "3M" },
      });
      expect(refusalOf(answer)).toMatchObject({ code: "BAD_REQUEST" });
    }
  });

  test("[control:B08-S4-CLI] --table prints the word of a state with no data, and never a 0", async () => {
    await pinned(async () => {
      const who = await person("net-worth-table");
      const key = await doors.mintKey(who, ["read"]);
      const table = async () =>
        (await doors.cli(key, ["--table", "reports", "net-worth", "--range", "1Y"])).stdout;
      expect(await table()).toBe("empty\n");
      await addAccount(who, { currentMinor: null });
      expect(await table()).toBe("not_available\n");
      await addAccount(who, { currentMinor: 7 });
      expect(await table()).toMatch(/^state +partial *$/m);
      expect(await table()).toMatch(/^data\.total\.amountMinor +7 *$/m);
    });
  });
});

describe("who can read the net worth", () => {
  test("[control:B08-S4-PERSONAS] the seeded pat-read key reads its owner's Space, another User reads nothing of it, and a key with no reports Scope is refused", async () => {
    await pinned(async () => {
      const seeded = NET_WORTH_READ.parse(await onEachDoor(SEED_PAT_READ));
      expect(seeded).toMatchObject({
        state: "partial",
        data: { ...AXIS, total: { currency: "GBP" } },
      });

      const owner = await person("net-worth-owner");
      await addAccount(owner, { currentMinor: 987_654 });
      const other = await person("net-worth-other");
      expect(await onEachDoor(other.jwt)).toEqual({ state: "empty" });
      expect(await onEachDoor(await doors.mintKey(other, ["read"]))).toEqual({ state: "empty" });
      expect(await onEachDoor(owner.jwt)).toMatchObject({
        data: { total: { amountMinor: 987_654 } },
      });

      const narrow = await doors.mintKey(owner, ["profile.read"]);
      for (const door of DOORS) {
        expect(refusalOf(await doors.call(door, { bearer: narrow, procedure: PROCEDURE }))).toEqual(
          expect.objectContaining({ code: "SCOPE_REQUIRED", requiredScope: "reports.read" }),
        );
      }
    });
  });
});
