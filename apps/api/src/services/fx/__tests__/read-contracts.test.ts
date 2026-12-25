import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { baseCurrencyRuns, transactions } from "@sumdoor/db";
import { STALE_RUN_MINUTES } from "@sumdoor/db/queries/base_currency_runs";
import { snapshotCountsIn } from "@sumdoor/db/queries/base_currency_snapshots";
import { TRANSACTION_FX_SNAPSHOT_COLUMNS } from "@sumdoor/db/queries/transactions";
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
import { baseCurrencyRead, baseCurrencyRun, baseCurrencySwitchCounts } from "../read-contracts";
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
