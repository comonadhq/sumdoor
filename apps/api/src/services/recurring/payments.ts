import type { Db } from "@sumdoor/db/queries/db";
import { billOccurrences as bills, recurringSeries } from "@sumdoor/db/schema";
import { minorUnitsFromDriver } from "@sumdoor/db/types";
import { calendarDay } from "@sumdoor/ledger/candidates";
import { matchingKey } from "@sumdoor/merchants";
import {
  amountMargin,
  amountMatches,
  comparePaymentRanks,
  type HistoryRow,
  isOpenBill,
  isScheduledDate,
  isSlotOccupied,
  matchDates,
  matchesGroup,
  nextAfterMembers,
  nextDueDate,
  paymentDates,
  paymentRank,
  paymentStatus,
  previousDueDate,
  seriesSchedule,
  stepSeriesDate,
  targetBillOwner,
} from "@sumdoor/recurring";
import { and, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";

import type { DetectionMode } from "../access/read-contracts";
import type { DomainEvent } from "../emission";
import { canonicalRecurringMembers, type postedPayment } from "../ledger/read-contracts";
import {
  calendarSeries,
  matchesEligibleAmount,
  paymentIdentity,
  seriesBillTarget,
  targetBillAmount,
  targetBillFilter,
} from "./read-contracts";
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

function openStatus(expectedDate: string, asOf: string): "expected" | "overdue" {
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

function billExpected(bill: Bill) {
  const amount = bill.overrideAmountMinor ?? bill.expectedMinor;
  return amount === null ? null : BigInt(amount);
}

function expectedAmount(bill: Bill, tolerancePct: number) {
  return {
    expectedMinor: billExpected(bill),
    dueDate: bill.expectedDate,
    currency: bill.currency,
    tolerancePct,
  };
}

function settlementStatus(bill: Bill, payment: Payment, tolerancePct: number) {
  return paymentStatus(expectedAmount(bill, tolerancePct), payment);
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

export function followsDirection(
  direction: (typeof recurringSeries.$inferSelect)["direction"],
  amount: bigint,
) {
  return direction === "inflow" ? amount > 0n : amount < 0n;
}

function matchSeriesPayments(
  series: ReturnType<typeof calendarSeries>,
  storedDates: readonly string[],
  payments: readonly Payment[],
  dayWindow: number,
  evidence: "member" | "candidate",
) {
  const first = payments[0];
  if (!first) return [];
  const latest = payments.reduce(
    (last, { effectiveDate }) => (effectiveDate > last ? effectiveDate : last),
    first.effectiveDate,
  );
  return matchDates(seriesSchedule(series, storedDates, latest), payments, dayWindow, evidence);
}

function materializeUnpaid(
  series: ReturnType<typeof calendarSeries>,
  storedDates: readonly string[],
  matches: ReturnType<typeof matchDates>,
  through: string,
) {
  const storedDays = storedDates.map(calendarDay);
  const matched = new Set(matches.map(({ dueDate }) => dueDate));
  const unpaid = [];
  for (
    let date = series.nextExpected;
    date && date < through;
    date = stepSeriesDate(series, date, storedDates)
  ) {
    if (
      !matched.has(date) &&
      !isSlotOccupied(storedDays, calendarDay(date), series.cadence, series.dayWindow)
    )
      unpaid.push(date);
  }
  return unpaid;
}

export async function settleSeries(
  db: Db,
  mode: DetectionMode,
  previous: ReturnType<typeof calendarSeries>,
  memberIds: readonly string[],
  history: ReadonlyMap<string, HistoryRow>,
  dayWindow: number,
  eligibleAsOf: string | undefined,
  evidence: "member" | "candidate" = "member",
) {
  const { spaceId, id, targetAccountId, lastSeen } = previous;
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
  const newer = (payment: Payment) => !lastSeen || payment.effectiveDate > lastSeen;
  if (previous.direction === "inflow")
    return {
      events: [],
      matches: paymentDates(previous, payments.filter(newer), dayWindow, evidence),
    };
  const eligible = eligibleAsOf === undefined ? payments.filter(newer) : payments;
  if (!eligible.length) return { events: [], matches: [] };
  return withRecurringWrite(db, spaceId, async (write) => {
    const rows = await write
      .select()
      .from(bills)
      .where(
        and(eq(bills.spaceId, spaceId), ne(bills.source, "invoice"), paymentIdentity(previous)),
      )
      .orderBy(bills.expectedDate, bills.id)
      .for("update");
    const ownership = await targetBillFilter(
      write,
      spaceId,
      targetAccountId && rows.some((bill) => bill.seriesId === null) ? [targetAccountId] : [],
      mode,
    );
    const stored = rows.filter(
      (bill) =>
        ownership(previous, bill, () => isScheduledDate(previous, bill.expectedDate)) === "own",
    );
    const byDate = new Map(stored.map((bill) => [bill.expectedDate, bill]));
    const occupiedDates = new Set<string>();
    if (targetAccountId) {
      const occupied = await write
        .select({ id: bills.id, expectedDate: bills.expectedDate })
        .from(bills)
        .where(
          and(
            eq(bills.spaceId, spaceId),
            eq(bills.targetAccountId, targetAccountId),
            eq(bills.cadence, previous.cadence),
            or(isNull(bills.seriesId), ne(bills.seriesId, id)),
          ),
        );
      for (const bill of occupied) {
        if (byDate.get(bill.expectedDate)?.id !== bill.id) occupiedDates.add(bill.expectedDate);
      }
    }
    const storedDates = [...byDate.keys()];
    const matches = matchSeriesPayments(previous, storedDates, eligible, dayWindow, evidence);
    const events: DomainEvent[] = [];
    const settled = [];
    const occurrence = (expectedDate: string) => {
      const target = seriesBillTarget(previous, occupiedDates.has(expectedDate));
      if (target.targetAccountId) occupiedDates.add(expectedDate);
      return {
        spaceId,
        expectedDate,
        source: "series" as const,
        seriesId: id,
        expectedMinor: minorUnitsFromDriver(previous.expectedMinor),
        currency: previous.currency,
        ...target,
      };
    };
    for (const { dueDate, payment } of matches) {
      let bill = byDate.get(dueDate);
      if (bill) {
        if (!isOpenBill(bill)) continue;
      } else {
        if (!newer(payment) || !previous.nextExpected || dueDate < previous.nextExpected) continue;
        [bill] = await write
          .insert(bills)
          .values(occurrence(dueDate))
          .onConflictDoNothing()
          .returning();
        if (!bill) continue;
      }
      const event = await settlePayment(write, bill, payment, previous.expectedTolerancePct);
      if (event) {
        events.push(event);
        settled.push({ dueDate, payment });
      }
    }
    const last = (evidence === "candidate" ? settled : matches).at(-1);
    if (eligibleAsOf && last && previous.nextExpected && previous.nextExpected < last.dueDate) {
      const unpaid = materializeUnpaid(previous, storedDates, matches, last.dueDate).map(
        (expectedDate) => ({
          ...occurrence(expectedDate),
          status: openStatus(expectedDate, eligibleAsOf),
        }),
      );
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
        "off",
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

function ruleBeforePayment(
  rule: ReturnType<typeof calendarSeries>,
  survivorDate: string,
  restoredDate: string,
  evidence: readonly { effectiveDate: string }[],
) {
  if (rule.cadence !== "monthly" || survivorDate >= restoredDate || rule.lastSeen !== survivorDate)
    return rule;
  const previous = evidence
    .map((row) => row.effectiveDate)
    .filter((date) => date < survivorDate)
    .sort()
    .at(-1);
  if (!previous) return rule;
  const prior = { ...rule, day: Number(previous.slice(-2)) };
  return nextDueDate(prior, previous) === survivorDate ? prior : rule;
}

function matchesRestoredCycle(
  rule: ReturnType<typeof calendarSeries>,
  expectedDate: string,
  payment: Payment,
) {
  const dates = new Set([expectedDate]);
  if (rule.nextExpected) {
    const first = expectedDate < payment.effectiveDate ? expectedDate : payment.effectiveDate;
    const through =
      Math.max(calendarDay(expectedDate), calendarDay(payment.effectiveDate)) + rule.dayWindow;
    let start = rule.nextExpected;
    while (start >= first) {
      const earlier = previousDueDate(rule, start);
      if (!earlier) break;
      start = earlier;
    }
    for (
      let date: string | null = start;
      date && calendarDay(date) <= through;
      date = nextDueDate(rule, date)
    )
      dates.add(date);
  }
  const [match] = matchDates([...dates].sort(), [payment], rule.dayWindow, "member");
  return match?.dueDate === expectedDate;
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
  targetSeries: readonly (typeof recurringSeries.$inferSelect)[],
  eligibility: {
    eligible: ReadonlySet<string>;
    active: ReadonlySet<string>;
    nonRejected: ReadonlySet<string>;
  },
  canonical: Awaited<ReturnType<typeof canonicalRecurringMembers>>,
  affected: string[] | undefined,
  undo?: { loserId: string; canonicalId: string },
  update?: { transactionId: string; amountChanged: boolean },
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
  const missingSeriesIds = new Set(
    rows.flatMap(({ seriesId }) => (seriesId && !bySeries.has(seriesId) ? [seriesId] : [])),
  );
  const missingSeries = missingSeriesIds.size
    ? await db
        .select({ id: recurringSeries.id, tolerance: recurringSeries.expectedTolerancePct })
        .from(recurringSeries)
        .where(
          and(
            eq(recurringSeries.spaceId, spaceId),
            inArray(recurringSeries.id, [...missingSeriesIds]),
          ),
        )
    : [];
  const linkedTolerances = new Map(missingSeries.map(({ id, tolerance }) => [id, tolerance]));
  const otherLinks = await canonicalRecurringMembers(
    db,
    spaceId,
    rows.flatMap(({ transactionId }) =>
      transactionId && !canonical.has(transactionId) ? [transactionId] : [],
    ),
  );
  type Outstanding = { bill: Bill; priorOwner: string | undefined };
  const outstanding = new Map<string, Map<string, Outstanding>>();
  const storedDates = new Map<string, string[]>();
  const decisions = new Map<string, Map<string, "open" | "closed">>();
  for (const { previous, changed, lastSeen } of changes) {
    if (changed && lastSeen) decisions.set(previous.id, new Map());
  }
  const lastDue = new Map<string, string>();
  const lastDueChanged = new Set<string>();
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
  function matchingSeries(bill: Bill) {
    if (bill.seriesId) {
      const direct = bySeries.get(bill.seriesId);
      return direct ? [direct.previous] : [];
    }
    if (!bill.targetAccountId) return [];
    return targetSeries.filter(
      (row) =>
        row.targetAccountId === bill.targetAccountId &&
        row.cadence === bill.cadence &&
        row.currency === bill.currency,
    );
  }
  for (const bill of rows) {
    const targets = matchingSeries(bill);
    const original = bill.transactionId;
    const owner = bill.seriesId
      ? bySeries.get(bill.seriesId)?.previous
      : original
        ? (targets.find((row) => row.memberTransactionIds.includes(original)) ??
          targets.find((row) => bySeries.get(row.id)?.memberTransactionIds.includes(original)))
        : undefined;
    const history = owner && bySeries.get(owner.id);
    let candidate = bill;
    if (original && !bill.seriesId && !history && affected && !affected.includes(original)) {
      linked.add(original);
    } else if (original) {
      const wasMember = Boolean(owner?.memberTransactionIds.includes(original));
      const wasEvidence = Boolean(owner?.evidenceIds.includes(original));
      const current = canonical.get(original) ?? otherLinks.get(original);
      let payment =
        current &&
        current.amountMinor !== null &&
        current.amountMinor < 0n &&
        (!history?.changed || !wasEvidence || history.memberTransactionIds.includes(current.id))
          ? { ...current, amountMinor: current.amountMinor }
          : null;
      if (
        payment &&
        payment.id !== original &&
        (linked.has(payment.id) || (await lockOtherOwners(db, bill, payment.id)).length)
      )
        payment = null;
      if (
        undo &&
        payment?.id === original &&
        wasMember &&
        !wasEvidence &&
        history?.changed &&
        canonical.get(undo.loserId)?.id === original &&
        !history.memberTransactionIds.includes(original) &&
        history.memberTransactionIds.includes(undo.canonicalId)
      ) {
        const evidence = history.previous.evidenceIds.flatMap((id) => canonical.get(id) ?? []);
        const restored = evidence.find((member) => member.id === undo.canonicalId);
        if (restored && restored.amountMinor !== null && !linked.has(restored.id)) {
          const rule = ruleBeforePayment(
            calendarSeries(history.previous),
            payment.effectiveDate,
            restored.effectiveDate,
            evidence,
          );
          const restoredPayment = { ...restored, amountMinor: restored.amountMinor };
          if (
            matchesRestoredCycle(rule, bill.expectedDate, restoredPayment) &&
            !(await lockOtherOwners(db, bill, restored.id)).length
          )
            payment = restoredPayment;
        }
      }
      if (payment) {
        linked.add(payment.id);
        if (
          history &&
          history.memberTransactionIds.includes(payment.id) &&
          payment.effectiveDate === history.lastSeen
        ) {
          lastDue.set(history.previous.id, bill.expectedDate);
          if (!wasMember || payment.id !== original) lastDueChanged.add(history.previous.id);
        }
      }
      const transactionId = payment?.id ?? null;
      const activeMember = Boolean(
        wasMember && payment && history?.memberTransactionIds.includes(payment.id),
      );
      const keepManualStatus =
        !(update?.amountChanged && update.transactionId === original) &&
        !wasEvidence &&
        !activeMember &&
        payment?.id === original &&
        payment.effectiveDate <= bill.expectedDate &&
        bill.status !== "late";
      const tolerance =
        bill.seriesId && !owner ? linkedTolerances.get(bill.seriesId) : owner?.expectedTolerancePct;
      const status = keepManualStatus
        ? bill.status
        : payment
          ? settlementStatus(bill, payment, tolerance ?? 0)
          : openStatus(bill.expectedDate, asOf);
      if (transactionId !== original || status !== bill.status) {
        await db
          .update(bills)
          .set({ transactionId, status })
          .where(
            and(
              eq(bills.spaceId, spaceId),
              eq(bills.id, bill.id),
              eq(bills.transactionId, original),
            ),
          );
        candidate = { ...bill, transactionId, status };
      }
    }
    const eligibleTargets = targets.filter((row) => eligibility.eligible.has(row.id));
    const specific = matchesEligibleAmount(
      targets
        .filter((row) => eligibility.eligible.has(row.id) || eligibility.active.has(row.id))
        .map(calendarSeries),
      candidate,
    );
    const variableSuggestion = (row: typeof recurringSeries.$inferSelect) =>
      specific && row.amountAgnostic && !eligibility.eligible.has(row.id) && row.id !== owner?.id;
    const competingTargets = bill.seriesId
      ? targets
      : eligibleTargets.length
        ? eligibleTargets
        : targets.filter((row) => eligibility.active.has(row.id) && !variableSuggestion(row));
    const competingIds = new Set(competingTargets.map((row) => row.id));
    const changed = (row: typeof recurringSeries.$inferSelect) => bySeries.get(row.id)?.changed;
    const activeOrMuted = (row: typeof recurringSeries.$inferSelect) =>
      eligibility.active.has(row.id) ||
      (row.status === "muted" && eligibility.nonRejected.has(row.id));
    const includeInactive = targets.some((row) => changed(row) && !activeOrMuted(row));
    const peerTargets = bill.seriesId
      ? targets
      : targets.filter((row) => {
          if (row.status === "tombstoned")
            return row.id === owner?.id || (!specific && eligibility.nonRejected.has(row.id));
          if (variableSuggestion(row)) return false;
          if (competingIds.has(row.id)) return true;
          return (
            activeOrMuted(row) ||
            (includeInactive && (eligibility.nonRejected.has(row.id) || changed(row)))
          );
        });
    function ownerIdsFor(group: typeof targets) {
      if (owner) return group.filter((row) => row.id === owner.id).map((row) => row.id);
      if (group.length < 2) return group.map((row) => row.id);
      const siblings = group.map(calendarSeries);
      const identity = {
        transactionId: candidate.transactionId,
        amountMinor: targetBillAmount(candidate),
        currency: candidate.currency,
        dueDate: candidate.expectedDate,
      };
      if (!matchesGroup(siblings, identity)) return [];
      const id = targetBillOwner(siblings, identity);
      return id ? [id] : group.map((row) => row.id);
    }
    const decisionIds = ownerIdsFor(competingTargets);
    const relinkSeriesIds = ownerIdsFor(peerTargets);
    const open = isOpenBill(candidate);
    const state = open && candidate.status !== "missed" ? "open" : "closed";
    const [decisionId] = decisionIds;
    if (decisionIds.length === 1 && decisionId && relinkSeriesIds.includes(decisionId)) {
      decisions.get(decisionId)?.set(candidate.expectedDate, state);
    }
    const [relinkId] = relinkSeriesIds;
    if (relinkSeriesIds.length === 1 && relinkId && !competingIds.has(relinkId)) {
      decisions.get(relinkId)?.set(candidate.expectedDate, state);
    }
    for (const id of relinkSeriesIds) {
      const stored = storedDates.get(id) ?? [];
      stored.push(candidate.expectedDate);
      storedDates.set(id, stored);
      if (!open) continue;
      const dates = outstanding.get(id) ?? new Map<string, Outstanding>();
      dates.set(candidate.expectedDate, {
        bill: candidate,
        priorOwner: owner?.id,
      });
      outstanding.set(id, dates);
    }
  }
  const byId = new Map(Array.from(canonical.values(), (payment) => [payment.id, payment]));
  const linkedBillIds = new Map<string, string>();
  for (;;) {
    const before = linkedBillIds.size;
    const candidates = [];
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
      const series = calendarSeries(previous);
      const matches = matchSeriesPayments(
        series,
        (storedDates.get(previous.id) ?? []).filter((date) => {
          const entry = open.get(date);
          const winner = entry && linkedBillIds.get(entry.bill.id);
          return !winner || winner === previous.id;
        }),
        restored,
        series.dayWindow,
        "member",
      );
      for (const { dueDate, payment } of matches) {
        const entry = open.get(dueDate);
        if (!entry || linkedBillIds.has(entry.bill.id)) continue;
        const { bill, priorOwner } = entry;
        const backfill = known.has(payment.id);
        if (backfill && (bill.status === "missed" || (priorOwner && priorOwner !== previous.id)))
          continue;
        const expected = expectedAmount(bill, previous.expectedTolerancePct);
        candidates.push({
          bill,
          payment,
          previous,
          lastSeen,
          backfill,
          rank: paymentRank(expected, payment, series),
          different: !amountMatches(expected, payment),
          distance: Math.abs(calendarDay(payment.effectiveDate) - calendarDay(dueDate)),
        });
      }
    }
    const byPayment = new Map<string, (typeof candidates)[number]>();
    for (const candidate of candidates) {
      const prior = byPayment.get(candidate.payment.id);
      if (!prior || comparePaymentRanks(candidate.rank, prior.rank) < 0)
        byPayment.set(candidate.payment.id, candidate);
    }
    const preferred = [...byPayment.values()].sort(
      (a, b) =>
        Number(a.bill.seriesId === null) - Number(b.bill.seriesId === null) ||
        Number(a.backfill) - Number(b.backfill) ||
        Number(a.different) - Number(b.different) ||
        a.distance - b.distance ||
        a.previous.id.localeCompare(b.previous.id) ||
        a.payment.id.localeCompare(b.payment.id),
    );
    for (const { bill, payment, previous, lastSeen, backfill } of preferred) {
      if (linked.has(payment.id) || linkedBillIds.has(bill.id)) continue;
      if (!(await linkPayment(db, bill, payment, previous.expectedTolerancePct, asOf))) continue;
      linked.add(payment.id);
      linkedBillIds.set(bill.id, previous.id);
      decisions.get(previous.id)?.set(bill.expectedDate, "closed");
      if (payment.effectiveDate === lastSeen) {
        lastDue.set(previous.id, bill.expectedDate);
        if (!backfill) lastDueChanged.add(previous.id);
      }
    }
    if (linkedBillIds.size === before) break;
  }
  return { decisions, lastDue, lastDueChanged };
}
