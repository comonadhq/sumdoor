import { and, desc, eq, gt, ne, sql } from "drizzle-orm";

import { transactions, valuations } from "../schema";
import type { Db } from "./db";
import { visibleTransactionsWhere } from "./transactions";

export type ValuationRow = typeof valuations.$inferSelect;

const ofAccount = (spaceId: string, accountId: string) =>
  and(eq(valuations.spaceId, spaceId), eq(valuations.accountId, accountId));

const ofDay = (spaceId: string, accountId: string, date: string) =>
  and(ofAccount(spaceId, accountId), eq(valuations.date, date));

/** Lists every Valuation of one Account, latest date first. */
export async function listValuations(
  db: Db,
  spaceId: string,
  accountId: string,
): Promise<readonly ValuationRow[]> {
  return db
    .select()
    .from(valuations)
    .where(ofAccount(spaceId, accountId))
    .orderBy(desc(valuations.date));
}

/** Reads the Valuation of one Account on one day. */
export async function getValuation(
  db: Db,
  spaceId: string,
  accountId: string,
  date: string,
): Promise<ValuationRow | null> {
  const [row] = await db
    .select()
    .from(valuations)
    .where(ofDay(spaceId, accountId, date));
  return row ?? null;
}

export async function lockValuation(db: Db, spaceId: string, accountId: string, date: string) {
  const [row] = await db
    .select()
    .from(valuations)
    .where(ofDay(spaceId, accountId, date))
    .for("update");
  return row ?? null;
}

/** Reads the Valuation of one Account with the latest date. */
export async function getLatestValuation(
  db: Db,
  spaceId: string,
  accountId: string,
): Promise<ValuationRow | null> {
  const [row] = await db
    .select()
    .from(valuations)
    .where(ofAccount(spaceId, accountId))
    .orderBy(desc(valuations.date))
    .limit(1);
  return row ?? null;
}

/** Reports whether one Account holds a Valuation on a day other than the one given. */
export async function hasValuationOnAnotherDay(
  db: Db,
  spaceId: string,
  accountId: string,
  date: string,
): Promise<boolean> {
  const found = await db
    .select({ date: valuations.date })
    .from(valuations)
    .where(and(ofAccount(spaceId, accountId), ne(valuations.date, date)))
    .limit(1);
  return found.length > 0;
}

/** Stores the Valuation of one Account and day, in place of the one that stands there. */
export async function saveValuation(db: Db, valuation: ValuationRow): Promise<void> {
  const { valueMinor, kind, note } = valuation;
  await db
    .insert(valuations)
    .values(valuation)
    .onConflictDoUpdate({
      target: [valuations.spaceId, valuations.accountId, valuations.date],
      set: { valueMinor, kind, note },
    });
}

/** Deletes the Valuation of one Account and day. */
export async function deleteValuation(
  db: Db,
  spaceId: string,
  accountId: string,
  date: string,
): Promise<void> {
  await db.delete(valuations).where(ofDay(spaceId, accountId, date));
}

/** Reports whether a posted Transaction that the hiding rule keeps moves the Account after a day (I7). */
export async function hasFlowAfter(
  db: Db,
  spaceId: string,
  accountId: string,
  date: string,
): Promise<boolean> {
  const found = await db
    .select({ one: sql`1` })
    .from(transactions)
    .where(
      and(
        eq(transactions.spaceId, spaceId),
        eq(transactions.accountId, accountId),
        eq(transactions.status, "posted"),
        gt(transactions.effectiveDate, date),
        visibleTransactionsWhere(),
      ),
    )
    .limit(1);
  return found.length > 0;
}
