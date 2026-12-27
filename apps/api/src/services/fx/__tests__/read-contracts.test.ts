import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { baseCurrencyRuns, transactions } from "@sumdoor/db";
import { STALE_RUN_MINUTES } from "@sumdoor/db/queries/base_currency_runs";
import { snapshotCountsIn } from "@sumdoor/db/queries/base_currency_snapshots";
import { TRANSACTION_FX_SNAPSHOT_COLUMNS } from "@sumdoor/db/queries/transactions";
import { MoneyError } from "@sumdoor/ledger/money";
import { eq, not, sql } from "drizzle-orm";

import { userPrincipal } from "../../../__tests__/harness";
import { rlsContextStatement } from "../../../api/roles";
import type { Transaction } from "../../../trpc/context";
import {
  atParity,
  insertInBase,
  mintSpaceWithAccount,
} from "../../ledger/__tests__/recompute-fixture";
import { insertRow } from "../../ledger/__tests__/snapshot-fixture";
import {
  baseCurrencyRead,
  baseCurrencyRun,
  baseCurrencySwitchCounts,
  convertOn,
  rateOn,
} from "../read-contracts";
import { type FxStores, openFxStores } from "./fx-store";

let stores: FxStores;

beforeAll(() => {
  stores = openFxStores();
});

afterAll(async () => {
  await stores.close();
});

type RunRow = {
  readonly to: string;
  readonly status: "running" | "completed" | "failed";
  readonly minutesAgo: number;
};

async function insertRun(tx: Transaction, spaceId: string, { to, status, minutesAgo }: RunRow) {
  const id = crypto.randomUUID();
  const at = sql`now() - make_interval(mins => ${minutesAgo})`;
  await tx.insert(baseCurrencyRuns).values({
    id,
    spaceId,
    fromCurrency: "GBP",
    toCurrency: to,
    status,
    startedAt: at,
    progressedAt: at,
    finishedAt: status === "running" ? null : at,
  });
  return id;
}

async function as<T>(
  tx: Transaction,
  who: { readonly userId: string; readonly spaceId: string },
  read: () => Promise<T>,
): Promise<T> {
  await tx.execute(rlsContextStatement(userPrincipal(who.userId, who.spaceId)));
  const result = await read();
  await tx.execute(sql`reset role`);
  return result;
}

describe("[control:B12-S3-RUN-READ] baseCurrencyRun (B12 Contracts › Read contracts)", () => {
  test("answers the open run, a newer failed run only when no run is open, and null after a completed run", async () => {
    await stores.withRolledBack(async (tx) => {
      const { spaceId } = await mintSpaceWithAccount(tx, "GBP", "GBP");
      expect(await baseCurrencyRun(tx, spaceId)).toBeNull();
      const open = await insertRun(tx, spaceId, { to: "EUR", status: "running", minutesAgo: 9 });
      const refused = await insertRun(tx, spaceId, { to: "USD", status: "failed", minutesAgo: 8 });
      expect(await baseCurrencyRun(tx, spaceId)).toEqual({
        id: open,
        to: "EUR",
        status: "running",
        startedAt: expect.any(String),
      });
      await tx
        .update(baseCurrencyRuns)
        .set({ status: "completed", finishedAt: sql`now()` })
        .where(eq(baseCurrencyRuns.id, open));
      expect(await baseCurrencyRun(tx, spaceId)).toMatchObject({ id: refused, status: "failed" });
      await insertRun(tx, spaceId, { to: "EUR", status: "completed", minutesAgo: 7 });
      expect(await baseCurrencyRun(tx, spaceId)).toBeNull();
    });
  });

  test("answers an open run whose progress is too old as failed", async () => {
    await stores.withRolledBack(async (tx) => {
      const { spaceId } = await mintSpaceWithAccount(tx, "GBP", "GBP");
      const minutesAgo = STALE_RUN_MINUTES + 1;
      const id = await insertRun(tx, spaceId, { to: "EUR", status: "running", minutesAgo });
      expect(await baseCurrencyRun(tx, spaceId)).toMatchObject({ id, to: "EUR", status: "failed" });
    });
  });

  test("gives the run and the counts of the owner, and none of them to another User or for another Space", async () => {
    await stores.withRolledBack(async (tx) => {
      const mine = await mintSpaceWithAccount(tx, "GBP", "GBP");
      const theirs = await mintSpaceWithAccount(tx, "GBP", "GBP");
      const id = await insertRun(tx, mine.spaceId, { to: "EUR", status: "running", minutesAgo: 1 });
      await insertInBase(tx, mine);
      await insertInBase(tx, mine, { removedAt: "2026-10-31T00:00:00Z" });
      for (const column of TRANSACTION_FX_SNAPSHOT_COLUMNS) {
        await insertInBase(tx, mine, { lockedFields: [column] });
      }
      await insertInBase(tx, theirs);
      const readMine = async () => [
        (await baseCurrencyRun(tx, mine.spaceId))?.id,
        await baseCurrencySwitchCounts(tx, mine.spaceId),
      ];
      const counts = { rowsToSnapshot: 2, rowsLocked: 4 };
      expect(await readMine()).toEqual([id, counts]);
      expect(await as(tx, mine, readMine)).toEqual([id, counts]);
      expect(await as(tx, theirs, readMine)).toEqual([
        undefined,
        { rowsToSnapshot: 0, rowsLocked: 0 },
      ]);
      expect(await baseCurrencyRun(tx, theirs.spaceId)).toBeNull();
      expect(await baseCurrencySwitchCounts(tx, theirs.spaceId)).toEqual({
        rowsToSnapshot: 1,
        rowsLocked: 0,
      });
    });
  });
});

