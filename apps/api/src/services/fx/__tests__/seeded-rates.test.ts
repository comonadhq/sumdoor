import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { fxRates } from "@sumdoor/db";
import { nextDay, rateDaysToWrite } from "@sumdoor/ledger/fx";
import { gte, sql } from "drizzle-orm";

import type { Transaction } from "../../../trpc/context";
import { type FxStores, openFxStores } from "./fx-store";

const SEED_FILE = resolve(
  import.meta.dir,
  "../../../../../../packages/supabase/supabase/seed/lanes/c.sql",
);
const FIRST_DAY = "2025-10-31";
const LAST_DAY = "2026-10-31";

let stores: FxStores;

beforeAll(() => {
  stores = openFxStores();
});

afterAll(async () => {
  await stores.close();
});

async function seededDays(tx: Transaction, provider: "ecb" | "ecb-carry") {
  const rows = await tx.select().from(fxRates).where(gte(fxRates.date, FIRST_DAY));
  const days = new Map<string, Map<string, string>>();
  for (const row of rows.filter((candidate) => candidate.provider === provider)) {
    days.set(row.date, (days.get(row.date) ?? new Map()).set(row.quote, row.rate));
  }
  return days;
}

describe("the seeded months' rates of seed/lanes/c.sql (B12 Contracts › Backfill)", () => {
  test("hold a rate of all 29 covered currencies on each day, and none after the last seeded day", async () => {
    await stores.withRolledBack(async (tx) => {
      const days = await tx.execute(sql`select date::text as day, count(*)::int as quotes,
        bool_and(base = 'EUR') as is_eur_based from public.fx_rates
        where date >= ${FIRST_DAY} group by date order by date`);
      const expected: string[] = [];
      for (let day = FIRST_DAY; day <= LAST_DAY; day = nextDay(day)) expected.push(day);
      expect(days.map(({ day }) => String(day))).toEqual(expected);
      expect(expected).toHaveLength(366);
      expect(days.filter((day) => day.quotes !== 29 || day.is_eur_based !== true)).toEqual([]);
    });
  });

  test("I10_missing_rate_blocks: the carry rule over the published rows gives exactly the carried rows", async () => {
    await stores.withRolledBack(async (tx) => {
      const published = await seededDays(tx, "ecb");
      const quotes = new Set([...published.values()].flatMap((rates) => [...rates.keys()]));
      const carried = rateDaysToWrite({
        publications: [...published].map(([date, rates]) => ({ date, rates })),
        runDate: LAST_DAY,
        startDates: new Map([...quotes].map((quote) => [quote, FIRST_DAY])),
      }).filter(({ provider }) => provider === "ecb-carry");
      expect(new Map(carried.map(({ date, rates }) => [date, rates]))).toEqual(
        await seededDays(tx, "ecb-carry"),
      );
      expect([published.size, carried.length]).toEqual([255, 111]);
    });
  });

  test("a second load of the seed changes no row", async () => {
    await stores.withRolledBack(async (tx) => {
      const state = () =>
        tx.execute(sql`select count(*)::int as rows, md5(string_agg(concat_ws(' ', ctid, xmin, r), ''
          order by date, quote)) as digest from public.fx_rates r where date >= ${FIRST_DAY}`);
      const before = await state();
      expect(before[0]?.rows).toBe(10_614);
      await tx.execute(sql.raw(readFileSync(SEED_FILE, "utf8")));
      expect(await state()).toEqual(before);
    });
  });
});
