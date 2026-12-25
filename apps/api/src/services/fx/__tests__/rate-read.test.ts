import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { sql } from "drizzle-orm";

import type { Transaction } from "../../../trpc/context";
import { lookupRate } from "../rate-read";
import { type FxStores, openFxStores } from "./fx-store";

let stores: FxStores;

beforeAll(() => {
  stores = openFxStores();
});

afterAll(async () => {
  await stores.close();
});

async function withRates(run: (tx: Transaction) => Promise<void>): Promise<void> {
  await stores.withRolledBack(async (tx) => {
    await tx.execute(sql`delete from public.fx_rates`);
    await tx.execute(sql`insert into public.fx_rates (date, base, quote, rate, provider) values
      ('2026-10-29', 'EUR', 'GBP', 0.83578, 'ecb'),
      ('2026-10-30', 'EUR', 'GBP', 0.8338, 'ecb'),
      ('2026-10-30', 'EUR', 'JPY', 175.68, 'ecb'),
      ('2026-10-30', 'EUR', 'KES', 8, 'ecb'),
      ('2026-10-30', 'EUR', 'UGX', 0.0000000012, 'ecb'),
      ('2026-10-31', 'EUR', 'GBP', 0.8338, 'ecb-carry'),
      ('2026-10-31', 'EUR', 'JPY', 175.68, 'ecb-carry')`);
    await run(tx);
  });
}

describe("[control:B12-S1-RATE-READ] lookupRate (I10, ADR 0003 D3, ADR 0012 D4)", () => {
  test.each([
    ["a stored pair", "EUR", "GBP", "2026-10-30", "0.8338000000", "2026-10-30"],
    ["the inverse of a stored pair", "GBP", "EUR", "2026-10-30", "1.1993283761", "2026-10-30"],
    ["a cross pair", "JPY", "GBP", "2026-10-30", "0.0047461293", "2026-10-30"],
    ["a tie in the eleventh decimal", "KES", "UGX", "2026-10-30", "0.0000000002", "2026-10-30"],
    [
      "a carried Saturday under its own date",
      "EUR",
      "GBP",
      "2026-10-31",
      "0.8338000000",
      "2026-10-31",
    ],
    [
      "a date after the latest loaded one",
      "JPY",
      "GBP",
      "2026-12-24",
      "0.0047461293",
      "2026-10-31",
    ],
    [
      "a currency into itself with no stored row",
      "CHF",
      "CHF",
      "1990-01-01",
      "1.0000000000",
      "1990-01-01",
    ],
    ["EUR into itself", "EUR", "EUR", "2026-10-30", "1.0000000000", "2026-10-30"],
  ])("answers %s", async (_name, base, quote, date, rate, rateDate) => {
    await withRates(async (tx) => {
      expect(await lookupRate(tx, { base, quote, date })).toEqual({ rate, rateDate });
    });
  });

  test.each([
    ["a currency that the resolved date leaves out", "EUR", "KES", "2026-10-31"],
    ["a cross pair with one rate missing", "GBP", "JPY", "2026-10-29"],
    ["a date before the first row", "EUR", "GBP", "2026-10-28"],
    ["a code that currencies lacks", "EUR", "HRK", "2026-10-30"],
    ["a code that currencies lacks, into itself", "HRK", "HRK", "2026-10-30"],
    ["XXX into itself", "XXX", "XXX", "2026-10-30"],
    ["XXX on one side", "XXX", "GBP", "2026-10-30"],
    ["a code longer than three letters", "EUR", "GBPX", "2026-10-30"],
  ])("I10_missing_rate_blocks: answers none for %s", async (_name, base, quote, date) => {
    await withRates(async (tx) => {
      expect(await lookupRate(tx, { base, quote, date })).toBeNull();
      expect(await lookupRate(tx, { base: quote, quote: base, date })).toBeNull();
      expect(await lookupRate(tx, { base: "EUR", quote: "GBP", date: "2026-10-30" })).toEqual({
        rate: "0.8338000000",
        rateDate: "2026-10-30",
      });
    });
  });

  test.each(["authenticated", "sumdoor_service", "sumdoor_jobs"])("answers as %s", async (role) => {
    await withRates(async (tx) => {
      await tx.execute(sql`select set_config('role', ${role}, true)`);
      expect(await lookupRate(tx, { base: "JPY", quote: "GBP", date: "2026-10-31" })).toEqual({
        rate: "0.0047461293",
        rateDate: "2026-10-31",
      });
    });
  });
});