describe("[control:B12-S3-AGGREGATE] I10_missing_rate_blocks: an aggregate in the Base currency", () => {
  test("counts only the rows in the currency it is given, and is partial while a row is in another one", async () => {
    await stores.withRolledBack(async (tx) => {
      const space = await mintSpaceWithAccount(tx, "GBP", "GBP");
      const { spaceId } = space;
      await insertInBase(tx, space, { amountMinor: -300 });
      await insertInBase(tx, space, atParity("EUR", -1199, "2026-10-30"));
      await insertRow(tx, space);
      const spendIn = async (code: string) => {
        const [row] = await tx
          .select({
            total: sql<number>`coalesce(sum(${transactions.baseAmountMinor}) filter (where ${snapshotCountsIn(code)}), 0)::int`,
            counted: sql<number>`count(*) filter (where ${snapshotCountsIn(code)})::int`,
            leftOut: sql<number>`count(*) filter (where ${not(snapshotCountsIn(code))})::int`,
          })
          .from(transactions)
          .where(eq(transactions.spaceId, spaceId));
        if (row === undefined) throw new Error("an aggregate answers one row");
        return baseCurrencyRead(row.total, row, await baseCurrencyRun(tx, spaceId));
      };
      const gap = { reason: "missing_rate", detail: expect.any(String) } as const;
      expect(await spendIn("GBP")).toEqual({
        state: "partial",
        data: -300,
        reason: "missing_rate",
        detail: "Transactions with no amount in the Base currency: 2",
      });
      expect(await spendIn("EUR")).toEqual({ state: "partial", data: -1199, ...gap });
      expect(await spendIn("USD")).toEqual({ state: "not_available", ...gap });

      await insertRun(tx, spaceId, { to: "EUR", status: "running", minutesAgo: 1 });
      expect(await spendIn("GBP")).toMatchObject({
        state: "partial",
        detail: "The Base currency is being changed to EUR",
      });
    });
  });

  test("is ready when it leaves out no row, and names the change that failed when it does", () => {
    const failed = { id: "r", to: "EUR", status: "failed", startedAt: "2026-10-30" } as const;
    expect(baseCurrencyRead(-5, { counted: 1, leftOut: 0 }, failed)).toEqual({
      state: "ready",
      data: -5,
    });
    expect(baseCurrencyRead(-5, { counted: 1, leftOut: 1 }, failed)).toEqual({
      state: "partial",
      data: -5,
      reason: "missing_rate",
      detail: "The last change of the Base currency to EUR failed",
    });
  });
});

const NO_RATE = { state: "not_available", reason: "missing_rate" } as const;

async function withMoneyFixtureRates(run: (tx: Transaction) => Promise<void>): Promise<void> {
  await stores.withRolledBack(async (tx) => {
    await tx.execute(sql`delete from public.fx_rates`);
    await tx.execute(sql`insert into public.fx_rates (date, base, quote, rate, provider) values
      ('2026-10-29', 'EUR', 'GBP', 0.855, 'ecb'),
      ('2026-10-29', 'EUR', 'JPY', 162.8775, 'ecb'),
      ('2026-10-30', 'EUR', 'GBP', 0.855, 'ecb'),
      ('2026-10-30', 'EUR', 'JPY', 171, 'ecb'),
      ('2026-10-30', 'EUR', 'USD', 1.0891719745, 'ecb')`);
    await run(tx);
  });
}

