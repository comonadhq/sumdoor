import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { sql } from "drizzle-orm";

import { openRoleTestDb, type RoleTestDb, setLocalRole } from "../test/roles";
import type { Db } from "./db";
import { fxRatesOn } from "./fx_rates";

let helper: RoleTestDb;

beforeAll(async () => {
  helper = await openRoleTestDb();
});

afterAll(async () => {
  await helper?.close();
});

async function withOldRates(run: (tx: Db) => Promise<void>): Promise<void> {
  await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
    await tx.execute(sql`insert into public.fx_rates (date, base, quote, rate, provider) values
      ('1998-01-02', 'EUR', 'KES', 70.1234567891, 'ecb'),
      ('1998-01-02', 'EUR', 'UGX', 1300, 'ecb'),
      ('1998-01-03', 'EUR', 'KES', 70.1234567891, 'ecb-carry')`);
    await run(tx);
  });
}

describe("packages/db/src/queries/fx_rates.ts", () => {
  test.each([
    [
      "two quoted currencies",
      "KES",
      "UGX",
      "1998-01-02",
      "1998-01-02",
      "70.1234567891",
      "1300.0000000000",
    ],
    ["EUR as the base", "EUR", "KES", "1998-01-03", "1998-01-03", "1.0000000000", "70.1234567891"],
    [
      "EUR as the quote, on a later date",
      "KES",
      "EUR",
      "1998-01-09",
      "1998-01-03",
      "70.1234567891",
      "1.0000000000",
    ],
    [
      "a currency into itself, under the date asked",
      "UGX",
      "UGX",
      "1998-01-09",
      "1998-01-09",
      "1.0000000000",
      "1.0000000000",
    ],
  ])(
    "reads %s as ten-decimal strings",
    async (_name, base, quote, date, rateDate, baseRate, quoteRate) => {
      await withOldRates(async (tx) => {
        expect(await fxRatesOn(tx, { base, quote, date })).toEqual({
          rateDate,
          baseRate,
          quoteRate,
        });
      });
    },
  );

  test("I10_missing_rate_blocks: answers null where one rate is missing on the resolved date", async () => {
    await withOldRates(async (tx) => {
      expect(await fxRatesOn(tx, { base: "KES", quote: "UGX", date: "1998-01-03" })).toBeNull();
      expect(await fxRatesOn(tx, { base: "EUR", quote: "KES", date: "1998-01-01" })).toBeNull();
    });
  });

  test("a User reads the rates that a system role wrote", async () => {
    const personas = await helper.seededPersonas();
    for (const { userId } of [personas.owner, personas.other]) {
      await withOldRates(async (tx) => {
        await setLocalRole(tx, { role: "authenticated", userId });
        expect(await fxRatesOn(tx, { base: "EUR", quote: "UGX", date: "1998-01-02" })).toEqual({
          rateDate: "1998-01-02",
          baseRate: "1.0000000000",
          quoteRate: "1300.0000000000",
        });
      });
    }
  });
});
