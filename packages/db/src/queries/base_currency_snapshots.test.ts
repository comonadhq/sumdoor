import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { eq, not, sql } from "drizzle-orm";

import { transactions } from "../schema";
import { inRole, openRoleTestDb, type RoleTestDb, type SeededPersonas } from "../test/roles";
import { createAccount } from "./accounts";
import {
  accountIdsWithTransactions,
  countSnapshotRows,
  lockedSnapshotIds,
  snapshotCountsIn,
  transactionIdsAfter,
  unlockedIdsOutside,
} from "./base_currency_snapshots";
import type { Db } from "./db";
import { TRANSACTION_FX_SNAPSHOT_COLUMNS } from "./transactions";

let helper: RoleTestDb;
let personas: SeededPersonas;

beforeAll(async () => {
  helper = await openRoleTestDb();
  personas = await helper.seededPersonas();
});

afterAll(async () => {
  await helper?.close();
});

const inCurrency = (baseCurrency: string, baseAmountMinor: number) => ({
  baseAmountMinor,
  baseCurrency,
  fxRate: "0.8400000000",
  fxRateDate: "2026-04-01",
});

type Fixture = { readonly spaceId: string; readonly accountId: string; readonly ids: string[] };

async function withRows(
  rows: ReadonlyArray<Partial<typeof transactions.$inferInsert>>,
  work: (tx: Db, fixture: Fixture) => Promise<void>,
): Promise<void> {
  await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
    const { spaceId } = personas.admin;
    const before = await countSnapshotRows(tx, spaceId);
    expect(before).toEqual({ rowsToSnapshot: 0, rowsLocked: 0 });
    const { account } = await createAccount(tx, spaceId, {
      name: "Base currency reads",
      kind: "checking",
      classification: "asset",
      currency: "EUR",
    });
    const base = { spaceId, accountId: account.id, currency: "EUR", bookedDate: "2026-04-01" };
    const inserted = await tx
      .insert(transactions)
      .values(
        rows.map((row) => ({ ...base, amountMinor: -500, status: "posted" as const, ...row })),
      )
      .returning({ id: transactions.id });
    await work(tx, { spaceId, accountId: account.id, ids: inserted.map(({ id }) => id) });
  });
}

describe("packages/db/src/queries/base_currency_snapshots.ts", () => {
  test("I5_locked_fields_survive: a lock on each of the four snapshot columns counts and names the row, and another lock does not", async () => {
    await withRows(
      [
        ...TRANSACTION_FX_SNAPSHOT_COLUMNS.map((column) => ({ lockedFields: ["notes", column] })),
        { lockedFields: ["notes", "amount_minor"] },
        { removedAt: "2026-04-02T00:00:00Z" },
      ],
      async (tx, { spaceId, ids }) => {
        expect(TRANSACTION_FX_SNAPSHOT_COLUMNS).toHaveLength(4);
        expect(await countSnapshotRows(tx, spaceId)).toEqual({ rowsToSnapshot: 2, rowsLocked: 4 });
        expect(await lockedSnapshotIds(tx, spaceId)).toEqual(ids.slice(0, 4).sort());
      },
    );
  });

  test("lists each unlocked row with no snapshot in the currency, hidden or absent, and no other", async () => {
    await withRows(
      [
        inCurrency("GBP", -420),
        {},
        { ...inCurrency("GBP", -420), removedAt: "2026-04-02T00:00:00Z" },
        inCurrency("EUR", -500),
        { ...inCurrency("GBP", -420), lockedFields: ["fx_rate"] },
      ],
      async (tx, { spaceId, ids }) => {
        expect(await unlockedIdsOutside(tx, spaceId, "EUR")).toEqual(ids.slice(0, 3).sort());
      },
    );
  });

  test("pages the rows of one Account in id order", async () => {
    await withRows([{}, {}, { removedAt: "2026-04-02T00:00:00Z" }], async (tx, fixture) => {
      const { spaceId, accountId, ids } = fixture;
      const sorted = [...ids].sort();
      const page = (after: string | null) =>
        transactionIdsAfter(tx, { spaceId, accountId, after, limit: 2 });
      expect(await page(null)).toEqual(sorted.slice(0, 2));
      expect(await page(sorted[1] ?? null)).toEqual(sorted.slice(2));
      expect(await page(sorted[2] ?? null)).toEqual([]);
      expect(await accountIdsWithTransactions(tx, spaceId)).toEqual([accountId]);
      const otherSpace = { spaceId: personas.owner.spaceId, accountId, after: null, limit: 2 };
      expect(await transactionIdsAfter(tx, otherSpace)).toEqual([]);
    });
  });

  test("I10_missing_rate_blocks: an aggregate counts the rows in its currency only, and never adds two currencies", async () => {
    await withRows(
      [inCurrency("GBP", -420), inCurrency("GBP", -80), inCurrency("EUR", -500), {}],
      async (tx, { spaceId }) => {
        const sumIn = async (code: string) => {
          const [row] = await tx
            .select({
              total: sql<number>`sum(${transactions.baseAmountMinor}) filter (where ${snapshotCountsIn(code)})::int`,
              counted: sql<number>`count(*) filter (where ${snapshotCountsIn(code)})::int`,
              leftOut: sql<number>`count(*) filter (where ${not(snapshotCountsIn(code))})::int`,
            })
            .from(transactions)
            .where(eq(transactions.spaceId, spaceId));
          return row;
        };
        expect(await sumIn("GBP")).toEqual({ total: -500, counted: 2, leftOut: 2 });
        expect(await sumIn("EUR")).toEqual({ total: -500, counted: 1, leftOut: 3 });
      },
    );
  });

  test("as a User, counts and lists no row of another User", async () => {
    await withRows([{}, { lockedFields: ["fx_rate"] }], async (tx, { spaceId, ids }) => {
      const readAs = (userId: string) =>
        inRole(tx, { role: "authenticated", userId }, async (db) => [
          await countSnapshotRows(db, spaceId),
          await lockedSnapshotIds(db, spaceId),
        ]);
      expect(await readAs(personas.admin.userId)).toEqual([
        { rowsToSnapshot: 1, rowsLocked: 1 },
        ids.slice(1),
      ]);
      expect(await readAs(personas.other.userId)).toEqual([
        { rowsToSnapshot: 0, rowsLocked: 0 },
        [],
      ]);
    });
  });
});
