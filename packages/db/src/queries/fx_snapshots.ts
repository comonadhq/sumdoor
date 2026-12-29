import { and, asc, eq, inArray, isNotNull, isNull } from "drizzle-orm";

import { currencies, transactions } from "../schema";
import type { Db } from "./db";

const lacksSnapshot = and(
  isNull(transactions.baseAmountMinor),
  isNotNull(transactions.amountMinor),
);

/** Lists each Space that holds a Transaction, hidden or not, with no FX snapshot (I10). Its caller reads all Spaces. */
export async function spacesWithAbsentSnapshots(db: Db): Promise<readonly string[]> {
  const rows = await db
    .selectDistinct({ spaceId: transactions.spaceId })
    .from(transactions)
    .where(lacksSnapshot)
    .orderBy(asc(transactions.spaceId));
  return rows.map((row) => row.spaceId);
}

/** Lists, in id order and with no lock, the Transactions of a Space, hidden or not, that have no FX snapshot (I10). */
export async function absentSnapshotIds(db: Db, spaceId: string): Promise<readonly string[]> {
  const rows = await db
    .select({ id: transactions.id })
    .from(transactions)
    .where(and(eq(transactions.spaceId, spaceId), lacksSnapshot))
    .orderBy(asc(transactions.id));
  return rows.map((row) => row.id);
}

/** Locks Transactions of a Space, hidden or not, in id order, then reads the inputs of their FX snapshot (I10). */
export async function lockSnapshotInputs(db: Db, spaceId: string, ids: readonly string[]) {
  return db
    .select({
      id: transactions.id,
      amountMinor: transactions.amountMinor,
      kind: transactions.kind,
      merchantId: transactions.merchantId,
      effectiveDate: transactions.effectiveDate,
      fxRateDate: transactions.fxRateDate,
      currency: transactions.currency,
      authorizedDate: transactions.authorizedDate,
      bookedDate: transactions.bookedDate,
      baseAmountMinor: transactions.baseAmountMinor,
      lockedFields: transactions.lockedFields,
    })
    .from(transactions)
    .where(and(eq(transactions.spaceId, spaceId), inArray(transactions.id, [...ids])))
    .orderBy(asc(transactions.id))
    .for("update");
}

/** Reads the exponent of each code that `currencies` holds (ADR 0003 D1). */
export async function currencyExponents(
  db: Db,
  codes: ReadonlySet<string>,
): Promise<ReadonlyMap<string, number>> {
  const rows = await db
    .select({ code: currencies.code, exponent: currencies.exponent })
    .from(currencies)
    .where(inArray(currencies.code, [...codes]));
  return new Map(rows.map((row) => [row.code, row.exponent]));
}