describe("[control:B12-S4-RATE] rateOn (I10, B12 Contracts › Read contracts)", () => {
  test("is ready with the rate string and the date of its row, also for a later day", async () => {
    await withMoneyFixtureRates(async (tx) => {
      const ready = {
        state: "ready",
        data: { rate: "0.0050000000", rateDate: "2026-10-30" },
      } as const;
      expect(await rateOn(tx, { base: "JPY", quote: "GBP", date: "2026-10-30" })).toEqual(ready);
      expect(await rateOn(tx, { base: "JPY", quote: "GBP", date: "2026-11-15" })).toEqual(ready);
    });
  });

  test.each([
    ["a day before the first row", "EUR", "GBP", "2026-10-28"],
    ["a currency with no row on the day", "USD", "GBP", "2026-10-29"],
    ["a currency with no series", "BHD", "GBP", "2026-10-30"],
    ["XXX into itself", "XXX", "XXX", "2026-10-30"],
  ])("I10_missing_rate_blocks: has no figure for %s", async (_name, base, quote, date) => {
    await withMoneyFixtureRates(async (tx) => {
      expect(await rateOn(tx, { base, quote, date })).toEqual(NO_RATE);
    });
  });
});

describe("[control:B12-S4-CONVERT] convertOn (I10, B12 Contracts › Read contracts)", () => {
  test.each([
    [3, "JPY", "GBP", "2026-10-30", 2, "0.0050000000"],
    [-3, "JPY", "GBP", "2026-10-30", -2, "0.0050000000"],
    [300, "GBP", "JPY", "2026-10-29", 572, "190.5000000000"],
    [100, "EUR", "GBP", "2026-10-30", 86, "0.8550000000"],
    [300, "USD", "GBP", "2026-10-30", 236, "0.7850000000"],
  ])("%d %s in %s on %s is %d", async (amountMinor, currency, to, date, convertedMinor, rate) => {
    await withMoneyFixtureRates(async (tx) => {
      expect(await convertOn(tx, { amountMinor, currency, to, date })).toEqual({
        state: "ready",
        data: { amountMinor: convertedMinor, currency: to, rate, rateDate: date },
      });
    });
  });

  test("gives the date of the last earlier row for a later day", async () => {
    await withMoneyFixtureRates(async (tx) => {
      const amount = { amountMinor: 100, currency: "EUR", to: "GBP", date: "2026-11-15" };
      expect(await convertOn(tx, amount)).toEqual({
        state: "ready",
        data: { amountMinor: 86, currency: "GBP", rate: "0.8550000000", rateDate: "2026-10-30" },
      });
    });
  });

  test("gives the same amount at rate 1 for a currency into itself, with no stored rate", async () => {
    await stores.withRolledBack(async (tx) => {
      await tx.execute(sql`delete from public.fx_rates`);
      const amount = { amountMinor: -1234, currency: "BHD", to: "BHD", date: "2026-10-30" };
      expect(await convertOn(tx, amount)).toEqual({
        state: "ready",
        data: {
          amountMinor: -1234,
          currency: "BHD",
          rate: "1.0000000000",
          rateDate: "2026-10-30",
        },
      });
    });
  });

  test.each([
    ["no row on the day", 300, "USD", "GBP", "2026-10-29"],
    ["no series", 300, "BHD", "GBP", "2026-10-30"],
    ["XXX into itself", 300, "XXX", "XXX", "2026-10-30"],
    ["an amount of 0 with no rate", 0, "USD", "GBP", "2026-10-29"],
  ])(
    "I10_missing_rate_blocks: never answers 1:1 for %s",
    async (_name, amountMinor, currency, to, date) => {
      await withMoneyFixtureRates(async (tx) => {
        expect(await convertOn(tx, { amountMinor, currency, to, date })).toEqual(NO_RATE);
      });
    },
  );

  test("throws a MoneyError when the converted amount is no safe integer", async () => {
    await withMoneyFixtureRates(async (tx) => {
      const amount = { currency: "GBP", to: "JPY", date: "2026-10-29" };
      const tooLarge = convertOn(tx, { ...amount, amountMinor: Number.MAX_SAFE_INTEGER });
      const error = await tooLarge.catch((thrown: unknown) => thrown);
      expect(error).toBeInstanceOf(MoneyError);
      expect(error).toMatchObject({ code: "out_of_range" });
    });
  });
});
