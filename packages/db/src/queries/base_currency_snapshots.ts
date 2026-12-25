import { and, arrayOverlaps, asc, eq, gt, not, type SQL, sql } from "drizzle-orm";

import { transactions } from "../schema";
import type { Db } from "./db";
import { TRANSACTION_FX_SNAPSHOT_COLUMNS } from "./transactions";

/** True for a Transaction whose snapshot counts in an aggregate in `baseCurrency`, false for each other one (I10, ADR 0012 D2). */
export function snapshotCountsIn(baseCurrency: string): SQL<boolean> {
  return sql<boolean>`${transactions.baseCurrency} is not distinct from ${baseCurrency}`;
}

const snapshotIsLocked = arrayOverlaps(transactions.lockedFields, [
  ...TRANSACTION_FX_SNAPSHOT_COLUMNS,
]);

export type SnapshotRowCounts = {
  readonly rowsToSnapshot: number;
  readonly rowsLocked: number;
};

/** Counts the Transactions of a Space, hidden or not, by a lock on one of the four snapshot columns (I5). */
export async function countSnapshotRows(db: Db, spaceId: string): Promise<SnapshotRowCounts> {
  const [row] = await db
    .select({
      rowsToSnapshot: sql<number>`count(*) filter (where ${not(snapshotIsLocked)})::int`,
      rowsLocked: sql<number>`count(*) filter (where ${snapshotIsLocked})::int`,
    })
    .from(transactions)
    .where(eq(transactions.spaceId, spaceId));
  return row ?? { rowsToSnapshot: 0, rowsLocked: 0 };
}

/** Lists, in id order, each Transaction of a Space whose snapshot a lock of the User keeps (I5). */
export async function lockedSnapshotIds(db: Db, spaceId: string): Promise<readonly string[]> {
  const rows = await db
    .select({ id: transactions.id })
    .from(transactions)
    .where(and(eq(transactions.spaceId, spaceId), snapshotIsLocked))
    .orderBy(asc(transactions.id));
  return rows.map((row) => row.id);
}

/** Lists each Account of a Space that holds a Transaction, hidden or not. */
export async function accountIdsWithTransactions(
  db: Db,
  spaceId: string,
): Promise<readonly string[]> {
  const rows = await db
    .selectDistinct({ accountId: transactions.accountId })
    .from(transactions)
    .where(eq(transactions.spaceId, spaceId))
    .orderBy(asc(transactions.accountId));
  return rows.map((row) => row.accountId);
}

/** Lists, in id order and with no lock, the next Transactions of one Account, hidden or not. */
export async function transactionIdsAfter(
  db: Db,
  page: {
    readonly spaceId: string;
    readonly accountId: string;
    readonly after: string | null;
    readonly limit: number;
  },
): Promise<readonly string[]> {
  const rows = await db
    .select({ id: transactions.id })
    .from(transactions)
    .where(
      and(
        eq(transactions.spaceId, page.spaceId),
        eq(transactions.accountId, page.accountId),
        page.after === null ? undefined : gt(transactions.id, page.after),
      ),
    )
    .orderBy(asc(transactions.id))
    .limit(page.limit);
  return rows.map((row) => row.id);
}

/** Lists, in id order, each unlocked Transaction of a Space with no snapshot in `baseCurrency` (ADR 0012 D2). */
export async function unlockedIdsOutside(
  db: Db,
  spaceId: string,
  baseCurrency: string,
): Promise<readonly string[]> {
  const rows = await db
    .select({ id: transactions.id })
    .from(transactions)
    .where(
      and(
        eq(transactions.spaceId, spaceId),
        not(snapshotIsLocked),
        not(snapshotCountsIn(baseCurrency)),
      ),
    )
    .orderBy(asc(transactions.id));
  return rows.map((row) => row.id);
}
