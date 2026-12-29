import { REFUND_WINDOW_DAYS } from "@sumdoor/categories";
import type { Db } from "@sumdoor/db/queries/db";
import { type Leg, transferRows } from "@sumdoor/db/queries/transfers";
import { transactions as t } from "@sumdoor/db/schema";
import { PURCHASE_WINDOW_DAYS, refundHistory } from "@sumdoor/ledger/refunds";
import { and, eq, gt, inArray, isNull, lt, sql } from "drizzle-orm";

type Target = Pick<
  Leg,
  "id" | "merchantId" | "effectiveDate" | "currency" | "amountMinor" | "kind"
>;

function range(rows: readonly Target[]) {
  const dates = rows.map((row) => row.effectiveDate).sort();
  return {
    merchants: [...new Set(rows.flatMap((row) => row.merchantId ?? []))],
    from: dates[0],
    to: dates.at(-1),
  };
}

export async function historyFor(db: Db, spaceId: string, targets: readonly Target[]) {
  const { merchants, from, to } = range(
    targets.filter((row) => row.amountMinor !== null && row.amountMinor > 0),
  );
  const grouped = new Map<string, Leg[]>();
  if (merchants.length && from && to) {
    const rows = await transferRows(
      db,
      spaceId,
      and(
        inArray(t.merchantId, merchants),
        lt(t.amountMinor, 0),
        eq(t.kind, "standard"),
        isNull(t.transferId),
        sql`${t.effectiveDate} between ${from}::date - ${REFUND_WINDOW_DAYS}::int and ${to}::date`,
      ) ?? sql`false`,
    );
    for (const row of rows) {
      if (!row.merchantId) continue;
      const list = grouped.get(row.merchantId) ?? [];
      list.push(row);
      grouped.set(row.merchantId, list);
    }
  }
  return (row: Target) =>
    refundHistory({ ...row, spaceId }, grouped.get(row.merchantId ?? "") ?? []);
}

export async function purchasesFor(db: Db, spaceId: string, targets: readonly Target[]) {
  const credits = targets.filter((row) => row.kind === "refund" && row.merchantId !== null);
  const history = await historyFor(db, spaceId, credits);
  const purchases = new Map<string, Leg>();
  for (const row of credits) {
    const { purchase } = history(row);
    if (purchase) purchases.set(row.id, purchase);
  }
  return purchases;
}

export async function creditsAfter(
  db: Db,
  spaceId: string,
  targets: readonly Target[],
  mode: "classify" | "match",
) {
  const { merchants, from, to } = range(
    targets.filter((row) => row.amountMinor !== null && row.amountMinor < 0),
  );
  if (!merchants.length || !from || !to) return [];
  const days = mode === "match" ? PURCHASE_WINDOW_DAYS : REFUND_WINDOW_DAYS;
  return transferRows(
    db,
    spaceId,
    and(
      inArray(t.merchantId, merchants),
      gt(t.amountMinor, 0),
      mode === "match" ? eq(t.kind, "refund") : inArray(t.kind, ["standard", "refund"]),
      sql`${t.effectiveDate} between ${from}::date and ${to}::date + ${days}::int`,
    ) ?? sql`false`,
  );
}
