import { and, asc, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";

import {
  accountBalancesDaily as daily,
  reconciliations,
  transactions as t,
  valuations,
} from "../schema";
import type { AccountRow } from "./accounts";
import { REPORTED_SOURCES } from "./balances";
import type { Db } from "./db";
import { visibleTransactionsWhere } from "./transactions";

export async function reconciliationBy(
  db: Db,
  spaceId: string,
  key: { id: string } | { requestKey: string },
) {
  const [row] = await db
    .select()
    .from(reconciliations)
    .where(
      and(
        eq(reconciliations.spaceId, spaceId),
        "id" in key
          ? eq(reconciliations.id, key.id)
          : eq(reconciliations.requestKey, key.requestKey),
      ),
    );
  return row;
}

export async function statementSnapshot(
  db: Db,
  { id, spaceId, historyCompleteFrom }: AccountRow,
  end: string,
) {
  const anchors = await db
    .select({ date: valuations.date, amountMinor: valuations.valueMinor })
    .from(valuations)
    .where(
      and(eq(valuations.spaceId, spaceId), eq(valuations.accountId, id), lte(valuations.date, end)),
    )
    .orderBy(asc(valuations.date))
    .for("share");
  const reported = await db
    .select({ date: daily.date, amountMinor: daily.balanceMinor })
    .from(daily)
    .where(
      and(
        eq(daily.spaceId, spaceId),
        eq(daily.accountId, id),
        inArray(daily.source, [...REPORTED_SOURCES]),
        lte(daily.date, end),
      ),
    )
    .orderBy(asc(daily.date))
    .for("share");
  const rows = await db
    .select({
      id: t.id,
      date: t.effectiveDate,
      amountMinor: t.amountMinor,
      status: t.status,
    })
    .from(t)
    .where(
      and(
        eq(t.spaceId, spaceId),
        eq(t.accountId, id),
        visibleTransactionsWhere(),
        eq(t.synthetic, false),
        inArray(t.status, ["posted", "needs_review"]),
        historyCompleteFrom ? gte(t.effectiveDate, historyCompleteFrom) : undefined,
        lte(t.effectiveDate, end),
      ),
    )
    .orderBy(asc(t.id))
    .for("update");
  return { anchors, reported, rows };
}

export async function saveReconciliation(
  db: Db,
  values: typeof reconciliations.$inferInsert,
  covered: string[],
) {
  const [row] = await db
    .insert(reconciliations)
    .values(values)
    .onConflictDoNothing({ target: [reconciliations.spaceId, reconciliations.requestKey] })
    .returning();
  if (row?.status === "agreed" && covered.length) {
    await db
      .update(t)
      .set({ reconciledAt: sql`now()` })
      .where(
        and(
          eq(t.spaceId, row.spaceId),
          eq(t.accountId, row.accountId),
          isNull(t.reconciledAt),
          sql`${t.id} = any(${sql.param(covered)}::uuid[])`,
        ),
      );
  }
  return row;
}
