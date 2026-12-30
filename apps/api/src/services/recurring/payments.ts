import type { Db } from "@sumdoor/db/queries/db";
import { billOccurrences as bills, type recurringSeries } from "@sumdoor/db/schema";
import { minorUnitsFromDriver } from "@sumdoor/db/types";
import { type HistoryRow, nextDueDate, paymentDates, paymentStatus } from "@sumdoor/recurring";
import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { z } from "zod";

import type { DomainEvent } from "../emission";
import { postedPayment, type RecurringMember } from "../ledger/read-contracts";
import { calendarSeries } from "./read-contracts";
import { withRecurringWrite } from "./write";

type Bill = typeof bills.$inferSelect;
type Payment = NonNullable<Awaited<ReturnType<typeof postedPayment>>>;

async function linkPayment(db: Db, bill: Bill, payment: Payment, tolerancePct: number) {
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
  return linked;
}

export async function settlePayment(
  db: Db,
  bill: Bill,
  payment: Payment,
  tolerancePct: number,
): Promise<DomainEvent | null> {
  if (!(await linkPayment(db, bill, payment, tolerancePct))) return null;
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

const paymentRule = z.object({ day_window: z.int().nonnegative() });

export async function reconcileSeriesPayments(
  db: Db,
  spaceId: string,
  asOf: string,
  changes: readonly {
    previous: typeof recurringSeries.$inferSelect;
    memberTransactionIds: string[];
    lastSeen: string | null;
  }[],
  canonical: ReadonlyMap<string, RecurringMember>,
) {
  const bySeries = new Map(changes.map((change) => [change.previous.id, change]));
  const rows = await db
    .select()
    .from(bills)
    .where(and(eq(bills.spaceId, spaceId), inArray(bills.seriesId, [...bySeries.keys()])))
    .orderBy(bills.seriesId, bills.expectedDate)
    .for("update");
  const outstanding = new Map<string, Bill[]>();
  const reopened = new Map<string, string>();
  const linked = new Set<string>();
  for (const bill of rows) {
    if (!bill.seriesId) continue;
    const change = bySeries.get(bill.seriesId);
    if (!change) continue;
    let candidate = bill;
    if (bill.transactionId) {
      const current = canonical.get(bill.transactionId);
      const transactionId =
        current && change.memberTransactionIds.includes(current.id) ? current.id : null;
      if (transactionId) linked.add(transactionId);
      if (transactionId === bill.transactionId) continue;
      const status = transactionId
        ? bill.status
        : bill.expectedDate < asOf
          ? "overdue"
          : "expected";
      await db
        .update(bills)
        .set({ transactionId, status })
        .where(
          and(
            eq(bills.spaceId, spaceId),
            eq(bills.id, bill.id),
            eq(bills.transactionId, bill.transactionId),
          ),
        );
      if (transactionId) continue;
      if (change.lastSeen && bill.expectedDate > change.lastSeen && !reopened.has(bill.seriesId))
        reopened.set(bill.seriesId, bill.expectedDate);
      candidate = { ...bill, transactionId, status };
    } else if (bill.status !== "expected" && bill.status !== "overdue" && bill.status !== "missed")
      continue;
    const open = outstanding.get(bill.seriesId) ?? [];
    open.push(candidate);
    outstanding.set(bill.seriesId, open);
  }
  for (const { previous, memberTransactionIds } of changes) {
    const open = outstanding.get(previous.id);
    const first = open?.[0];
    if (!open || !first) continue;
    const restored = [];
    for (const id of memberTransactionIds) {
      if (previous.memberTransactionIds.includes(id) || linked.has(id)) continue;
      const payment = await postedPayment(db, spaceId, id);
      if (payment) restored.push(payment);
    }
    const rule = { ...calendarSeries(previous), nextExpected: first.expectedDate };
    const { day_window } = paymentRule.parse(previous.matchRule);
    for (const { dueDate, payment } of paymentDates(rule, restored, day_window)) {
      const bill = open.find((b) => b.expectedDate === dueDate);
      if (bill) await linkPayment(db, bill, payment, previous.expectedTolerancePct);
    }
  }
  return reopened;
}
