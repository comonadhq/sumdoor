import type { Db } from "@sumdoor/db/queries/db";
import { billOccurrences as bills, recurringSeries } from "@sumdoor/db/schema";
import { minorUnitsFromDriver } from "@sumdoor/db/types";
import { calendarDay } from "@sumdoor/ledger/candidates";
import { matchingKey } from "@sumdoor/merchants";
import {
  amountMargin,
  dueDates,
  type HistoryRow,
  matchDates,
  nextAfterMembers,
  nextDueDate,
  paymentDates,
  paymentStatus,
} from "@sumdoor/recurring";
import { and, eq, gte, inArray, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";

import type { DomainEvent } from "../emission";
import { canonicalRecurringMembers, type postedPayment } from "../ledger/read-contracts";
import { calendarSeries } from "./read-contracts";
import { withRecurringWrite } from "./write";

type Bill = typeof bills.$inferSelect;
type Payment = NonNullable<Awaited<ReturnType<typeof postedPayment>>>;

async function lockOtherOwners(db: Db, bill: Bill, transactionId: string) {
  await db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${bill.spaceId} || ':' || ${transactionId}, 0))`,
  );
  return db
    .select({ id: bills.id, source: bills.source, expectedDate: bills.expectedDate })
    .from(bills)
    .where(
      and(
        eq(bills.spaceId, bill.spaceId),
        eq(bills.transactionId, transactionId),
        ne(bills.id, bill.id),
      ),
    )
    .orderBy(bills.id)
    .for("update");
}

function openStatus(expectedDate: string, asOf: string) {
  return expectedDate < asOf ? "overdue" : "expected";
}

export async function reopenBill(
  db: Db,
  spaceId: string,
  bill: Pick<Bill, "id" | "expectedDate">,
  transactionId: string,
  asOf: string,
) {
  await db
    .update(bills)
    .set({ transactionId: null, status: openStatus(bill.expectedDate, asOf) })
    .where(
      and(
        eq(bills.spaceId, spaceId),
        eq(bills.id, bill.id),
        eq(bills.transactionId, transactionId),
      ),
    );
}

function settlementStatus(bill: Bill, payment: Payment, tolerancePct: number) {
  const amount = bill.overrideAmountMinor ?? bill.expectedMinor;
  return paymentStatus(
    {
      expectedMinor: amount === null ? null : BigInt(amount),
      dueDate: bill.expectedDate,
      currency: bill.currency,
      tolerancePct,
    },
    payment,
  );
}

async function linkPayment(
  db: Db,
  bill: Bill,
  payment: Payment,
  tolerancePct: number,
  asOf: string,
) {
  if (bill.status === "skipped") return null;
  const status = settlementStatus(bill, payment, tolerancePct);
  if (bill.transactionId === payment.id) {
    if (status !== bill.status)
      await db
        .update(bills)
        .set({ status })
        .where(
          and(
            eq(bills.spaceId, bill.spaceId),
            eq(bills.id, bill.id),
            eq(bills.transactionId, payment.id),
            eq(bills.status, bill.status),
          ),
        );
    return null;
  }
  const owners = await lockOtherOwners(db, bill, payment.id);
  if (
    owners.length &&
    (bill.source !== "invoice" || owners.some((row) => row.source === "invoice"))
  )
    return null;
  for (const owner of owners) await reopenBill(db, bill.spaceId, owner, payment.id, asOf);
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
  asOf = payment.effectiveDate,
): Promise<DomainEvent | null> {
  if (!(await linkPayment(db, bill, payment, tolerancePct, asOf))) return null;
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
  const dates = [];
  for (const memberId of memberTransactionIds) {
    const row = history.get(memberId);
    const date = row?.authorizedDate ?? row?.bookedDate;
    if (!date) return;
    dates.push(date);
  }
  const lastSeen = dates.at(-1);
  if (!lastSeen) return;
  const rule = calendarSeries(saved);
  return {
    ...rule,
    memberTransactionIds,
    lastSeen,
    nextExpected: nextAfterMembers(rule, dates),
    expectedMinor: -prior.amountMinor,
  };
}

function followsDirection(
  direction: (typeof recurringSeries.$inferSelect)["direction"],
  amount: bigint,
) {
  return direction === "inflow" ? amount > 0n : amount < 0n;
}

function paymentIdentity({
  id,
  targetAccountId,
  cadence,
}: Pick<typeof recurringSeries.$inferSelect, "id" | "targetAccountId" | "cadence">) {
  return or(
    eq(bills.seriesId, id),
    targetAccountId
      ? and(
          inArray(bills.source, ["loan_payment", "card_due"]),
          eq(bills.targetAccountId, targetAccountId),
          eq(bills.cadence, cadence),
        )
      : undefined,
  );
}

function matchOpenPayments(
  series: ReturnType<typeof calendarSeries>,
  openDates: readonly string[],
  storedDates: readonly string[],
  payments: readonly Payment[],
  evidence: "member" | "candidate",
) {
  const first = openDates[0];
  if (!first || !payments.length) return [];
  const latest = payments.reduce(
    (last, { effectiveDate }) => (effectiveDate > last ? effectiveDate : last),
    first,
  );
  const open = new Set(openDates);
  const schedule = new Set([...openDates, ...storedDates]);
  const storedDays = [...schedule].map(calendarDay);
  const through = calendarDay(latest) + series.dayWindow;
  for (let date: string | null = first; date; date = nextDueDate(series, date)) {
    const day = calendarDay(date);
    if (day > through) break;
    if (!storedDays.some((stored) => Math.abs(stored - day) <= series.dayWindow))
      schedule.add(date);
  }
  return matchDates([...schedule].sort(), payments, series.dayWindow, evidence).filter(
    ({ dueDate }) => open.has(dueDate),
  );
}

export async function settleSeries(
  db: Db,
  previous: ReturnType<typeof calendarSeries>,
  memberIds: readonly string[],
  history: ReadonlyMap<string, HistoryRow>,
  dayWindow: number,
  eligibleAsOf: string | undefined,
  evidence: "member" | "candidate" = "member",
) {
  const { spaceId, id, targetAccountId, cadence, lastSeen } = previous;
  const known = new Set(previous.memberTransactionIds);
  const payments = memberIds.flatMap((member) => {
    const row = history.get(member);
    if (
      !row ||
      known.has(member) ||
      row.amountMinor === null ||
      !followsDirection(previous.direction, row.amountMinor)
    )
      return [];
    const effectiveDate = row.authorizedDate ?? row.bookedDate;
    return effectiveDate
      ? [{ id: member, amountMinor: row.amountMinor, effectiveDate, currency: row.currency }]
      : [];
  });
  const newer = lastSeen ? payments.filter((p) => p.effectiveDate > lastSeen) : payments;
  const matches = paymentDates(previous, newer, dayWindow, evidence);
  if (previous.direction === "inflow") return { events: [], matches };
  const matchedIds = new Set(matches.map(({ payment }) => payment.id));
  const earlier = eligibleAsOf
    ? payments.filter(
        (p) =>
          !matchedIds.has(p.id) &&
          ((lastSeen && p.effectiveDate <= lastSeen) ||
            (previous.nextExpected && p.effectiveDate < previous.nextExpected)),
      )
    : [];
  if (!matches.length && !earlier.length) return { events: [], matches };
  return withRecurringWrite(db, spaceId, async (write) => {
    const events: DomainEvent[] = [];
    const settled = [];
    const identity = and(
      eq(bills.spaceId, spaceId),
      ne(bills.source, "invoice"),
      paymentIdentity(previous),
    );
    const open = and(
      identity,
      inArray(bills.status, ["expected", "overdue", "missed"]),
      isNull(bills.transactionId),
    );
    if (earlier.length && previous.nextExpected) {
      const dates = await write
        .select({ date: bills.expectedDate })
        .from(bills)
        .where(and(open, lt(bills.expectedDate, previous.nextExpected)))
        .orderBy(bills.expectedDate);
      const [firstOpen] = dates;
      if (firstOpen) {
        const stored = await write
          .select({ date: bills.expectedDate })
          .from(bills)
          .where(and(identity, gte(bills.expectedDate, firstOpen.date)));
        matches.unshift(
          ...matchOpenPayments(
            previous,
            dates.map(({ date }) => date),
            stored.map(({ date }) => date),
            earlier,
            evidence,
          ),
        );
      }
    }
    const occurrence = {
      spaceId,
      source: "series" as const,
      seriesId: id,
      expectedMinor: minorUnitsFromDriver(previous.expectedMinor),
      currency: previous.currency,
      targetAccountId,
      cadence: targetAccountId ? cadence : null,
    };
    for (const { dueDate, payment } of matches) {
      await write
        .insert(bills)
        .values({ ...occurrence, expectedDate: dueDate })
        .onConflictDoNothing();
      const [bill] = await write
        .select()
        .from(bills)
        .where(and(open, eq(bills.expectedDate, dueDate)))
        .for("update");
      if (!bill) continue;
      const event = await settlePayment(write, bill, payment, previous.expectedTolerancePct);
      if (event) {
        events.push(event);
        settled.push({ dueDate, payment });
      }
    }
    const last = (evidence === "candidate" ? settled : matches).at(-1);
    if (eligibleAsOf && last && previous.nextExpected && previous.nextExpected < last.dueDate) {
      const matched = new Set(matches.map(({ dueDate }) => dueDate));
      const unpaid: (typeof bills.$inferInsert)[] = [];
      for (const expectedDate of dueDates(previous, last.dueDate)) {
        if (!matched.has(expectedDate))
          unpaid.push({
            ...occurrence,
            expectedDate,
            status: openStatus(expectedDate, eligibleAsOf),
          });
      }
      if (unpaid.length) await write.insert(bills).values(unpaid).onConflictDoNothing();
    }
    return { events, matches: settled };
  });
}

function matchesConfirmed(series: ReturnType<typeof calendarSeries>, row: HistoryRow) {
  if (
    row.amountMinor === null ||
    !followsDirection(series.direction, row.amountMinor) ||
    row.currency !== series.currency
  )
    return false;
  const amount = series.direction === "inflow" ? row.amountMinor : -row.amountMinor;
  const margin = amountMargin(series.expectedMinor, series.membershipTolerancePct);
  if (
    !series.amountAgnostic &&
    (amount < series.expectedMinor - margin || amount > series.expectedMinor + margin)
  )
    return false;
  if (series.targetAccountId)
    return row.leg === "debit" && row.targetAccountId === series.targetAccountId;
  if (row.leg !== "unpaired") return false;
  return series.merchantId
    ? row.merchantId === series.merchantId
    : !row.merchantId && matchingKey(row.nameKey ?? "") === series.nameKey;
}

export async function settleConfirmed(
  db: Db,
  spaceId: string,
  confirmed: readonly (typeof recurringSeries.$inferSelect)[],
  history: readonly HistoryRow[],
  asOf: string,
) {
  return withRecurringWrite(db, spaceId, async (write) => {
    const available = new Map(history.map((row) => [row.id, row]));
    for (const stored of confirmed)
      for (const id of stored.memberTransactionIds) available.delete(id);
    const events: DomainEvent[] = [];
    for (const stored of confirmed) {
      const schedule = calendarSeries(stored);
      const candidates = [...available.values()]
        .filter((row) => matchesConfirmed(schedule, row))
        .map((row) => row.id);
      if (!candidates.length) continue;
      const settled = await settleSeries(
        write,
        schedule,
        candidates,
        available,
        schedule.dayWindow,
        asOf,
        "candidate",
      );
      const last = settled.matches.at(-1);
      if (!last) continue;
      const payer = available.get(last.payment.id);
      if (!payer) throw new Error("Missing matched payment");
      const ids = settled.matches.map(({ payment }) => payment.id);
      for (const id of ids) available.delete(id);
      await write
        .update(recurringSeries)
        .set({
          memberTransactionIds: [...stored.memberTransactionIds, ...ids],
          evidenceIds: [...new Set([...stored.evidenceIds, ...ids])],
          ...((!stored.lastSeen || last.payment.effectiveDate > stored.lastSeen) && {
            primaryAccountId: payer.accountId,
            matchRule: sql`jsonb_set(${recurringSeries.matchRule}, '{account_id}', to_jsonb(${payer.accountId}::uuid))`,
            lastSeen: last.payment.effectiveDate,
            nextExpected: nextDueDate(schedule, last.dueDate),
          }),
        })
        .where(and(eq(recurringSeries.spaceId, spaceId), eq(recurringSeries.id, stored.id)));
      events.push(...settled.events);
    }
    return events;
  });
}

export async function reconcileSeriesPayments(
  db: Db,
  spaceId: string,
  asOf: string,
  histories: readonly {
    changed: boolean;
    eligible: boolean;
    previous: typeof recurringSeries.$inferSelect;
    memberTransactionIds: string[];
    lastSeen: string | null;
  }[],
  canonical: Awaited<ReturnType<typeof canonicalRecurringMembers>>,
  affected: string[] | undefined,
) {
  const changes = histories.filter(({ changed, eligible }) => changed || eligible);
  const bySeries = new Map(histories.map((history) => [history.previous.id, history]));
  const rows = await db
    .select()
    .from(bills)
    .where(
      and(
        eq(bills.spaceId, spaceId),
        ne(bills.source, "invoice"),
        or(
          affected ? inArray(bills.transactionId, affected) : isNotNull(bills.transactionId),
          inArray(
            bills.seriesId,
            changes.map(({ previous }) => previous.id),
          ),
          ...changes
            .filter(({ previous }) => previous.targetAccountId)
            .map(({ previous }) => paymentIdentity(previous)),
        ),
      ),
    )
    .orderBy(bills.expectedDate, bills.id)
    .for("update");
  const otherLinks = await canonicalRecurringMembers(
    db,
    spaceId,
    rows.flatMap(({ transactionId }) =>
      transactionId && !canonical.has(transactionId) ? [transactionId] : [],
    ),
  );
  const outstanding = new Map<string, Bill[]>();
  const storedDates = new Map<string, string[]>();
  const decisions = new Map<string, Map<string, "open" | "closed">>();
  for (const { previous, lastSeen } of changes) {
    if (lastSeen && previous.lastSeen && lastSeen < previous.lastSeen)
      decisions.set(previous.id, new Map());
  }
  const lastDue = new Map<string, string>();
  const incoming = changes.flatMap(({ memberTransactionIds }) => memberTransactionIds);
  const owners = incoming.length
    ? await db
        .select({ transactionId: bills.transactionId })
        .from(bills)
        .where(
          and(
            eq(bills.spaceId, spaceId),
            sql`${bills.transactionId} = any(${sql.param(incoming)}::uuid[])`,
          ),
        )
    : [];
  const linked = new Set(owners.map((row) => row.transactionId));
  for (const bill of rows) {
    const change = bill.seriesId
      ? bySeries.get(bill.seriesId)
      : histories.find(
          ({ previous }) =>
            bill.targetAccountId &&
            previous.targetAccountId === bill.targetAccountId &&
            previous.cadence === bill.cadence &&
            (!bill.transactionId || previous.memberTransactionIds.includes(bill.transactionId)),
        );
    const seriesId = change?.previous.id;
    if (seriesId) {
      const stored = storedDates.get(seriesId) ?? [];
      stored.push(bill.expectedDate);
      storedDates.set(seriesId, stored);
    }
    const dates = seriesId ? decisions.get(seriesId) : undefined;
    dates?.set(bill.expectedDate, "closed");
    let candidate = bill;
    if (bill.transactionId) {
      const current = canonical.get(bill.transactionId) ?? otherLinks.get(bill.transactionId);
      let payment =
        current &&
        current.amountMinor !== null &&
        (!change?.changed || change.memberTransactionIds.includes(current.id))
          ? { ...current, amountMinor: current.amountMinor }
          : null;
      if (
        payment &&
        payment.id !== bill.transactionId &&
        (linked.has(payment.id) || (await lockOtherOwners(db, bill, payment.id)).length)
      )
        payment = null;
      if (payment) {
        linked.add(payment.id);
        if (seriesId && payment.effectiveDate === change?.lastSeen)
          lastDue.set(seriesId, bill.expectedDate);
      }
      const transactionId = payment?.id ?? null;
      const status = payment
        ? settlementStatus(bill, payment, change?.previous.expectedTolerancePct ?? 0)
        : openStatus(bill.expectedDate, asOf);
      if (transactionId === bill.transactionId && status === bill.status) continue;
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
      if (transactionId || !seriesId) continue;
      candidate = { ...bill, transactionId, status };
    } else if (bill.status !== "expected" && bill.status !== "overdue" && bill.status !== "missed")
      continue;
    if (!seriesId) continue;
    if (candidate.status !== "missed") dates?.set(candidate.expectedDate, "open");
    const open = outstanding.get(seriesId) ?? [];
    open.push(candidate);
    outstanding.set(seriesId, open);
  }
  const byId = new Map(Array.from(canonical.values(), (payment) => [payment.id, payment]));
  for (const { previous, memberTransactionIds, lastSeen, eligible } of changes) {
    const open = outstanding.get(previous.id);
    if (!open) continue;
    const known = new Set(previous.memberTransactionIds);
    const restored = memberTransactionIds.flatMap((id) => {
      if (linked.has(id) || (!eligible && known.has(id))) return [];
      const payment = byId.get(id);
      return payment && payment.amountMinor !== null && payment.amountMinor < 0n
        ? [{ ...payment, amountMinor: payment.amountMinor }]
        : [];
    });
    const matches = matchOpenPayments(
      calendarSeries(previous),
      open.map((bill) => bill.expectedDate),
      storedDates.get(previous.id) ?? [],
      restored,
      "member",
    );
    for (const { dueDate, payment } of matches) {
      const bill = open.find((b) => b.expectedDate === dueDate);
      if (
        !bill ||
        (bill.status === "missed" && known.has(payment.id)) ||
        !(await linkPayment(db, bill, payment, previous.expectedTolerancePct, asOf))
      )
        continue;
      linked.add(payment.id);
      decisions.get(previous.id)?.set(dueDate, "closed");
      if (payment.effectiveDate === lastSeen) lastDue.set(previous.id, dueDate);
    }
  }
  return { decisions, lastDue };
}
