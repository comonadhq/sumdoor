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

export async function statementBalances(db: Db, { id, spaceId }: AccountRow) {
  const anchors = await db
    .select({ date: valuations.date, amountMinor: valuations.valueMinor })
    .from(valuations)
    .where(and(eq(valuations.spaceId, spaceId), eq(valuations.accountId, id)))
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
      ),
    )
    .orderBy(asc(daily.date))
    .for("share");
  return { anchors, reported };
}

function statementScope(spaceId: string, accountId: string, start: string | null, end: string) {
  return and(
    eq(t.spaceId, spaceId),
    eq(t.accountId, accountId),
    visibleTransactionsWhere(),
    eq(t.synthetic, false),
    start ? gte(t.effectiveDate, start) : undefined,
    lte(t.effectiveDate, end),
  );
}

export async function statementTransactions(
  db: Db,
  { id, spaceId, historyCompleteFrom }: AccountRow,
  end: string,
) {
  return db
    .select({
      id: t.id,
      date: t.effectiveDate,
      amountMinor: t.amountMinor,
      status: t.status,
    })
    .from(t)
    .where(
      and(
        statementScope(spaceId, id, historyCompleteFrom, end),
        inArray(t.status, ["posted", "needs_review"]),
      ),
    )
    .orderBy(asc(t.id))
    .for("update");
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
          statementScope(row.spaceId, row.accountId, row.completeFrom, row.statementDate),
          eq(t.status, "posted"),
          isNull(t.reconciledAt),
          sql`${t.id} = any(${sql.param(covered)}::uuid[])`,
        ),
      );
  }
  return row;
}
