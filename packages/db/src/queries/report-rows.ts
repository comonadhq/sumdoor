import { and, asc, between, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";

import { accounts, transactions, transfers } from "../schema";
import { MinorUnitsError, minorUnitsFromDriver } from "../types";
import type { Db } from "./db";
import { transferPairs, transferRows } from "./transfers";

class ReportRangeError extends RangeError {
  readonly code = "out_of_range";
}

export function reportMinorUnits(value: unknown) {
  try {
    return minorUnitsFromDriver(value);
  } catch (error) {
    if (!(error instanceof MinorUnitsError)) throw error;
    throw new ReportRangeError("report amount is outside the safe integer range");
  }
}

export async function cardPaymentsForRefunds(
  db: Db,
  spaceId: string,
  purchasedFrom: ReadonlyMap<string, string>,
  to: string,
) {
  if (!purchasedFrom.size) return [];
  const cards = [...purchasedFrom].map(([id, date]) => sql`(${id}::uuid, ${date}::date)`);
  return transferPairs(
    db,
    spaceId,
    and(
      eq(transfers.kind, "cc_payment"),
      sql`exists (
        select 1 from public.transactions payer
        join public.transactions card on card.space_id = payer.space_id
        join (values ${sql.join(cards, sql`, `)}) as refunded(account_id, purchased_from)
          on refunded.account_id = card.account_id
        where payer.space_id = ${spaceId}
          and payer.id = ${transfers.outflowTxnId} and card.id = ${transfers.inflowTxnId}
          and payer.effective_date between refunded.purchased_from and ${to}::date
      )`,
    ),
  );
}

export async function reportFacts(
  db: Db,
  spaceId: string,
  { from, to, basis }: { from: string; to: string; basis: "accrual" | "cash" },
  baseCurrency: string,
) {
  const guard = { baseCurrency };
  const period = await transferRows(
    db,
    spaceId,
    between(transactions.effectiveDate, from, to),
    guard,
  );
  const selected = period.filter((row) => row.status !== "excluded");
  if (!selected.length) return null;
  const selectedIds = new Set(selected.map((row) => row.id));
  const pairIds = selected.flatMap((row) => row.transferId ?? []);
  const pairs = await transferPairs(db, spaceId, inArray(transfers.id, pairIds));
  const otherIds = pairs
    .flatMap((pair) => [pair.outflowTxnId, pair.inflowTxnId, ...pair.feeTxnIds])
    .filter((id) => !selectedIds.has(id));
  const cardPayments = pairs
    .filter((pair) => pair.kind === "cc_payment")
    .map((pair) => pair.inflowTxnId);
  const priorPurchases =
    basis === "cash" && cardPayments.length
      ? and(
          inArray(
            transactions.accountId,
            db
              .select({ id: transactions.accountId })
              .from(transactions)
              .where(
                and(eq(transactions.spaceId, spaceId), inArray(transactions.id, cardPayments)),
              ),
          ),
          isNull(transactions.transferId),
          lt(transactions.effectiveDate, from),
        )
      : undefined;
  const extra =
    otherIds.length || priorPurchases
      ? await transferRows(
          db,
          spaceId,
          or(inArray(transactions.id, otherIds), priorPurchases) ?? sql`false`,
          guard,
        )
      : [];
  const all = new Map([...selected, ...extra].map((row) => [row.id, row]));
  const starts = await db
    .select({ id: accounts.id, start: accounts.historyCompleteFrom })
    .from(accounts)
    .where(eq(accounts.spaceId, spaceId))
    .orderBy(asc(accounts.id));
  return { all, selectedIds, pairs, starts };
}
