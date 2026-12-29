import { and, between, eq, sql } from "drizzle-orm";

import { rollupsMonthly as monthly } from "../schema";
import { MinorUnitsError, minorUnitsFromDriver } from "../types";
import type { Db } from "./db";

export type MonthlyRow = typeof monthly.$inferSelect;

export function rollupMinorUnits(value: bigint) {
  try {
    return minorUnitsFromDriver(value);
  } catch (error) {
    if (!(error instanceof MinorUnitsError)) throw error;
    throw Object.assign(new RangeError("Monthly amount is outside the safe integer range"), {
      code: "out_of_range",
    });
  }
}

export async function lockRollups(db: Db, spaceId: string) {
  await db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`analytics.rollup:${spaceId}`}, 0))`,
  );
}

export function listRollups(
  db: Db,
  spaceId: string,
  filter: {
    fromMonth?: string;
    toMonth?: string;
    basis?: MonthlyRow["basis"];
    currency?: string;
  } = {},
) {
  const { fromMonth, toMonth, basis, currency } = filter;
  return db
    .select()
    .from(monthly)
    .where(
      and(
        eq(monthly.spaceId, spaceId),
        fromMonth && toMonth ? between(monthly.month, fromMonth, toMonth) : undefined,
        basis && eq(monthly.basis, basis),
        currency ? eq(monthly.currency, currency) : undefined,
      ),
    );
}

export async function replaceMonth(db: Db, spaceId: string, month: string, rows: MonthlyRow[]) {
  await db.delete(monthly).where(and(eq(monthly.spaceId, spaceId), eq(monthly.month, month)));
  // Each group binds twelve parameters. Keep every statement below the protocol maximum.
  for (let start = 0; start < rows.length; start += 5000)
    await db.insert(monthly).values(rows.slice(start, start + 5000));
}
