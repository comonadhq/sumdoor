import type { Db } from "@sumdoor/db/queries/db";
import { billOccurrences as bills, type recurringSeries } from "@sumdoor/db/schema";
import { minorUnitsFromDriver } from "@sumdoor/db/types";
import { type HistoryRow, nextDueDate, paymentDates, paymentStatus } from "@sumdoor/recurring";
import { and, eq, inArray, isNull, or } from "drizzle-orm";

import type { DomainEvent } from "../emission";
import { calendarSeries } from "./read-contracts";
import { withRecurringWrite } from "./write";

type Bill = typeof bills.$inferSelect;

export async function settlePayment(
  db: Db,
  bill: Bill,
  payment: { id: string; amountMinor: bigint; effectiveDate: string; currency: string },
  tolerancePct: number,
): Promise<DomainEvent | null> {
  if (bill.transactionId === payment.id || bill.status === "skipped") return null;
  const amount = bill.overrideAmountMinor ?? bill.expectedMinor;
  const status = paymentStatus(
    {
      expectedMinor: amount === null ? null : BigInt(amount),
      dueDate: bill.expectedDate,
      currency: bill.currency,
      tolerancePct,
    },
    payment,
  );
  const [linked] = await db
    .update(bills)
    .set({ transactionId: payment.id, status })
    .where(
      and(
        eq(bills.spaceId, bill.spaceId),
        eq(bills.id, bill.id),
        eq(bills.status, bill.status),
        bill.transactionId && bill.source === "invoice"
          ? eq(bills.transactionId, bill.transactionId)
          : isNull(bills.transactionId),
      ),
    )
    .returning({ id: bills.id });
  if (!linked) return null;
  return {
    event: "bill.paid",
    keyParts: [bill.id],
    payload: {
      occurrenceId: bill.id,
      transactionId: payment.id,
      ...(bill.seriesId && { seriesId: bill.seriesId }),
      ...(bill.inboxItemId && { inboxItemId: bill.inboxItemId }),
    },
  };
}

export function initialSchedule(
  saved: typeof recurringSeries.$inferSelect,
  history: ReadonlyMap<string, HistoryRow>,
) {
  const memberTransactionIds = saved.memberTransactionIds.slice(0, -1);
  const id = memberTransactionIds.at(-1);
  const prior = id && history.get(id);
  if (!prior || prior.amountMinor === null) return;
  const lastSeen = prior.authorizedDate ?? prior.bookedDate;
  if (!lastSeen) return;
  const rule = calendarSeries(saved);
  return {
    ...rule,
    memberTransactionIds,
    lastSeen,
    nextExpected: nextDueDate(rule, lastSeen),
    expectedMinor: -prior.amountMinor,
  };
}

export async function settleSeries(
  db: Db,
  previous: ReturnType<typeof calendarSeries>,
  memberIds: readonly string[],
  history: ReadonlyMap<string, HistoryRow>,
  dayWindow: number,
) {
  const { spaceId, id, targetAccountId, cadence, lastSeen } = previous;
  const known = new Set(previous.memberTransactionIds);
  const payments = memberIds.flatMap((member) => {
    const row = history.get(member);
    if (!row || known.has(member) || row.amountMinor === null || row.amountMinor >= 0n) return [];
    const effectiveDate = row.authorizedDate ?? row.bookedDate;
    return effectiveDate && (!lastSeen || effectiveDate > lastSeen)
      ? [{ id: member, amountMinor: row.amountMinor, effectiveDate, currency: row.currency }]
      : [];
  });
  if (!payments.length) return [];
  const matches = paymentDates(previous, payments, dayWindow);
  return withRecurringWrite(db, spaceId, async (write) => {
    const events: DomainEvent[] = [];
    for (const { dueDate, payment } of matches) {
      await write
        .insert(bills)
        .values({
          spaceId,
          source: "series",
          seriesId: id,
          expectedDate: dueDate,
          expectedMinor: minorUnitsFromDriver(previous.expectedMinor),
          currency: previous.currency,
          targetAccountId,
          cadence: targetAccountId ? cadence : null,
        })
        .onConflictDoNothing();
      const [bill] = await write
        .select()
        .from(bills)
        .where(
          and(
            eq(bills.spaceId, spaceId),
            eq(bills.expectedDate, dueDate),
            inArray(bills.status, ["expected", "overdue", "missed"]),
            isNull(bills.transactionId),
            or(
              eq(bills.seriesId, id),
              targetAccountId
                ? and(eq(bills.targetAccountId, targetAccountId), eq(bills.cadence, cadence))
                : undefined,
            ),
          ),
        )
        .for("update");
      if (!bill) continue;
      const event = await settlePayment(write, bill, payment, previous.expectedTolerancePct);
      if (event) events.push(event);
    }
    return events;
  });
}
